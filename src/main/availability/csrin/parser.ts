import { load, type CheerioAPI, type Cheerio } from 'cheerio'
import type { Element } from 'domhandler'
import type { BuildCandidate, DownloadLink, ForumTopic } from '@shared/types'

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
const BUILD = /\bbuild(?:[ ._-]*id)?[ .:#=_-]*(\d{4,10})\b/i
const VERSION = /(?:^|[^\p{L}\d])v(?:er(?:sion)?)?\.?\s*[:#-]?\s*(\d+(?:\.\d+){1,5}[a-z]?|\d{5,10})(?!\d)/iu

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
  else if (FILE_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`)) &&
    (url.pathname.length > 1 || url.search || url.hash)) kind = 'filehost'
  else if (/\.(?:zip|rar|7z|iso|tar\.gz|001)\b/i.test(url.pathname) || (attachment && /\.(?:zip|rar|7z)\b/i.test(caption))) kind = 'direct'
  else if (/^(?:download(?: here| link)?|mirror\s*\d*|torrent)$/i.test(caption)) kind = /^torrent/i.test(caption) ? 'torrent' : 'other'
  else return
  const part = `${caption} ${url.pathname}`.match(/\bpart[ ._-]*(\d+)(?:\s*(?:of|\/)\s*(\d+))?/i)
  const note = part ? `Part ${part[1]}${part[2] ? `/${part[2]}` : ''}` : caption.match(/\b\d+ parts?\b/i)?.[0]
  return {
    url: url.href, host, kind, label: kind === 'torrent' ? 'Torrent' : host,
    size: sizeOf(caption), note: warned ? HOST_WARNING : note
  }
}

function flavor(text: string): string | undefined {
  if (/\brepack\b/i.test(text)) return 'Repack'
  if (/\b(?:clean steam files?|csf)\b/i.test(text)) return 'Clean Steam files'
  if (/\bgoldberg\b/i.test(text)) return 'Goldberg emu'
  if (/\b(?:gog|drm[ -]free)\b/i.test(text)) return 'DRM-free'
  if (/\b(?:update only|patch only|incremental update)\b/i.test(text)) return 'Update only'
  return
}

function parseBuilds(dom: CheerioAPI, body: Cheerio<Element>, postId: string, postedAt?: string): BuildCandidate[] {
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
  type Group = { text: string; links: DownloadLink[]; buildId?: string; version?: string }
  const groups: Group[] = []
  let group: Group = { text: '', links: [] }
  for (const line of text.split('\n')) {
    const nextId = line.match(BUILD)?.[1]
    const nextVersion = line.match(VERSION)?.[1]
    const newBuild = nextId && group.buildId && nextId !== group.buildId
    const newVersion = nextVersion && group.version && nextVersion !== group.version
    if (group.links.length && (newBuild || newVersion)) {
      groups.push(group)
      group = { text: '', links: [] }
    }
    group.buildId ??= nextId
    group.version ??= nextVersion
    const info = clean(line.replace(/\u0001\d+\u0002/g, ''))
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
  return groups.map(({ text, links, buildId, version: number }, index) => {
    const version = number || text.match(/\bhotfix\s*#?\s*\d+\b/i)?.[0]
    const size = sizeOf(text.match(/(?:archive size|download size|^size)\s*:?\s*[^\n]+/im)?.[0] ?? '') ||
      sizeOf(text.match(/\d+(?:[.,]\d+)?\s*[kmgt]i?b\s+(?:download|compressed)/i)?.[0] ?? '') ||
      (text.match(/\b\d+(?:[.,]\d+)?\s*[kmgt]i?b\b/gi)?.length === 1 ? sizeOf(text) : undefined)
    const parts = text.match(/\b\d+ parts?\b/i)?.[0]
    for (const link of links) {
      link.size ??= size
      link.note ??= parts
    }
    const notes = text.split('\n').find((line) => /^(?:notes?|requires?|includes?|compatible with|updated from)\b/i.test(line) && line.length > 9)
    const warning = links.some((link) => link.note === HOST_WARNING) ? HOST_WARNING : undefined
    return {
      id: `p${postId}-${index}`, postedAt, buildId, version, flavor: flavor(text),
      sourcePostUrl: `${CSRIN_FORUM}/viewtopic.php?p=${postId}#p${postId}`,
      label: number ? `v${number}` : version || (buildId ? `Build ${buildId}` : 'Upload'),
      notes: [warning, notes?.split(/(?<=[.!?])\s+/)[0].slice(0, 160)].filter(Boolean).join(' ') || undefined,
      links
    }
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
  const builds: BuildCandidate[] = []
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
      const time = container.find('time').first().attr('datetime') || clean(container.find('.gensmall').first().text()).split(/Posted:\s*/i).pop()!
      builds.push(...parseBuilds(dom, body, postId, timestamp(time, now)))
    }
  }
  return { ...info, topic, builds, postCount: posts.length, offsets: [...offsets].sort((left, right) => left - right) }
}
