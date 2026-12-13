import { load } from 'cheerio'

// Pure parsing for the host resolvers: API JSON and page HTML in, plain data
// out. No Electron imports and no runtime imports from other app files, so
// tests load this file directly with fixtures. Functions that need host
// matching take it as a parameter.

export interface HostFile {
  name: string
  size?: number
  sha256?: string
  md5?: string
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined)
const bytes = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined)
const hex = (value: unknown, length: number): string | undefined =>
  typeof value === 'string' && new RegExp(`^[0-9a-f]{${length}}$`, 'i').test(value) ? value.toLowerCase() : undefined

/** "1.84 MB", "198.10 MB", "2,5 GiB" to bytes, using 1024 steps as these hosts do. Approximate, for display only. */
export function parseSize(value: string | undefined): number | undefined {
  const match = value?.match(/(\d+(?:[.,]\d+)?)\s*([KMGT]?)i?B\b/i)
  if (!match) return
  const power = ['', 'K', 'M', 'G', 'T'].indexOf(match[2].toUpperCase())
  return Math.round(Number(match[1].replace(',', '.')) * 1024 ** power)
}

// ---------------------------------------------------------------- pixeldrain

export interface PixeldrainFile extends HostFile {
  id: string
}

/** `GET https://pixeldrain.com/api/file/<id>/info`. */
export function parsePixeldrainInfo(json: unknown): PixeldrainFile {
  const data = json as Record<string, unknown> | null
  if (!data || data.success === false) {
    const value = text(data?.value)
    throw new Error(value === 'not_found' || value === 'file_not_found' ? 'pixeldrain says the file does not exist.' : text(data?.message) ?? 'pixeldrain says the file does not exist.')
  }
  if (data.can_download === false) throw new Error(text(data.availability_message) ?? 'pixeldrain does not allow downloading this file.')
  const id = text(data.id)
  const name = text(data.name)
  if (!id || !name) throw new Error('pixeldrain returned an unexpected answer.')
  return { id, name, size: bytes(data.size), sha256: hex(data.hash_sha256, 64) }
}

/** `GET https://pixeldrain.com/api/list/<id>`. */
export function parsePixeldrainList(json: unknown): PixeldrainFile[] {
  const data = json as { success?: boolean; files?: unknown[]; message?: string } | null
  if (!data || data.success === false || !Array.isArray(data.files)) throw new Error(text(data?.message) ?? 'pixeldrain says the list does not exist.')
  const files = data.files.map((file) => parsePixeldrainInfo({ ...(file as object), success: true }))
  if (!files.length) throw new Error('This pixeldrain list is empty.')
  return files
}

/** The mirror's entry URL: pixeldrain's `/u/<id>` path on the mirror's domain. */
export function pixeldrainMirrorUrl(id: string, mirror: string): string {
  if (!/^[A-Za-z0-9]{4,32}$/.test(id)) throw new Error('Invalid pixeldrain id.')
  return `https://${mirror}/u/${id}`
}

/**
 * Where to download from, given the mirror's answer to `/u/<id>`. The mirror
 * redirects to one of its nodes (cdnNN.pixeldrain.eu.cc). In December 2026 it
 * redirected to `/api/filesystem/u/<id>?attach`, which answers 404 on every
 * node, while `/api/file/<id>?download` on the same node serves the file with
 * Range support. Scout keeps the node and uses the working path.
 */
export function pixeldrainNodeUrl(id: string, entry: string, location: string | undefined, isMirror: (hostname: string) => boolean): string {
  if (!location) return entry
  const next = new URL(location, entry)
  if (next.protocol !== 'https:' || !isMirror(next.hostname)) throw new Error('The pixeldrain mirror redirected somewhere unexpected.')
  if (/^\/api\/filesystem\/u\//.test(next.pathname) || next.pathname === `/u/${id}`) return `https://${next.hostname}/api/file/${id}?download`
  return next.href
}

// ---------------------------------------------------------------- gofile

export interface GofileFile extends HostFile {
  id: string
  link: string
}

export type GofileResult =
  | { kind: 'files'; files: GofileFile[] }
  | { kind: 'password'; wrong: boolean }

/** The whole answer of `GET https://api.gofile.io/contents/<code>`: `{ status, data }`. */
export function parseGofileResponse(json: unknown): GofileResult {
  const body = json as { status?: unknown; data?: Record<string, unknown> } | null
  const status = text(body?.status)
  if (!body || !status) throw new Error('gofile returned an unexpected answer.')
  if (status === 'error-notFound') throw new Error('gofile says this file or folder does not exist.')
  if (status === 'error-passwordRequired' || status === 'error-passwordWrong') return { kind: 'password', wrong: status === 'error-passwordWrong' }
  if (status === 'error-rateLimit') throw new Error('gofile is limiting requests right now. Try again later.')
  if (status !== 'ok') throw new Error(`gofile refused the request (${status}).`)
  return parseGofileContents(body.data)
}

/** `data` of a contents answer: a folder with `children`, or a single file. */
export function parseGofileContents(json: unknown): GofileResult {
  const data = json as Record<string, unknown> | null
  if (!data) throw new Error('gofile returned an unexpected answer.')
  if (data.password === true && data.passwordStatus !== 'passwordOk') return { kind: 'password', wrong: data.passwordStatus === 'passwordWrong' }
  if (data.canAccess === false) throw new Error('gofile does not allow access to this content.')
  const items = data.type === 'file' ? [data] : Object.values((data.children ?? {}) as Record<string, Record<string, unknown>>)
  const files: GofileFile[] = []
  for (const item of items) {
    const link = text(item.link)
    const name = text(item.name)
    const id = text(item.id) ?? ''
    if (item.type !== 'file' || !link || !name || item.canAccess === false) continue
    if (!/^https:\/\/[a-z0-9-]+\.gofile\.io\//i.test(link)) continue
    files.push({ id, name, link, size: bytes(item.size), md5: hex(item.md5, 32) })
  }
  if (!files.length) throw new Error('This gofile folder has no files Scout can download.')
  return { kind: 'files', files: files.sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true })) }
}

// ---------------------------------------------------------------- multiup

export interface Mirror {
  host: string
  url: string
  validity: 'valid' | 'unknown' | 'invalid'
}

/** The CSRF token multiup's forms need (mirror list, project password). */
export function parseMultiupCsrf(html: string): string | undefined {
  return load(html)('input[name="_csrf_token"]').attr('value') || undefined
}

/** Mirror buttons on `/en/mirror/<hash>` (a POST): `<a nameHost="..." link="..." validity="...">`. */
export function parseMultiupMirrors(html: string): Mirror[] {
  const $ = load(html)
  const mirrors: Mirror[] = []
  $('a[namehost][link]').each((_, element) => {
    const host = $(element).attr('namehost')?.trim()
    const url = $(element).attr('link')?.trim()
    if (!host || !url || !/^https?:\/\//i.test(url)) return
    const validity = $(element).attr('validity')
    mirrors.push({ host, url, validity: validity === 'valid' || validity === 'invalid' ? validity : 'unknown' })
  })
  return mirrors
}

/**
 * Mirrors Scout can resolve, best first. Multiup's validity flag goes first
 * (working, then unchecked, then invalid), then host preference. Invalid ones
 * are kept as a last resort because the flag is often stale.
 */
export function orderMirrors(mirrors: Mirror[], rank: (url: string) => number): Mirror[] {
  const order = { valid: 0, unknown: 1, invalid: 2 }
  return mirrors
    .filter((mirror) => Number.isFinite(rank(mirror.url)))
    .sort((left, right) => order[left.validity] - order[right.validity] || rank(left.url) - rank(right.url))
}

/** File name from the mirror page title, "Mirror list <name> - Mirror Upload - MultiUp.io". */
export function parseMultiupName(html: string): string | undefined {
  const title = load(html)('title').text().trim()
  return title.match(/^(?:Mirror list|Liste d'hébergeurs|Download|Télécharger)\s+(.+?)\s+-\s+(?:Mirror Upload|Upload mirroir)/i)?.[1]
}

export interface MultiupProject {
  needsPassword: boolean
  csrf?: string
  files: Array<{ url: string; name: string }>
}

/** `/en/project/<hash>`: a password form, or the list of files. */
export function parseMultiupProject(html: string, base = 'https://multiup.io/'): MultiupProject {
  const $ = load(html)
  const csrf = $('input[name="_csrf_token"]').attr('value') || undefined
  const needsPassword = $('input[name="password"]').length > 0
  const files: MultiupProject['files'] = []
  const seen = new Set<string>()
  $('a[href*="/download/"]').each((_, element) => {
    const href = $(element).attr('href')!
    const url = new URL(href, base)
    if (!/^\/(?:[a-z]{2}\/)?download\/[a-f0-9]{32}\/[^/]+$/i.test(url.pathname) || url.hostname !== new URL(base).hostname) return
    if (seen.has(url.pathname)) return
    seen.add(url.pathname)
    const title = $(element).attr('title') ?? $(element).text()
    const name = title.trim().replace(/\s*\(\s*[\d.,]+\s*[KMGT]?i?B\s*\)\s*$/i, '').trim() || decodeURIComponent(url.pathname.split('/').pop()!)
    files.push({ url: url.href, name })
  })
  return { needsPassword: needsPassword && !files.length, csrf, files }
}

// ---------------------------------------------------------------- filecrypt

export interface FilecryptRow {
  host: string
  fileName?: string
  size?: number
  status: 'online' | 'offline' | 'unknown'
  /** `/Link/<id>.html`, which redirects to the host's page. */
  href: string
}

const DOMAIN = /\b((?:[a-z0-9-]+\.)+(?:com|io|my|net|online|org|eu|cc|to|co|nz|gg|so|me|ag|click))\b/gi

/**
 * Mirror rows of an unlocked container. Filecrypt changes its markup often,
 * so this reads each `<tr>` loosely: the link id from an `openLink('id')`
 * handler or a `/Link/<id>.html` href, the host from the row's domain name,
 * a file name, a size, and an online or offline marker.
 */
export function parseFilecryptRows(html: string, base = 'https://filecrypt.cc/'): FilecryptRow[] {
  const $ = load(html)
  const rows: FilecryptRow[] = []
  $('tr').each((_, element) => {
    const row = $(element)
    const markup = $.html(row)
    const id = markup.match(/openLink\(\s*['"]([A-Za-z0-9_-]{4,})['"]/)?.[1] ?? markup.match(/\/Link\/([A-Za-z0-9_-]{4,})\.html/)?.[1]
    if (!id) return
    const rowText = row.text().replace(/[​-‍﻿]/g, ' ')
    const external = row.find('a.external_link').first().text().replace(/[​-‍﻿]/g, '').trim()
    const domains = [external, ...(rowText.match(DOMAIN) ?? []), ...row.find('img[alt], [title]').map((_, item) => $(item).attr('alt') ?? $(item).attr('title') ?? '').get()]
      .map((value) => value.trim().toLowerCase())
      .filter((value) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(value))
    if (!domains.length) return
    const titled = row.find('td[title]').map((_, item) => $(item).attr('title')?.trim() ?? '').get()
    const name = titled.find((value) => value && value !== 'n/a' && /\.[a-z0-9]{2,4}$/i.test(value)) ??
      rowText.match(/[^\s/\\]+\.(?:part\d+\.rar|rar|zip|7z|\d{3}|bin|exe|iso)\b/i)?.[0]
    const statusMarkup = row.find('.online, .offline, td.status, [class*="status"]').map((_, item) => $(item).attr('class') ?? '').get().join(' ')
    rows.push({
      host: domains[0],
      fileName: name,
      size: parseSize(rowText),
      status: /\bonline\b/.test(statusMarkup) ? 'online' : /\boffline\b/.test(statusMarkup) ? 'offline' : 'unknown',
      href: new URL(`/Link/${id}.html`, base).href
    })
  })
  return rows
}

export interface FilecryptFile {
  fileName?: string
  /** Row links to follow, best first. */
  links: string[]
}

/** One entry per file, with the supported mirrors to try for it, best first. */
export function chooseFilecryptLinks(rows: FilecryptRow[], rankDomain: (domain: string) => number, perFile = 3): FilecryptFile[] {
  const order = { online: 0, unknown: 1, offline: 2 }
  const usable = rows.filter((row) => Number.isFinite(rankDomain(row.host)))
  const groups = new Map<string, FilecryptRow[]>()
  for (const row of usable) {
    const key = row.fileName ?? ''
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right, undefined, { numeric: true }))
    .map(([, group]) => {
      group.sort((left, right) => order[left.status] - order[right.status] || rankDomain(left.host) - rankDomain(right.host))
      return { fileName: group[0].fileName, links: group.slice(0, perFile).map((row) => row.href) }
    })
}

// ---------------------------------------------------------------- vikingfile, mocha, origrid

/** The vikingfile page: `<title>` is the file name, or "File not found". */
export function parseVikingPage(html: string, status: number): { name: string } {
  const title = load(html)('title').text().trim()
  if (status === 404 || /^file not found$/i.test(title)) throw new Error('vikingfile says the file does not exist.')
  if (!title) throw new Error('vikingfile returned an unexpected page.')
  return { name: title }
}

/** A finished vikingfile download link, as the page sets it on `#download-link` after its check. */
export function vikingDownloadLink(href: unknown): string | undefined {
  if (typeof href !== 'string') return
  try {
    const url = new URL(href)
    return url.protocol === 'https:' && /(?:^|\.)(?:vikingfile\.com|vik1ngf1le\.online)$/.test(url.hostname) && /^\/d\//.test(url.pathname) ? url.href : undefined
  } catch {
    return
  }
}

/** `GET https://api.mocha.my/api/shares/<token>`. */
export function parseMochaShare(json: unknown): HostFile & { passwordProtected: boolean } {
  const data = json as { share?: Record<string, unknown>; publicShare?: Record<string, unknown>; error?: string } | null
  const share = data?.publicShare ?? data?.share
  if (!share) throw new Error(text(data?.error) ?? 'mocha says the share does not exist.')
  if (share.isActive === false || share.dmcaLocked === true) throw new Error('This mocha share is no longer available.')
  if (share.isFolder === true) throw new Error('mocha folders are not supported yet.')
  if (share.status === 'failed') throw new Error('mocha says this upload failed.')
  if (share.status === 'finalizing') throw new Error('mocha is still processing this upload. Try again later.')
  const name = text(share.originalName)
  if (!name) throw new Error('mocha returned an unexpected answer.')
  return { name, size: bytes(share.fileSize), passwordProtected: share.passwordProtected === true }
}

/**
 * True for the signed storage URL mocha's page navigates to, e.g.
 * `https://stor9.zeppla.online/<id>/<name>?token=...&expires=...`: https,
 * the file's own name as the last path segment, and a token. Anything else
 * (an ad the page navigated to) is not the file.
 */
export function mochaFileUrl(raw: string, name: string): boolean {
  try {
    const url = new URL(raw)
    const last = decodeURIComponent(url.pathname.split('/').pop() ?? '')
    return url.protocol === 'https:' && !url.username && !url.password && last === name && url.searchParams.has('token')
  } catch {
    return false
  }
}

/** The origrid download page: the one real button, file name, exact size and any wait. */
export function parseOrigridPage(html: string, base: string): HostFile & { url: string; waitSeconds: number } {
  const $ = load(html)
  const href = $('a[data-origrid="download"]').attr('href')
  if (!href || !/^\/dl\/[A-Za-z0-9._-]+$/.test(href)) throw new Error('origrid did not show a download button.')
  const name = $('[data-origrid="name"]').first().text().trim()
  const size = Number($('[data-origrid="size"]').attr('data-origrid-bytes'))
  const wait = Number(html.match(/waitSeconds:\s*(\d+)/)?.[1] ?? 0)
  return {
    url: new URL(href, base).href,
    name: name || 'download',
    size: Number.isSafeInteger(size) && size > 0 ? size : undefined,
    waitSeconds: Math.min(wait, 600)
  }
}

// ---------------------------------------------------------------- privatebin

const PASTE_URL = /https?:\/\/[^\s<>"'`]+/gi
const PASTE_HOST_ORDER = ['pixeldrain', 'origrid', 'gofile', 'vikingfile', 'mocha', 'multiup', 'filecrypt']

/** Unique HTTP(S) URLs from a decrypted PrivateBin paste's text and anchors, in order. */
export function extractPrivatebinUrls(bodyText: string, hrefs: string[] = []): string[] {
  const seen = new Set<string>()
  const urls: string[] = []
  const add = (raw: string): void => {
    const cleaned = raw.trim().replace(/[),.;\]}]+$/, '')
    if (!/^https?:\/\//i.test(cleaned) || seen.has(cleaned)) return
    seen.add(cleaned)
    urls.push(cleaned)
  }
  for (const match of bodyText.matchAll(PASTE_URL)) add(match[0])
  for (const href of hrefs) add(href)
  return urls
}

export interface PrivatebinChoice {
  url: string
  alternatives?: string[]
}

/**
 * Turns supported mirror URLs from a PrivateBin paste into one or more parts
 * with fallback alternatives, preferring direct hosts over container hosts.
 */
export function choosePrivatebinLinks(
  urls: string[],
  hostOf: (url: string) => string | undefined
): PrivatebinChoice[] {
  const byHost = new Map<string, string[]>()
  for (const url of urls) {
    const host = hostOf(url)
    if (!host || host === 'privatebin') continue
    const list = byHost.get(host) ?? []
    if (!list.includes(url)) list.push(url)
    byHost.set(host, list)
  }
  const rank = (host: string): number => {
    const index = PASTE_HOST_ORDER.indexOf(host)
    return index < 0 ? PASTE_HOST_ORDER.length : index
  }
  const groups = [...byHost.entries()]
    .sort(([left], [right]) => rank(left) - rank(right))
    .map(([, list]) => list)
  if (!groups.length) return []
  const [primary, ...rest] = groups
  if (primary.length === 1) {
    const alternatives = rest.filter((list) => list.length === 1).map((list) => list[0])
    return [{ url: primary[0], alternatives: alternatives.length ? alternatives : undefined }]
  }
  return primary.map((url, index) => {
    const alternatives = rest.filter((list) => list.length === primary.length).map((list) => list[index])
    return { url, alternatives: alternatives.length ? alternatives : undefined }
  })
}
