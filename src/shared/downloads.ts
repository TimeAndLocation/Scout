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

/** Password mentioned in a post or link note, e.g. "password: cs.rin.ru". */
export function archivePassword(...texts: Array<string | undefined>): string | undefined {
  for (const text of texts) {
    const match = text?.match(/\bpass(?:word)?\s*(?:is\s*)?[:=-]?\s*["'`]?([^\s"'`<>]{1,64})/i)
    if (match) return match[1].replace(/[.,;)]+$/, '')
  }
  return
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

/** The forum's usual archive password. Always tried, after any password the post names. */
export const DEFAULT_PASSWORD = 'cs.rin.ru'

export function passwordsToTry(postPassword: string | undefined): string[] {
  return [...new Set([postPassword, DEFAULT_PASSWORD].filter((value): value is string => !!value))]
}
