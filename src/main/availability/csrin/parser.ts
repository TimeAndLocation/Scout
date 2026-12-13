import { load, type CheerioAPI, type Cheerio } from 'cheerio'
import type { AnyNode, Element } from 'domhandler'
import type { BuildUpload, DownloadLink, ForumTopic, Uploader, UploaderProfile } from '@shared/types'
import { findPasswords } from '../../../shared/downloads.ts'

export const CSRIN_ORIGIN = 'https://cs.rin.ru'
export const CSRIN_FORUM = `${CSRIN_ORIGIN}/forum`

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function forumUrl(href: string): URL | undefined {
  const url = URL.parse(href, `${CSRIN_FORUM}/`)
  if (!url || !/^https?:$/.test(url.protocol) || !/^(www\.)?cs\.rin\.ru$/i.test(url.host)) return
  if (url.pathname !== '/forum/viewtopic.php' || url.username || url.password) return
  return url
}

export function topicUrl(href: string): string | undefined {
  const url = forumUrl(href)
  if (!url) return
  for (const key of ['t', 'p']) {
    const id = url.searchParams.get(key)
    if (id && /^[1-9]\d*$/.test(id)) return `${CSRIN_FORUM}/viewtopic.php?${key}=${id}`
  }
  return
}

function sessionInfo(dom: CheerioAPI) {
  const logout = dom('#menubar a[href*="ucp.php?"][href*="mode=logout"], #username_logged_in a[href*="mode=logout"]').first()
  const username = clean(logout.text()).match(/\[\s*(.+?)\s*\]/)?.[1] || clean(dom('#username_logged_in .username').text())
  return { signedIn: logout.length > 0, username: username || undefined }
}

export function parseSession(html: string) {
  return sessionInfo(load(html))
}

function pageInfo(dom: CheerioAPI) {
  const { signedIn } = sessionInfo(dom)
  const message = clean(dom('td.gen, p.gen, span.gen, .error, #message, .errorbox').not('.postbody *').text())
  const guest = !signedIn && dom('#menubar a[href*="mode=login"]').length > 0
  const loginRequired = !signedIn && (
    dom('form[action*="mode=login"] input[type=password], .link_removed').length > 0 ||
    /(?:please|must|need to) log ?in|must be (?:registered|logged in)/i.test(message))
  const wait = message.match(/\b(?:\d+\s*(?:seconds?|minutes?)|a few minutes)\b/i)?.[0]
  const error = /(?:cannot (?:make another |use )?search|please wait|try again in|too many requests|search flood)/i.test(message)
    ? `Please wait ${wait ?? 'a few minutes'} before searching cs.rin.ru again.`
    : undefined
  return { signedIn, guest, loginRequired, error }
}

function timestamp(text: string, now: number): string | undefined {
  const relative = text.match(/(\d+|a|an|one) (second|minute|hour|day)s? ago/i)
  if (relative) {
    const units: Record<string, number> = { second: 1000, minute: 60000, hour: 3600000, day: 86400000 }
    return new Date(now - (Number(relative[1]) || 1) * units[relative[2].toLowerCase()]).toISOString()
  }
  if (/just now|less than a minute ago/i.test(text)) return new Date(now).toISOString()
  const date = text.match(/\b(\d{1,2} [a-z]{3,9} \d{4}),? (\d{1,2}:\d{2}(?:\s?[ap]m)?)/i)
  const today = text.match(/\b(today|yesterday),? (\d{1,2}):(\d{2})/i)
  if (today) {
    const result = new Date(now)
    if (/yesterday/i.test(today[1])) result.setDate(result.getDate() - 1)
    result.setHours(Number(today[2]), Number(today[3]), 0, 0)
    return result.toISOString()
  }
  const value = Date.parse(date ? `${date[1]} ${date[2]}` : text)
  return Number.isFinite(value) ? new Date(value).toISOString() : undefined
}

function count(value: string): number | undefined {
  const digits = value.replace(/[,\s]/g, '')
  return /^\d+$/.test(digits) ? Number(digits) : undefined
}

const ACCOUNT = { newDays: 30, establishedDays: 180, establishedPosts: 50, trustedDays: 730, trustedPosts: 1000 }

export function scoreUploader(profile: UploaderProfile, now: number): Uploader {
  const { rank, posts, joinedAt } = profile
  const age = joinedAt ? Math.floor((now - Date.parse(joinedAt)) / 86_400_000) : NaN
  const reasons: string[] = []
  if (rank) reasons.push(`Rank: ${rank}`)
  if (posts !== undefined) reasons.push(`${posts.toLocaleString('en-US')} forum ${posts === 1 ? 'post' : 'posts'}`)
  if (joinedAt && Number.isFinite(age)) reasons.push(`Joined ${new Date(joinedAt).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}`)
  let trust: Uploader['trust'] = 'unknown'
  if (/^(?:permanently )?(?:banned|suspended)$/i.test(rank ?? '')) trust = 'flagged'
  else if (age < ACCOUNT.newDays) trust = 'new'
  else if (/^(?:(?:global |super )?moderator|administrator|trusted uploader)$/i.test(rank ?? '') ||
    (age >= ACCOUNT.trustedDays && (posts ?? 0) >= ACCOUNT.trustedPosts)) trust = 'trusted'
  else if (age >= ACCOUNT.establishedDays && (posts ?? 0) >= ACCOUNT.establishedPosts) trust = 'established'
  else reasons.push('Not enough forum history to rate')
  return { ...profile, trust, reasons }
}

function postAuthor(container: Cheerio<AnyNode>, now: number): Uploader | undefined {
  const name = clean(container.find('.postauthor, .postprofile .username, .postprofile .username-coloured').not('.postbody *').first().text())
  if (!name) return
  const profile = container.find('.profile, .postprofile').not('.postbody *')
  const rank = clean(profile.find('td.postdetails, .profile-rank').first().text())
  const details = clean(profile.find('span.postdetails, .profile-joined, .profile-posts').text())
  const joined = details.match(/Joined:\s*(.+?)(?=Posts:|Location:|$)/i)?.[1]
  const posts = details.match(/Posts:\s*([\d,]+)/i)?.[1]
  const href = container.find('div.gensmall a[href*="mode=viewprofile"]:has(img[alt="Profile"]), .postprofile a[href*="mode=viewprofile"]')
    .not('.postbody *').first().attr('href')
  const userId = href && URL.parse(href, `${CSRIN_FORUM}/`)?.searchParams.get('u')
  return scoreUploader({
    name, rank: rank || undefined, posts: posts ? count(posts) : undefined,
    joinedAt: joined ? timestamp(joined, now) : undefined,
    profileUrl: userId && /^[1-9]\d*$/.test(userId) ? `${CSRIN_FORUM}/memberlist.php?mode=viewprofile&u=${userId}` : undefined
  }, now)
}

function postDate(container: Cheerio<AnyNode>, now: number): string | undefined {
  const metadata = container.find('.gensmall, .notice, .edited').not('.postbody *')
  const edit = metadata.filter((index) => /^Last edited by /i.test(clean(metadata.eq(index).text()))).first()
  const edited = clean(edit.text()).match(/^Last edited by .+? on (.*?)(?:,? edited \d+ times? in total\.?|$)/i)?.[1]
  const posted = container.find('time').not('.postbody *').first().attr('datetime') || clean(metadata.first().text()).split(/Posted:\s*/i).pop()!
  return (edited ? timestamp(edited, now) : undefined) ?? timestamp(posted, now)
}

export function parseSearch(html: string, now = Date.now()) {
  const dom = load(html)
  const topics = new Map<string, ForumTopic>()
  for (const anchor of dom('a.topictitle[href]').toArray()) {
    const link = dom(anchor)
    const url = topicUrl(link.attr('href')!)
    const id = url && new URL(url).searchParams.get('t')
    if (!id || !url || topics.has(id)) continue
    const row = link.closest('tr, li.row')
    const details = row.find('.topicdetails')
    const lastPost = row.find('.lastpost time').attr('datetime') || clean(details.eq(2).text())
    topics.set(id, {
      id, url, title: clean(link.text()),
      forumName: clean(row.find('a[href*="viewforum.php"]').last().text()) || undefined,
      author: clean(row.find('.topicauthor, .topic-poster a').first().text()) || undefined,
      replies: count(details.eq(0).text() || row.find('.posts').text()),
      views: count(details.eq(1).text() || row.find('.views').text()),
      lastPostAt: timestamp(lastPost, now)
    })
  }
  const empty = /search found 0 matches|no (?:suitable )?(?:matches|results|topics) (?:were )?found/i.test(clean(dom('body').text()))
  return { ...pageInfo(dom), topics: [...topics.values()], empty }
}

export function searchTitle(name: string): string {
  return clean(name.replace(/[™®©'’]/g, '').replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(?:digital |game of the year |goty |deluxe |definitive |ultimate |complete |standard |special |collector[s]? |premium |anniversary |enhanced |gold )+edition\b|\bgoty\b/gi, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' '))
}

export function titleScore(title: string, query: string): number {
  const numeral = (word: string) => String(['', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'].indexOf(word))
  const normalize = (value: string) => searchTitle(value).toLowerCase().replace(/\b(?:i{1,3}|iv|vi{0,3}|ix|x)\b/g, numeral)
  const name = normalize(title)
  const wanted = normalize(query)
  if (name === wanted) return 3
  if (` ${name} `.includes(` ${wanted} `)) return 2
  return wanted.split(' ').every((word) => name.split(' ').includes(word)) ? 1 : 0
}

const FILE_HOSTS = [
  '1fichier.com', 'mega.nz', 'mega.io', 'mega.co.nz', 'pixeldrain.com', 'pixeldrain.net', 'pixeldrain.dev',
  'gofile.io', 'drive.google.com', 'mediafire.com', 'dropbox.com', 'onedrive.live.com', '1drv.ms', 'archive.org',
  'buzzheavier.com', 'datanodes.to', 'vikingfile.com', 'qiwi.gg', 'krakenfiles.com', 'send.cm', 'gofile.to',
  'ranoz.gg', 'workupload.com', 'mirrored.to', 'mir.cr', 'rootz.so', 'multiup.org', 'multiup.io', 'multiup.eu',
  'filecrypt.cc', 'filecrypt.co', 'katfile.com', 'rapidgator.net', 'bowfile.com', 'mixdrop.co', 'uploadhaven.com',
  'userscloud.com', 'zippyshare.com', 'terabox.com', 'mocha.my', 'origrid.io', 'patrins.com', 'appnetica.com',
  'internet-archival.xyz'
]
const HOST_WARNING = 'The forum flags this file host as potentially unsafe.'
const SIZE = /\b(\d+(?:[.,]\d+)?)\s*([kmgt]i?b)\b/i
const BUILD = /\b(?:build(?:[ ._-]*id)?[ .:#=_-]*|b(?=\d{7,10}\b))(\d{4,10})\b/i
const VERSION = /(?:^|[^\p{L}\d])v(?:er(?:sion)?)?\.?\s*[:#-]?\s*(\d+(?:\.\d+){1,5}[a-z]?|\d{5,10})(?!\d)/iu
const BARE_VERSION = /\b(\d{1,3}\.\d+\.\d{5,}(?:\.\d+)*[a-z]?)\b/i

function sizeOf(text: string): string | undefined {
  const size = text.match(SIZE)
  return size ? `${size[1]} ${size[2].toUpperCase().replace('IB', 'iB')}` : undefined
}

function download(href: string, caption: string, warned: boolean): DownloadLink | undefined {
  const url = URL.parse(href, `${CSRIN_FORUM}/`)
  if (!url || url.username || url.password) return
  if (url.protocol === 'magnet:' && /^urn:bt(?:ih|mh):/i.test(url.searchParams.get('xt') ?? '')) {
    return { url: url.href, kind: 'magnet', label: 'Magnet' }
  }
  if (!/^https?:$/.test(url.protocol)) return
  const host = url.hostname.replace(/^www\./, '')
  if (/(?:^|\.)(?:steampowered\.com|steamcommunity\.com|steamdb\.info|youtube\.com|youtu\.be)$/i.test(host)) return
  if (/\.(?:png|jpe?g|webp|gif|mp4|nfo|txt)$/i.test(url.pathname)) return
  const attachment = host === 'cs.rin.ru' && url.pathname === '/forum/download/file.php'
  if (host === 'cs.rin.ru') {
    if (!attachment) return
    url.searchParams.delete('sid')
  }
  let kind: DownloadLink['kind']
  if (/\.torrent\b/i.test(url.pathname) || /\.torrent\b/i.test(caption)) kind = 'torrent'
  else if (attachment) {
    // Forum attachments are files on cs.rin.ru itself. Skip screenshots and text.
    if (/\.(?:png|jpe?g|webp|gif|bmp|txt|nfo)$/i.test(caption.trim())) return
    kind = /^torrent$/i.test(caption.trim()) ? 'torrent' : 'direct'
  }
  else if (FILE_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`)) &&
    (url.pathname.length > 1 || url.search || url.hash)) kind = 'filehost'
  else if (/\.(?:zip|rar|7z|iso|tar\.gz)\b|\.\d{3}$/i.test(url.pathname)) kind = 'direct'
  else if (/^(?:download(?: here| link)?|mirror\s*\d*|torrent)$/i.test(caption)) kind = /^torrent/i.test(caption) ? 'torrent' : 'other'
  else return
  const part = `${caption} ${url.pathname}`.match(/\bpart[ ._-]*(\d+)(?:\s*(?:of|\/)\s*(\d+))?/i)
  const note = part ? `Part ${part[1]}${part[2] ? `/${part[2]}` : ''}` : caption.match(/\b\d+ parts?\b/i)?.[0]
  return {
    url: url.href, host, kind, label: kind === 'torrent' ? 'Torrent' : host,
    size: sizeOf(caption), hostWarning: warned, note: warned ? HOST_WARNING : note
  }
}

function flavor(text: string): string | undefined {
  if (/\brepack\b/i.test(text)) return 'Repack'
  if (/\b(?:clean steam files?|csf)\b/i.test(text)) return 'Clean Steam files'
  if (/\bgoldberg\b/i.test(text)) return 'Goldberg emu'
  if (/\b(?:gog|drm[ -]free)\b/i.test(text)) return 'DRM-free'
  return
}

function patchLabel(text: string): string | undefined {
  const normalized = text.replace(/[._-]+/g, ' ')
  if (/\bcrack\s*only\b/i.test(normalized)) return 'Crack only'
  if (/\b(?:update only|incremental update|delta update|update from|xdelta)\b/i.test(normalized)) return 'Update only'
  if (/\b(?:hotfix|fix(?:es)?|patch(?:es)?)\b(?!\s+(?:notes?|included|applied|history|changelog|level)\b)/i.test(normalized) &&
    !/\b(?:includes?|with|plus|and)\s+(?:the |a )?(?:hotfix|fix|patch)\b/i.test(normalized)) return 'Patch or fix'
  return
}

function tinyFile(size: string | undefined): boolean {
  const match = size?.match(SIZE)
  if (!match) return false
  const amount = Number(match[1].replace(',', '.'))
  return /^k/i.test(match[2]) ? amount < 10240 : /^m/i.test(match[2]) && amount < 10
}

function downloadSize(text: string, links: DownloadLink[]): string | undefined {
  const size = sizeOf(text.match(/(?:archive size|download size|repack size|^size)\s*:?\s*[^\n]+/im)?.[0] ?? '') ||
    sizeOf(text.match(/\d+(?:[.,]\d+)?\s*[kmgt]i?b\s+(?:download|compressed)/i)?.[0] ?? '')
  if (size) return size
  const sizes = text.match(/\b\d+(?:[.,]\d+)?\s*[kmgt]i?b\b/gi) ?? []
  const hasTorrent = links.some((link) => link.kind === 'torrent')
  const candidates = hasTorrent ? sizes.filter((value) => !tinyFile(value)) : sizes
  return candidates.length === 1 ? sizeOf(candidates[0]) : undefined
}

function splitLinks(text: string, links: DownloadLink[]): { links: DownloadLink[]; small: boolean }[] {
  const size = downloadSize(text, links)
  const separateSizes = tinyFile(size) && links.some((link) => link.size)
  const parts = text.match(/\b\d+ parts?\b/i)?.[0]
  const regular: DownloadLink[] = []
  const small: DownloadLink[] = []
  for (const link of links) {
    if (link.kind === 'torrent' && tinyFile(link.size)) {
      link.note = [link.note, `Torrent file: ${link.size}`].filter(Boolean).join(', ')
      link.size = undefined
    }
    if (!separateSizes) link.size ??= size
    link.note ??= parts
    if (tinyFile(link.size) && !/\bpart/i.test(link.note ?? '') && link.kind !== 'torrent') small.push(link)
    else regular.push(link)
  }
  return [{ links: regular, small: false }, { links: small, small: true }].filter((set) => set.links.length)
}

function parseBuilds(dom: CheerioAPI, body: Cheerio<Element>, postId: string, postedAt?: string, uploader?: Uploader): BuildUpload[] {
  body.find('script, style, blockquote, .signature, .codeheader, .link_unsafe_note, .tooltip, del, s, strike').remove()
  body.find('.quotetitle').each((_, title) => { dom(title).next('.quotecontent').remove() }).remove()
  body.find('br').replaceWith('\n')
  body.find('div, p, li, pre').before('\n').after('\n')
  const links: DownloadLink[] = []
  const token = (link: DownloadLink) => `\u0001${links.push(link) - 1}\u0002`
  for (const anchor of body.find('a[href]').toArray()) {
    const element = dom(anchor)
    const caption = clean(element.text())
    const link = download(element.attr('href')!, caption, element.hasClass('link_unsafe_reveal'))
    const text = /^(?:https?:|magnet:)/i.test(caption) ? '' : caption
    element.text(` ${text} ${link ? token(link) : ''} `)
  }
  const text = body.text().replace(/(?:https?:\/\/|magnet:\?)[^\s<>"\u0001]+/gi, (href) => {
    const link = download(href.replace(/[),.;\]]+$/, ''), '', false)
    return link ? token(link) : ''
  })
  type Group = { text: string; links: DownloadLink[]; buildId?: string; version?: string; patch?: string }
  const groups: Group[] = []
  let group: Group = { text: '', links: [] }
  for (const line of text.split('\n')) {
    const nextId = line.match(BUILD)?.[1]
    const detected = line.match(VERSION)?.[1] ?? line.match(BARE_VERSION)?.[1]
    const nextVersion = detected && !/^\d{1,2}\.\d{1,2}\.20\d\d$/.test(detected) ? detected : undefined
    const newBuild = nextId && group.buildId && nextId !== group.buildId
    const newVersion = nextVersion && group.version && nextVersion !== group.version
    const info = clean(line.replace(/\u0001\d+\u0002/g, ''))
    const patch = patchLabel(info)
    const changesType = (line.includes('\u0001') || info.length < 50) &&
      (group.patch ? !patch && /\b(?:full (?:game|build)|clean steam files|csf|repack)\b/i.test(info) : patch)
    if (group.links.length && (newBuild || newVersion || changesType)) {
      groups.push(group)
      group = newBuild || newVersion ? { text: '', links: [] } : { text: '', links: [], buildId: group.buildId, version: group.version }
    }
    group.buildId ??= nextId
    group.version ??= nextVersion
    if (!group.links.length) group.patch ??= patch
    group.text += `\n${info}`
    for (const match of line.matchAll(/\u0001(\d+)\u0002/g)) {
      const link = links[Number(match[1])]
      if (!link || group.links.some((other) => other.url === link.url)) continue
      link.size ??= sizeOf(info)
      link.note ??= info.match(/\b(?:\d+ parts?|part \d+(?:\/\d+)?)\b/i)?.[0]
      const label = link.label
      let suffix = 1
      while (group.links.some((other) => other.label === link.label)) link.label = `${label} ${++suffix}`
      group.links.push(link)
    }
  }
  if (group.links.length) groups.push(group)
  // A password can sit anywhere in the post (often one line for every link),
  // so each build tries its own lines first, then the rest of the post.
  const postPasswords = findPasswords(text.replace(/\u0001\d+\u0002/g, ' '))
  return groups.flatMap(({ text, links, buildId, version: number, patch }, index) => {
    const passwords = [...new Set([...findPasswords(text), ...postPasswords])]
    const version = number || text.match(/\bhotfix\s*#?\s*\d+\b/i)?.[0]
    const notes = text.split('\n').find((line) => /^(?:notes?|requires?|includes?|compatible with|updated from)\b/i.test(line) && line.length > 9)
    return splitLinks(text, links).map(({ links: mirrors, small }) => {
      const warning = mirrors.some((link) => link.hostWarning) ? HOST_WARNING : undefined
      const patchReason = patch || (small ? 'File under 10 MB' : undefined)
      return {
        id: `p${postId}-${index}${small ? '-small' : ''}`, postedAt, buildId, version, uploader, patchReason,
        flavor: patch || (patchReason ? 'Small file' : flavor(text)),
        sourcePostUrl: `${CSRIN_FORUM}/viewtopic.php?p=${postId}#p${postId}`,
        label: number ? `v${number}` : version || (buildId ? `Build ${buildId}` : 'Unversioned'),
        notes: [warning, notes?.split(/(?<=[.!?])\s+/)[0].slice(0, 160)].filter(Boolean).join(' ') || undefined,
        passwords: passwords.length ? passwords : undefined,
        links: mirrors
      }
    })
  })
}

export function parseTopic(html: string, now = Date.now()) {
  const dom = load(html)
  const info = pageInfo(dom)
  const title = dom('a.titles, h2.topic-title a').first()
  const url = topicUrl(title.attr('href') ?? '')
  const id = url && new URL(url).searchParams.get('t')
  const topic: ForumTopic | undefined = id && url ? {
    id, url, title: clean(title.text()),
    forumName: clean(dom('a.breadcrumbs[href*="viewforum.php"]').last().text()) || undefined
  } : undefined
  const offsets = new Set<number>()
  for (const anchor of dom('p.gensmall a[href*="start="], .pagination a[href*="start="]').toArray()) {
    const page = forumUrl(dom(anchor).attr('href')!)
    if (!page || page.searchParams.get('t') !== id || dom(anchor).closest('.postbody').length) continue
    const offset = Number(page.searchParams.get('start'))
    if (Number.isSafeInteger(offset) && offset > 0) offsets.add(offset)
  }
  const posts = dom('a[name^=p], div.post[id^=p]').filter((_, item) => /^p\d+$/.test(item.attribs.name || item.attribs.id))
  const builds: BuildUpload[] = []
  if (topic && info.signedIn && !info.loginRequired) {
    for (const [index, post] of posts.toArray().entries()) {
      const postId = (post.attribs.name || post.attribs.id).slice(1)
      const container = dom(post).closest('table.tablebg, div.post')
      const body = container.find('.postbody').first()
      if (!index) {
        const store = body.find('a[href*="store.steampowered.com/app/"]').first().attr('href')
        const appId = store?.match(/^https?:\/\/store\.steampowered\.com\/app\/(\d+)\b/i)?.[1]
        if (appId) topic.appId = Number(appId)
      }
      builds.push(...parseBuilds(dom, body, postId, postDate(container, now), postAuthor(container, now)))
    }
  }
  return { ...info, topic, builds, postCount: posts.length, offsets: [...offsets].sort((left, right) => left - right) }
}
