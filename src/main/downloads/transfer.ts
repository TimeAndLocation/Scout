import { net, session } from 'electron'
import { createWriteStream, existsSync } from 'node:fs'
import { rename, rm, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { BROWSER_UA } from '../services/http'
import { csrinSession, csrinUserAgent, fetchHtml, isSecurityCheck } from '../availability/csrin/client'
import { CSRIN_FORUM } from '../availability/csrin/parser'
import { isPixeldrainMirror } from '@shared/hosts'
import { encryptedDns } from '../services/dns'
import { hostsSession } from './hosts/browser'
import { rangeHeaders, resumeDecision, retryableStatus, type ResumeState } from './resume'
import { fileName, htmlResponse, inside, safeName, webUrl } from './safety'

const RESPONSE_TIMEOUT_MS = 45_000
const STALL_TIMEOUT_MS = 90_000
const GITHUB_ORIGINS = ['https://github.com', 'https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com']

/** A failure worth retrying later from where it stopped: lost connection, stall, server error. */
export class RetryableError extends Error {}

/** The server refused the file with this status. A resolved host URL that expired answers 401, 403, 404 or 410. */
export class HttpError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export interface TransferOptions {
  /** Absolute folder to save into. The file name is sanitized and kept inside it. */
  folder: string
  signal: AbortSignal
  /** Refuse files larger than this. */
  limit?: number
  /** Save under this name instead of the server's. */
  name?: string
  /** Only follow redirects to GitHub's release hosts, without cookies. */
  github?: boolean
  /** Use the hosts browser session, with the cookies and user agent of the page a resolver loaded. */
  hostsSession?: boolean
  /** Continue `<resume.name>.download` with a Range request when it exists. */
  resume?: ResumeState
  /** Keep the `.download` file when the transfer fails, so it can be resumed. */
  keepPartial?: boolean
  /** Called once the response is accepted, with what a later resume needs. */
  started?(state: ResumeState, offset: number): void
  progress?(received: number, size: number | undefined, name: string): void
  /** Explains why a resume started over, e.g. the server ignored the range. */
  restarted?(reason: string): void
}

export type TransferResult =
  | { kind: 'file'; path: string; name: string; size: number }
  /** The URL answered with a web page. Nothing was written. */
  | { kind: 'page'; url: string }

/** `name`, or `name (2).ext` and so on, so an existing file is never replaced. */
export function uniqueName(folder: string, name: string): string {
  const ext = /\.part\d+\.rar$/i.test(name) ? name.match(/\.part\d+\.rar$/i)![0] : /\.7z\.\d{3}$/i.test(name) ? name.match(/\.7z\.\d{3}$/i)![0] : extname(name)
  const stem = name.slice(0, name.length - ext.length)
  for (let index = 1; index < 1000; index++) {
    const candidate = index === 1 ? name : `${stem} (${index})${ext}`
    if (!existsSync(inside(folder, candidate)) && !existsSync(inside(folder, `${candidate}.download`))) return candidate
  }
  throw new Error('Too many files with the same name in the download folder.')
}

function readSome(response: Electron.IncomingMessage, max = 65536): Promise<string> {
  return new Promise((resolve) => {
    let text = ''
    const done = (): void => {
      response.removeAllListeners('data')
      resolve(text)
    }
    response.on('data', (chunk: Buffer) => {
      text += chunk.toString('utf8')
      if (text.length >= max) done()
    })
    response.once('end', done)
    response.once('error', done)
  })
}

interface Hop {
  url: URL
  redirects: number
  solved: boolean
}

function open(hop: Hop, options: TransferOptions, headers: Record<string, string>): Promise<{ request: Electron.ClientRequest; result: Electron.IncomingMessage | string }> {
  const { url } = hop
  const csrin = url.origin === 'https://cs.rin.ru'
  const hosts = !csrin && !options.github && options.hostsSession
  const request = net.request({
    url: url.href,
    redirect: 'manual',
    credentials: options.github ? 'omit' : 'include',
    session: csrin ? csrinSession() : hosts ? hostsSession() : session.defaultSession
  })
  // The hosts session keeps its own user agent, which matches the page that set its cookies.
  if (!hosts) request.setHeader('User-Agent', csrin ? csrinUserAgent() : BROWSER_UA)
  request.setHeader('Accept', '*/*')
  for (const [name, value] of Object.entries(headers)) request.setHeader(name, value)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      request.abort()
      reject(new RetryableError('The server did not respond in time.'))
    }, RESPONSE_TIMEOUT_MS)
    const finish = (value: Electron.IncomingMessage | string): void => {
      clearTimeout(timer)
      resolve({ request, result: value })
    }
    request.once('redirect', (_status, _method, next) => finish(next))
    request.once('response', (response) => finish(response))
    request.once('abort', () => {
      clearTimeout(timer)
      reject(new Error('Cancelled'))
    })
    request.once('error', (error) => {
      clearTimeout(timer)
      reject(new RetryableError(`Network error: ${error.message}`))
    })
    request.end()
  })
}

const header = (response: Electron.IncomingMessage, name: string): string | undefined => {
  const value = response.headers[name]
  return Array.isArray(value) ? value[0] : value || undefined
}

async function partialSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size
  } catch {
    return 0
  }
}

/**
 * Streams one URL to disk. Follows redirects by hand so every hop is checked
 * and only cs.rin.ru gets the forum cookies. Writes to `<name>.download` and
 * renames when complete, so a partial file is never mistaken for a finished one.
 * With `resume`, continues an existing partial file through a Range request.
 */
export async function transfer(raw: string, options: TransferOptions): Promise<TransferResult> {
  const { signal, limit } = options
  let hop: Hop = { url: webUrl(raw), redirects: 0, solved: false }
  const resume = options.resume
  let offset = resume ? await partialSize(inside(options.folder, `${safeName(resume.name)}.download`)) : 0
  for (;;) {
    signal.throwIfAborted()
    if (options.github && !GITHUB_ORIGINS.includes(hop.url.origin)) throw new Error('GitHub redirected to an unexpected host.')
    // One request that names the mirror in the clear gets its address blocked on the user's network. See services/dns.ts.
    if (isPixeldrainMirror(hop.url.hostname) && !(await encryptedDns())) {
      throw new Error('Scout only contacts the pixeldrain mirror over DNS over HTTPS, and that is not working right now.')
    }
    const headers = resume ? rangeHeaders(offset, resume) : {}
    if (offset > 0 && !headers.Range) {
      options.restarted?.('The server gave no way to check the file had not changed.')
      offset = 0
    }
    const { request, result } = await open(hop, options, headers)
    const abort = (): void => request.abort()
    signal.addEventListener('abort', abort, { once: true })
    let completed = false
    try {
      if (typeof result === 'string') {
        if (hop.redirects >= 10) throw new Error('Too many redirects.')
        hop = { ...hop, url: webUrl(new URL(result, hop.url).href), redirects: hop.redirects + 1 }
        continue
      }
      const type = String(result.headers['content-type'] ?? '')
      const disposition = String(result.headers['content-disposition'] ?? '')
      const status = result.statusCode
      if (status !== 206 && status !== 416 && (htmlResponse(type, disposition) || (status === 401 && hop.url.origin === 'https://cs.rin.ru'))) {
        if (options.github) throw new Error('GitHub returned a page instead of the release file.')
        if (hop.url.origin === 'https://cs.rin.ru' && !hop.solved && isSecurityCheck(await readSome(result))) {
          // Pass the forum's security check with a normal page, then ask again.
          await fetchHtml(`${CSRIN_FORUM}/index.php`, signal)
          hop = { ...hop, solved: true }
          continue
        }
        return { kind: 'page', url: hop.url.href }
      }

      const validators = { etag: header(result, 'etag'), lastModified: header(result, 'last-modified') }
      let append = false
      let size: number | undefined
      if (offset > 0 && resume && status >= 400 && status !== 416) {
        // An error answer says nothing about the partial file. Keep it, so a retry or a fresh link can continue it.
        if (retryableStatus(status)) throw new RetryableError(`The server answered HTTP ${status}.`)
        throw new HttpError(status, status === 404 ? 'The file is gone (HTTP 404).' : `Download failed (HTTP ${status}).`)
      }
      if (offset > 0 && resume) {
        const decision = resumeDecision(offset, resume, { status, contentRange: header(result, 'content-range'), ...validators })
        if (decision.action === 'complete') {
          const path = inside(options.folder, uniqueFinal(options.folder, resume.name))
          await rename(inside(options.folder, `${safeName(resume.name)}.download`), path)
          completed = true
          return { kind: 'file', path, name: safeName(resume.name), size: offset }
        }
        if (decision.action === 'append') {
          append = true
          size = decision.total
        } else {
          options.restarted?.(decision.reason)
          offset = 0
          if (!decision.reuse) continue
        }
      }
      if (!append && (status < 200 || status >= 300)) {
        if (retryableStatus(status)) throw new RetryableError(`The server answered HTTP ${status}.`)
        throw new HttpError(status, status === 404 ? 'The file is gone (HTTP 404).' : `Download failed (HTTP ${status}).`)
      }
      if (!append) {
        const length = Number(header(result, 'content-length'))
        size = result.headers['content-encoding'] || !Number.isFinite(length) || length <= 0 ? undefined : length
      }
      if (limit && size && size > limit) throw new Error('The file is larger than expected.')
      const name = resume ? safeName(resume.name) : uniqueName(options.folder, safeName(options.name ?? fileName(hop.url, disposition)))
      const partial = inside(options.folder, `${name}.download`)
      options.started?.({
        name,
        total: size,
        etag: append ? (validators.etag ?? resume?.etag) : validators.etag,
        lastModified: append ? (validators.lastModified ?? resume?.lastModified) : validators.lastModified
      }, append ? offset : 0)
      await save(result as unknown as Readable, partial, append ? offset : 0, size, name, options)
      const final = inside(options.folder, resume ? uniqueFinal(options.folder, name) : name)
      await rename(partial, final)
      completed = true
      return { kind: 'file', path: final, name: basename(final), size: size ?? (await partialSize(final)) }
    } finally {
      signal.removeEventListener('abort', abort)
      if (!completed) request.abort()
    }
  }
}

/** Final name for a resumed file: its own name unless something else took it meanwhile. */
function uniqueFinal(folder: string, name: string): string {
  const safe = safeName(name)
  return existsSync(inside(folder, safe)) ? uniqueName(folder, safe) : safe
}

const FS_CODE = /^E(?!CONNRESET|CONNABORTED|TIMEDOUT|PIPE|AI_AGAIN|NOTFOUND|HOSTUNREACH|NETUNREACH)[A-Z]+$/

async function save(body: Readable, partial: string, offset: number, size: number | undefined, name: string, options: TransferOptions): Promise<void> {
  const { signal, limit } = options
  let received = offset
  let stall: NodeJS.Timeout | undefined
  const stalled = new AbortController()
  const arm = (): void => {
    clearTimeout(stall)
    stall = setTimeout(() => stalled.abort(new RetryableError('The download stalled.')), STALL_TIMEOUT_MS)
  }
  options.progress?.(received, size, name)
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      received += chunk.length
      arm()
      if (limit && received > limit) return done(new Error('The file is larger than expected.'))
      options.progress?.(received, size, name)
      done(null, chunk)
    }
  })
  const output = createWriteStream(partial, { flags: offset > 0 ? 'a' : 'w', highWaterMark: 1 << 20 })
  arm()
  try {
    await pipeline(body, meter, output, { signal: AbortSignal.any([signal, stalled.signal]) })
    if (size && received !== size) throw new RetryableError('The connection closed before the file finished.')
  } catch (error) {
    if (!options.keepPartial) await rm(partial, { force: true }).catch(() => undefined)
    if (signal.aborted) throw error
    if (stalled.signal.aborted) throw stalled.signal.reason
    const code = (error as NodeJS.ErrnoException).code
    if (error instanceof RetryableError || /larger than expected/.test((error as Error).message) || (typeof code === 'string' && FS_CODE.test(code))) throw error
    // Anything else here is the response stream breaking off.
    throw new RetryableError(`The connection was lost: ${(error as Error).message}`)
  } finally {
    clearTimeout(stall)
  }
}
