import type { GameExecutable, GameNewsKind } from './types'

// Pure helpers for the library, shared by the main process and the tests.

// ---------------------------------------------------------------------------
// Picking the executable to launch
// ---------------------------------------------------------------------------

/** Installers, redistributables, crash reporters and anti-cheat services. Never the game. */
const NOT_A_GAME =
  /^(?:unins\d*|uninstall.*|setup.*|install(?:er)?.*|vc_?redist.*|vcredist.*|dxsetup|dxwebsetup|directx.*|dotnet.*|ndp\d.*|oalinst|physx.*|ue[34]?prereqsetup.*|.*crash ?report.*|.*crashhandler.*|crashpad.*|.*errorreport.*|bugreport.*|easyanticheat.*|beservice.*|battleye.*|notification_helper|steamerrorreporter.*|7za?|quicksfv|dxdiag|cefprocess|.*helper|unitycrashhandler\d*|zfgamebrowser|update(?:r)?|patcher|redist.*|vc_redist.*|dxsdk.*|touchup|cleanup|steam(?:service|webhelper)?|gbe_.*|generate_interfaces.*|lobby_connect.*)$/i

/** Folders that only hold redistributables, tools or anti-cheat. */
const NOT_A_GAME_DIR = /(?:^|[\\/])(?:_commonredist|commonredist|redist|redistributables?|directx|vcredist|__installer|installers?|support|easyanticheat|battleye|prereqs?|dotnet|steam_settings|thirdparty|crashreport(?:client)?)(?:[\\/]|$)/i

const words = (value: string): string[] =>
  value
    .toLowerCase()
    .replace(/['’®™]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !['the', 'of', 'and', 'edition', 'game', 'win64', 'win32', 'x64', 'shipping'].includes(word))

const squash = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')

const slashes = (path: string): string => path.replace(/[\\/]+/g, '/').replace(/^\.?\//, '')

const baseName = (path: string): string => slashes(path).split('/').pop() ?? path

/** True when the file is plainly not the game (installer, redistributable, crash reporter). */
export function isHelperExecutable(path: string): boolean {
  const name = baseName(path).replace(/\.exe$/i, '')
  return NOT_A_GAME.test(name) || NOT_A_GAME_DIR.test(slashes(path).split('/').slice(0, -1).join('/'))
}

/**
 * Orders the executables in a game folder, best first, and marks the pick.
 * Steam's own launch option wins, also when the archive wraps the game in one
 * more folder. Otherwise a name like the game's, a shallow path and a large
 * file count, and installers, redistributables and crash reporters drop out.
 */
export function rankExecutables(
  files: Array<{ path: string; size: number }>,
  gameName: string,
  steamExecutables: string[] = []
): GameExecutable[] {
  const steam = steamExecutables.map((path) => slashes(path).toLowerCase())
  const gameWords = words(gameName)
  const gameSquashed = squash(gameName)
  const scored = files.map((file) => {
    const path = slashes(file.path)
    const lower = path.toLowerCase()
    const isSteam = steam.some((target) => lower === target || lower.endsWith(`/${target}`))
    const helper = isHelperExecutable(path)
    const depth = path.split('/').length - 1
    const name = baseName(path).replace(/\.exe$/i, '')
    const nameWords = words(name)
    const overlap = gameWords.length ? nameWords.filter((word) => gameWords.includes(word)).length / gameWords.length : 0
    const squashed = squash(name)
    const similar = squashed && gameSquashed && (gameSquashed.includes(squashed) || squashed.includes(gameSquashed)) ? 1 : 0
    let score = 0
    if (isSteam) score += 1000
    if (helper) score -= 500
    score += overlap * 40 + similar * 30
    score -= depth * 12
    score += Math.min(20, Math.log2(Math.max(file.size, 1) / 65536) * 2)
    if (/launcher/i.test(name)) score -= 6
    if (/-win64-shipping$|-win32-shipping$/i.test(name)) score -= 4
    if (/\b(?:server|dedicated|editor|config|settings|benchmark|tool)\b/i.test(name.replace(/[_-]/g, ' '))) score -= 25
    return { file: { path: file.path, size: file.size, steam: isSteam || undefined }, score, helper }
  })
  scored.sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path))
  const pick = scored.find((item) => !item.helper)
  return scored.map((item) => (item === pick ? { ...item.file, recommended: true } : item.file))
}

// ---------------------------------------------------------------------------
// Steam news
// ---------------------------------------------------------------------------

/** Steam's partner event types, as the library groups them. */
export function newsKind(eventType: number | undefined): GameNewsKind {
  switch (eventType) {
    case 12:
      return 'patch'
    case 13:
      return 'update'
    case 14:
      return 'major'
    case 10:
    case 15:
    case 16:
      return 'release'
    case 20:
    case 21:
      return 'sale'
    case 11:
    case 18:
    case 19:
      return 'stream'
    case 22: case 23: case 24: case 25: case 26: case 27: case 32: case 33: case 35:
      return 'event'
    default:
      return 'news'
  }
}

export const NEWS_LABEL: Record<GameNewsKind, string> = {
  major: 'Major update',
  update: 'Update',
  patch: 'Patch notes',
  news: 'News',
  event: 'In-game event',
  release: 'Release',
  sale: 'Sale',
  stream: 'Broadcast'
}

export function isUpdateKind(kind: GameNewsKind): boolean {
  return kind === 'major' || kind === 'update' || kind === 'patch'
}

const CLAN_IMAGES = 'https://clan.fastly.steamstatic.com/images'

const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const unescapeHtml = (value: string): string =>
  value.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/** Fills Steam's image placeholders with the CDN address. */
export function steamImageUrl(raw: string): string {
  return raw.replace(/\{STEAM_CLAN(?:_LOC)?_IMAGE\}/g, CLAN_IMAGES)
}

/** A web address safe for href and src, or undefined. Takes escaped text, returns escaped text. */
function safeUrl(escaped: string): string | undefined {
  const raw = steamImageUrl(unescapeHtml(escaped).trim().replace(/^["']|["']$/g, ''))
  try {
    const url = new URL(raw)
    return /^https?:$/.test(url.protocol) ? escapeHtml(url.href) : undefined
  } catch {
    return undefined
  }
}

/** Reads `key="value"` or `key=value` from a tag's attribute text. */
function attr(attrs: string, key: string): string | undefined {
  const match = attrs.match(new RegExp(`(?:^|\\s)${key}=(?:&quot;(.*?)&quot;|"(.*?)"|([^\\s\\]]+))`, 'i'))
  return match ? (match[1] ?? match[2] ?? match[3]) : undefined
}

/** BBCode tags with no HTML of their own. */
const DROP = /^(?:url|img|video|previewyoutube|dynamiclink|noparse|size|color|font|align|left|right|justify|indent|emoticon|sticker|youtube|giveawayembed|pollembed|looping_media|trailer)$/i

const SIMPLE: Record<string, string> = {
  b: 'strong', i: 'em', u: 'u', s: 's', strike: 's', h1: 'h2', h2: 'h3', h3: 'h4', h4: 'h4', h5: 'h4', h6: 'h4',
  p: 'p', quote: 'blockquote', code: 'pre', list: 'ul', olist: 'ol', ul: 'ul', ol: 'ol', li: 'li',
  table: 'table', tr: 'tr', th: 'th', td: 'td', spoiler: 'span', center: 'div', carousel: 'div', expand: 'div', c: 'span'
}

/**
 * Turns the BBCode Steam uses for announcements into plain HTML. The result
 * still goes through DOMPurify in the renderer. Unknown tags are dropped and
 * only http(s) links and images survive.
 */
export function bbcodeToHtml(source: string): string {
  const structured = /\[(?:p|h[1-6]|list|olist|table)\b/i.test(source)
  let html = escapeHtml(source.replace(/\r\n?/g, '\n'))

  html = html.replace(/\[noparse\]([\s\S]*?)\[\/noparse\]/gi, (_m, body: string) => body.replace(/\[/g, '&#91;'))

  // YouTube embeds become a linked thumbnail. Frames are not allowed in the app.
  html = html.replace(/\[previewyoutube=([A-Za-z0-9_-]{6,20})[^\]]*\]\s*\[\/previewyoutube\]/gi, (_m, id: string) =>
    `<a class="news-video" href="https://www.youtube.com/watch?v=${id}"><img src="https://i.ytimg.com/vi/${id}/hqdefault.jpg" alt="YouTube video"></a>`)

  html = html.replace(/\[video([^\]]*)\]\s*\[\/video\]/gi, (_m, attrs: string) => {
    const sources = ['webm', 'mp4']
      .map((type) => [type, attr(attrs, type)] as const)
      .map(([type, value]) => (value && safeUrl(value) ? `<source src="${safeUrl(value)}" type="video/${type}">` : ''))
      .join('')
    const poster = attr(attrs, 'poster')
    const posterUrl = poster ? safeUrl(poster) : undefined
    return sources ? `<video controls loop muted playsinline${posterUrl ? ` poster="${posterUrl}"` : ''}>${sources}</video>` : ''
  })

  html = html.replace(/\[img([^\]]*)\]([\s\S]*?)\[\/img\]/gi, (_m, attrs: string, inner: string) => {
    const src = safeUrl(attr(attrs, 'src') ?? (attrs.startsWith('=') ? attrs.slice(1) : inner))
    return src ? `<img src="${src}" alt="">` : ''
  })

  html = html.replace(/\[(url|dynamiclink)(=[^\]]*|\s[^\]]*)?\]([\s\S]*?)\[\/\1\]/gi, (_m, _tag: string, attrs = '', inner: string) => {
    const target = attrs.startsWith('=') ? attrs.slice(1) : (attr(attrs, 'href') ?? attr(attrs, 'url') ?? inner)
    const href = safeUrl(target)
    const text = inner.trim() || href || ''
    return href ? `<a href="${href}">${text}</a>` : text
  })

  html = html.replace(/\[hr\]\s*(?:\[\/hr\])?/gi, '<hr>')
  // The HTML parser closes each <li> at the next one or at the list's end.
  html = html.replace(/\[\*\]/g, '<li>')
  html = html.replace(/\[emoticon\][\s\S]*?\[\/emoticon\]|\[sticker[^\]]*\][\s\S]*?\[\/sticker\]/gi, '')
  html = html.replace(/\[(\/?)([a-z][a-z0-9]*)(?:[= ][^\]]*)?\]/gi, (match, close: string, tag: string) => {
    const name = SIMPLE[tag.toLowerCase()]
    // "[Fixed]" in patch notes is text, not a tag, so only known tags are dropped.
    if (!name) return DROP.test(tag) ? '' : match
    return `<${close}${name}>`
  })

  if (structured) {
    html = html.replace(/\n+/g, ' ')
  } else {
    html = html.replace(/\n{3,}/g, '\n\n').replace(/\n/g, '<br>')
  }
  return html.replace(/<p>\s*<\/p>/g, '').trim()
}

/** The first image in a BBCode body, for a cover when the event has none. */
export function firstImage(source: string): string | undefined {
  const match = source.match(/\[img(?:\s+src="([^"]+)"|=([^\]]+))?\]([^[]*)\[\/img\]/i)
  const raw = match?.[1] ?? match?.[2] ?? match?.[3]
  if (!raw) return
  const url = steamImageUrl(raw.trim())
  return /^https:\/\//.test(url) ? url : undefined
}

/** Plain text from BBCode, for a summary line. */
export function bbcodeText(source: string, max = 240): string {
  // Headings, paragraphs and list items become sentences, so "Patch Notes" and
  // the first bullet don't run together.
  const parts = source
    .replace(/\[(img|video|previewyoutube)[^\]]*\][\s\S]*?\[\/\1\]/gi, ' ')
    .replace(/\[\/?(?:h[1-6]|p|list|olist|\*|li|br|hr|table|tr|quote)\b[^\]]*\]|\n+/gi, '\u0000')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .split('\u0000')
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const text = parts.map((part, i) => (i < parts.length - 1 && !/[.!?:;,…]$/.test(part) ? `${part}.` : part)).join(' ')
  return text.length > max ? `${text.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : text
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/** Loose comparison for game titles: case, punctuation and trademark signs ignored. */
export function sameTitle(a: string, b: string): boolean {
  return squash(a.replace(/[®™]/g, '')) === squash(b.replace(/[®™]/g, ''))
}
