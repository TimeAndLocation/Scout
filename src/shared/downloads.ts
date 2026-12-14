import { supportedHost } from './hosts.ts'
import type { DownloadLink } from './types'

// Pure helpers shared by the renderer (to label menu actions) and the main
// process (which re-checks everything before touching the network or disk).

export type LinkAction = 'download' | 'torrent' | 'browser'

const ARCHIVE_PATH = /\.(?:rar|zip|7z|iso|tar\.gz|tgz|\d{3})$/i

function parse(raw: string): URL | undefined {
  try {
    return new URL(raw)
  } catch {
    return undefined
  }
}

export function isAttachment(url: URL): boolean {
  return url.origin === 'https://cs.rin.ru' && url.pathname === '/forum/download/file.php'
}

/**
 * What Scout does with a link. Supported file hosts (see `shared/hosts.ts`) are
 * resolved to the real file first. Other file-host links are landing pages, so
 * they go to the browser. The downloader still checks the response, because a
 * "direct" link can turn out to be a web page too.
 */
export function linkAction(link: DownloadLink): LinkAction {
  const url = parse(link.url)
  if (!url) return 'browser'
  if (url.protocol === 'magnet:' || link.kind === 'magnet' || link.kind === 'torrent' || /\.torrent$/i.test(url.pathname)) {
    return 'torrent'
  }
  if (!/^https?:$/.test(url.protocol)) return 'browser'
  if (supportedHost(url)) return 'download'
  if (link.kind === 'filehost') return 'browser'
  if (link.kind === 'direct' || isAttachment(url) || ARCHIVE_PATH.test(url.pathname)) return 'download'
  return 'browser'
}

interface PartInfo {
  key: string
  index: number
  total?: number
}

export function partInfo(link: DownloadLink): PartInfo | undefined {
  const url = parse(link.url)
  if (!url) return
  let path = url.pathname
  try {
    path = decodeURIComponent(path)
  } catch {
    /* keep the raw path */
  }
  const file = path.match(/^(.*?)(?:\.part(\d+)\.rar|\.(\d{3}))$/i)
  const note = link.note?.match(/\bpart\s*(\d+)(?:\s*(?:of|\/)\s*(\d+))?/i)
  if (!file && !note) return
  const total = Number(note?.[2] ?? link.note?.match(/\b(\d+) parts?\b/i)?.[1]) || undefined
  return {
    key: file ? `${url.origin}${file[1]}` : `${url.origin}${note ? '#note' : ''}`,
    index: Number(file?.[2] ?? file?.[3] ?? note?.[1]),
    total
  }
}

/**
 * Every part of the mirror the user picked, in order. A single-file link
 * returns itself. Throws a user-facing message when parts are missing.
 */
export function mirrorParts(links: DownloadLink[], selected: number): DownloadLink[] {
  const link = links[selected]
  if (!link || linkAction(link) !== 'download') throw new Error('Choose a direct file or a supported file host.')
  const part = partInfo(link)
  if (!part) return [link]
  const parts = links
    .filter((item) => linkAction(item) === 'download')
    .map((item) => ({ item, info: partInfo(item) }))
    .filter(({ info }) => info?.key === part.key)
    .sort((left, right) => left.info!.index - right.info!.index)
  const total = Math.max(...parts.map(({ info }) => info!.total ?? 0))
  if (parts.some(({ info }, index) => info!.index !== index + 1) || (total && total !== parts.length)) {
    throw new Error('This mirror has missing or duplicate parts. Choose another mirror.')
  }
  if (!link.hostWarning && parts.some(({ item }) => item.hostWarning)) {
    throw new Error('This set includes a mirror the forum warns about. Review its links first.')
  }
  return parts.map(({ item }) => item)
}

/** One part of a multi-part upload, as Scout's browser offers it. */
export interface PartLink {
  url: string
  host: string
  /** The link is a web page, so the part is downloaded by clicking through it in the browser. */
  browser: boolean
}

const MAX_SET_PARTS = 500

function hostName(raw: string): string {
  return parse(raw)?.hostname.replace(/^www\./, '') ?? ''
}

/**
 * Every part of a multi-part upload when the chosen link is one of them, in
 * order: the chosen mirror's own parts first, gaps filled from other mirrors
 * that number their parts the same way (part 1 on one host, part 2 on
 * another). Undefined for a single-file link or when a part has no link.
 */
export function partLinks(links: DownloadLink[], selected: number): { parts: PartLink[]; active: number } | undefined {
  const link = links[selected]
  const own = link && partInfo(link)
  if (!own || !own.index) return
  const numbered = links
    .map((item) => ({ item, info: partInfo(item) }))
    .filter((entry): entry is { item: DownloadLink; info: PartInfo } =>
      !!entry.info?.index && linkAction(entry.item) !== 'torrent' && (!entry.item.hostWarning || entry.item === link))
  const same = numbered.filter(({ info }) => info.key === own.key)
  const total = Math.max(own.total ?? 0, ...same.map(({ info }) => Math.max(info.index, info.total ?? 0)))
  if (total < 2 || total > MAX_SET_PARTS) return
  const parts: PartLink[] = []
  for (let index = 1; index <= total; index++) {
    const pick = same.find(({ info }) => info.index === index) ??
      numbered.find(({ info }) => info.index === index && (!info.total || info.total === total))
    if (!pick) return
    parts.push({ url: pick.item.url, host: pick.item.host ?? hostName(pick.item.url), browser: linkAction(pick.item) === 'browser' })
  }
  return { parts, active: own.index - 1 }
}

/** A volume of a split archive: "Game.part02.rar" or "Game.7z.002". `stem` names its set, lowercased. */
export interface Volume {
  stem: string
  /** 1-based volume number. */
  index: number
  /** True for a byte-split file (".001"), false for a RAR volume (".part1.rar"). */
  split: boolean
}

export function volumeOf(name: string): Volume | undefined {
  const rar = name.match(/^(.+)\.part(\d{1,4})\.rar$/i)
  if (rar && Number(rar[2]) > 0) return { stem: `${rar[1].toLowerCase()}.rar`, index: Number(rar[2]), split: false }
  const split = name.match(/^(.+)\.(\d{3})$/)
  if (split && Number(split[2]) > 0) return { stem: split[1].toLowerCase(), index: Number(split[2]), split: true }
  return undefined
}

/** Words that follow "password" in prose but are never the password itself. */
const NOT_A_PASSWORD = new Set([
  'protected', 'protection', 'required', 'needed', 'none', 'no', 'n/a', 'na', 'nil', 'nothing', 'empty', 'blank',
  'below', 'above', 'see', 'inside', 'same', 'the', 'a', 'an', 'for', 'is', 'of', 'in', 'on', 'included', 'removed',
  'if', 'and', 'or', 'unknown', 'not', 'free', 'less', 'yes', 'set', 'to', 'with', 'from', 'here', 'there', 'it',
  'this', 'that', 'by', 'at', 'as', 'be', 'reset', 'change', 'changed', 'manager', 'field', 'hint', 'archive',
  'file', 'files', 'link', 'links', 'download', 'usual', 'default', 'standard', 'always', 'still', 'please', 'when'
])

// "Archive Password", "RAR password", "Unpack pass", "PW", "pwd". The optional
// prefix only widens what counts as a label; the value rules are below.
const PASSWORD_LABEL = /\b(?:(?:archive|rar|zip|7z|7-zip|unpack(?:ing)?|extract(?:ion)?|unzip|file|download)\s+)?(pass(?:word|wd)?|pwd|pw)\b/gi

const CLOSING_QUOTE: Record<string, string> = { '"': '"', "'": "'", '`': '`', '“': '”', '‘': '’', '«': '»' }

function passwordValue(raw: string): string | undefined {
  // A quoted value is taken exactly, so "s3cret!" keeps its "!". Quoted values
  // with spaces are skipped: too likely to be prose.
  const close = CLOSING_QUOTE[raw[0]]
  const quoted = close ? raw.slice(1).split(close)[0] : undefined
  if (quoted !== undefined && (/\s/.test(quoted) || quoted.length > 64)) return undefined
  const value = quoted ?? raw.match(/^[[(<{]*([^\s"'`“”‘’»\]>)}]{1,64})/)?.[1]?.replace(/[.,;:]+$/, '')
  if (!value || !/[a-z0-9]/i.test(value) || NOT_A_PASSWORD.has(value.toLowerCase())) return undefined
  return value
}

/**
 * Every archive password a post or link note names, in the order they appear.
 * Handles "Archive Password: GHRS", "pass = "s3cret"", "password is cs.rin.ru",
 * "PW: x", and a label line followed by the value on the next line (as in a
 * code box). Skips prose such as "password protected" or "no password".
 */
export function findPasswords(...texts: Array<string | undefined>): string[] {
  const found: string[] = []
  for (const text of texts) {
    if (!text) continue
    const lines = text.split(/\r?\n/)
    for (const [index, line] of lines.entries()) {
      for (const match of line.matchAll(PASSWORD_LABEL)) {
        const before = line.slice(0, match.index)
        if (/\b(?:no|without|any|wrong|forgot|forgotten|your)\s*$/i.test(before)) continue
        const rest = line.slice(match.index! + match[0].length)
        const parts = rest.match(
          /^\s*(?:\(s\)|\([^)\n]{1,24}\)(?=\s+(?:for|to|of|is)\b|\s*(?:[-=]>|[:=–—-])))?\s*(?:(?:for|to|of)\b[^:=\n]{0,40}?(?=\s+is\b|\s*[:=]|\s+[-–—=]+>?\s))?\s*(is\b)?\s*([-=]>|[:=–—-]+)?\s*(.*)$/i
        )
        if (!parts) continue
        const [, is, separator, value] = parts
        // Short labels ("pass", "pw") need ":" / "=" / "is", or "pass the check" would count.
        if (match[1].length <= 4 && !is && !separator) continue
        let candidate = passwordValue(value)
        if (!candidate && !value.trim() && (separator || is)) {
          const next = lines.slice(index + 1, index + 3).find((other) => other.trim())
          if (next) candidate = passwordValue(next.trim())
        }
        if (candidate && !found.includes(candidate)) found.push(candidate)
      }
    }
  }
  return found.slice(0, 5)
}

/** The first password a post or link note names. */
export function archivePassword(...texts: Array<string | undefined>): string | undefined {
  return findPasswords(...texts)[0]
}

export function isArchiveName(name: string): boolean {
  return /\.(?:7z|zip|rar|001)$/i.test(name)
}

/**
 * Which downloaded files 7-Zip should open. For a multi-volume set that is the
 * first volume only (7-Zip finds the rest). Separate archives open one by one.
 */
export function volumesToOpen(names: string[]): string[] {
  const volume = (name: string): boolean => /\.part\d+\.rar$/i.test(name) || /\.\d{3}$/.test(name)
  const first = names.filter((name) => /\.part0*1\.rar$/i.test(name) || /\.0*1$/.test(name) && /\.\d{3}$/.test(name))
  return [...first, ...names.filter((name) => isArchiveName(name) && !volume(name))]
}

export function isCleanSteamFiles(flavor: string | undefined): boolean {
  return flavor === 'Clean Steam files'
}

/** Downloaded files that belong to an archive set, including every volume of a split set. */
export function archiveFiles(names: string[]): string[] {
  return names.filter((name) => isArchiveName(name) || /\.part\d+\.rar$/i.test(name) || /\.(?:7z|zip|rar)\.\d{3}$/i.test(name) || /\.\d{3}$/.test(name))
}

/** The forum's default archive passwords (rules 4.10 and 6). Always tried, after any password the post names. */
export const DEFAULT_PASSWORDS = ['cs.rin.ru', 'csrin.org']

/** Passwords the post names, in order, then cs.rin.ru and csrin.org. */
export function passwordsToTry(postPasswords: string | string[] | undefined): string[] {
  const named = Array.isArray(postPasswords) ? postPasswords : [postPasswords]
  return [...new Set([...named, ...DEFAULT_PASSWORDS].filter((value): value is string => !!value))]
}
