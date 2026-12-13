import { net } from 'electron'
import { AppError } from '@shared/ipc'

export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'

interface RequestOptions {
  timeoutMs?: number
  headers?: Record<string, string>
  signal?: AbortSignal
}

/**
 * Fetch through Chromium's network stack (respects system proxy settings).
 * Uses the default session, so it never carries cs.rin.ru cookies.
 * For cs.rin.ru use `csrinClient` instead.
 */
export async function request(url: string, opts: RequestOptions = {}): Promise<Response> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 15_000)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  let res: Response
  try {
    res = await net.fetch(url, {
      headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9', ...opts.headers },
      signal
    })
  } catch (err) {
    if (opts.signal?.aborted) throw new AppError('CANCELLED', 'Request cancelled')
    throw new AppError('NETWORK', `Could not reach ${new URL(url).host}: ${(err as Error).message}`)
  }
  if (!res.ok) {
    throw new AppError(res.status === 404 ? 'NOT_FOUND' : 'HTTP', `${new URL(url).host} responded ${res.status}`)
  }
  return res
}

export async function getJson<T>(url: string, opts?: RequestOptions): Promise<T> {
  const res = await request(url, opts)
  try {
    return (await res.json()) as T
  } catch {
    throw new AppError('PARSE', `Unexpected response from ${new URL(url).host}`)
  }
}

export async function getText(url: string, opts?: RequestOptions): Promise<string> {
  const res = await request(url, opts)
  return res.text()
}
