import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { lstat, realpath } from 'node:fs/promises'

// Path and URL checks for everything the downloader writes or fetches.
// No Electron imports, so tests can load this file directly.

/** Only plain http(s) URLs without credentials. cs.rin.ru must use https. */
export function webUrl(raw: unknown): URL {
  if (typeof raw !== 'string' || raw.length > 16384 || /[\x00-\x20"\\]/.test(raw)) throw new Error('Invalid URL.')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('Invalid URL.')
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password ||
    (/(?:^|\.)cs\.rin\.ru$/i.test(url.hostname) && url.origin !== 'https://cs.rin.ru')) throw new Error('Unsupported URL.')
  return url
}

const reserved = /^(?:con|aux|nul|prn|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?: *\.|$)/i
const invalid = /[\x00-\x1f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g

/** A single Windows-safe file or folder name. */
export function safeName(value: string, fallback = 'file'): string {
  const name = value.replace(invalid, '_').trim().slice(0, 160).replace(/[. ]+$/, '')
  return !name || reserved.test(name) ? `_${name || fallback}` : name
}

/** File name from Content-Disposition, falling back to the URL path. */
export function fileName(url: URL, disposition: string): string {
  const encoded = disposition.match(/(?:^|;)\s*filename\*\s*=\s*utf-8'[^']*'([^;]+)/i)?.[1]
  const plain = disposition.match(/(?:^|;)\s*filename\s*=\s*(?:"([^"]+)"|([^;]+))/i)
  let name: string
  try {
    name = encoded ? decodeURIComponent(encoded.trim()) : (plain?.[1] ?? plain?.[2])?.trim() ?? decodeURIComponent(url.pathname.split('/').pop() || '')
  } catch {
    name = url.pathname.split('/').pop() || ''
  }
  if (/[/\\]|^\.{1,2}$|^[a-z]:/i.test(name)) throw new Error('The server sent an unsafe file name.')
  if (!name || name === 'file.php') name = `download-${url.searchParams.get('id') ?? Date.now()}`
  return safeName(name)
}

/** True when a response is a web page rather than a file. */
export function htmlResponse(type: string | undefined, disposition: string | undefined): boolean {
  const attachment = /^\s*attachment\b/i.test(disposition ?? '') || /filename\*?\s*=/i.test(disposition ?? '')
  if (/filename\*?\s*=[^;]*\.x?html?["']?\s*(?:;|$)/i.test(disposition ?? '')) return true
  return !attachment && /^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(type ?? '')
}

/** Joins a relative path to `root`, refusing anything that would leave it. */
export function inside(root: string, path: string): string {
  const segments = path.split(/[\\/]/)
  if (!isAbsolute(root)) throw new Error('Download folder must be an absolute path.')
  const bad = segments.find((name) => !name || name === '.' || name === '..' || name !== safeName(name))
  if (bad !== undefined) throw new Error(`Unsafe file name: ${bad || '(empty)'}`)
  const target = join(root, ...segments)
  const rel = relative(root, target)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new Error('Path outside the download folder.')
  return target
}

/** Resolves when `path` is a real directory, not a link or junction to somewhere else. */
export async function checkedFolder(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new Error('Folder must be an absolute path.')
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || relative(resolve(path), await realpath(path)).length) {
    throw new Error('The folder moved or is a link to another location.')
  }
  return path
}

const LISTING_ROOT = resolve('/scout-listing-check')

/** Rejects 7-Zip `l -slt` listings with unsafe names, links or alternate streams. */
export function validateListing(output: string): string[] {
  const paths: string[] = []
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('Path = ')) {
      const path = line.slice(7)
      inside(LISTING_ROOT, path)
      paths.push(path)
    }
    if (/^(?:(?:Symbolic Link|Hard Link|Reparse Point|Alternate Stream|Link) = (?!-?$).+|Attributes = (?:\S*L|.*\sl[rwx-])|Anti = \+)/i.test(line)) {
      throw new Error('The archive contains links or special files. Scout did not extract it.')
    }
  }
  if (!paths.length) throw new Error('The archive is empty or unreadable.')
  return paths
}

const SAFE_RAR_SERVICES = new Set(['QO', 'RR', 'CMT', 'AV', 'ACL', 'SUB'])

/** Rejects UnRAR `lta` listings with unsafe names, links, reparse points or alternate streams. */
export function validateUnrarListing(output: string): string[] {
  const paths: string[] = []
  for (const block of output.split(/\r?\n\s*\r?\n/)) {
    let name: string | undefined
    let type: string | undefined
    let attributes: string | undefined
    let hasTarget = false
    for (const line of block.split(/\r?\n/)) {
      const match = line.match(/^\s*(Name|Type|Target|Attributes): (.*)$/)
      if (!match) continue
      const [, key, value] = match
      if (key === 'Name') name = value
      else if (key === 'Type') type = value.trim()
      else if (key === 'Target') hasTarget = true
      else if (key === 'Attributes') attributes = value.trim()
    }
    if (hasTarget) {
      throw new Error('The archive contains links or special files. Scout did not extract it.')
    }
    if (!type && !name) continue
    if (type === 'Service') {
      if (!name || !SAFE_RAR_SERVICES.has(name.trim())) {
        throw new Error('The archive contains links or special files. Scout did not extract it.')
      }
      continue
    }
    if (type && type !== 'File' && type !== 'Directory') {
      throw new Error('The archive contains links or special files. Scout did not extract it.')
    }
    if (attributes && /^(?:\S*L|l[rwx-])/.test(attributes)) {
      throw new Error('The archive contains links or special files. Scout did not extract it.')
    }
    if (name !== undefined) {
      inside(LISTING_ROOT, name)
      paths.push(name)
    }
  }
  if (!paths.length) throw new Error('The archive is empty or unreadable.')
  return paths
}
