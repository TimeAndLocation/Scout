// Pure HTTP resume logic. transfer.ts sends the headers and follows the decision.

export interface Validators {
  /** Strong ETag from the first response. Weak ETags (W/"...") cannot be used with If-Range. */
  etag?: string
  lastModified?: string
}

export interface ResumeState extends Validators {
  /** File name chosen on the first response. The partial file is `<name>.download`. */
  name: string
  /** Full size from the first response, when known. */
  total?: number
}

/** The usable validator, or undefined when resuming would be unsafe. */
export function validatorFor(validators: Validators): string | undefined {
  const etag = validators.etag?.trim()
  if (etag && !/^W\//i.test(etag)) return etag
  const modified = validators.lastModified?.trim()
  if (modified && !Number.isNaN(Date.parse(modified))) return modified
  return
}

/**
 * Headers to continue from `offset`. Without a validator Scout cannot tell
 * whether the file changed, so it asks for the whole file instead.
 */
export function rangeHeaders(offset: number, validators: Validators): Record<string, string> {
  const validator = validatorFor(validators)
  if (!(offset > 0) || !validator) return {}
  return { Range: `bytes=${offset}-`, 'If-Range': validator }
}

export interface ContentRange {
  start: number
  end: number
  total?: number
}

export function parseContentRange(header: string | undefined): ContentRange | undefined {
  const match = header?.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i)
  if (!match) return
  const start = Number(match[1])
  const end = Number(match[2])
  if (end < start) return
  return { start, end, total: match[3] === '*' ? undefined : Number(match[3]) }
}

export type ResumeDecision =
  | { action: 'append'; total?: number }
  /** Start over. `reuse` means this response already carries the whole file. */
  | { action: 'restart'; reuse: boolean; reason: string }
  /** The partial file already holds the whole file. */
  | { action: 'complete' }

export interface ResumeResponse {
  status: number
  contentRange?: string
  etag?: string
  lastModified?: string
}

/** What to do with the response to a ranged request sent from `offset`. */
export function resumeDecision(offset: number, stored: ResumeState, response: ResumeResponse): ResumeDecision {
  if (response.status === 206) {
    const range = parseContentRange(response.contentRange)
    if (!range || range.start !== offset) return { action: 'restart', reuse: false, reason: 'The server sent a different part of the file.' }
    if (stored.total && range.total && range.total !== stored.total) return { action: 'restart', reuse: false, reason: 'The file changed on the server.' }
    const storedTag = validatorFor({ etag: stored.etag })
    const tag = validatorFor({ etag: response.etag })
    if (storedTag && tag && storedTag !== tag) return { action: 'restart', reuse: false, reason: 'The file changed on the server.' }
    return { action: 'append', total: range.total ?? stored.total }
  }
  if (response.status === 416) {
    if (stored.total && offset === stored.total) return { action: 'complete' }
    return { action: 'restart', reuse: false, reason: 'The server could not continue this file.' }
  }
  if (response.status >= 200 && response.status < 300) {
    const changed = (stored.etag && response.etag && stored.etag !== response.etag) ||
      (stored.lastModified && response.lastModified && stored.lastModified !== response.lastModified)
    return { action: 'restart', reuse: true, reason: changed ? 'The file changed on the server.' : 'The server does not support resuming.' }
  }
  return { action: 'restart', reuse: false, reason: `HTTP ${response.status}` }
}

const DELAYS = [2000, 5000, 10_000, 20_000]

/** Automatic retries after a network error before the download is marked failed. */
export const MAX_RETRIES = DELAYS.length

/** Wait before retry number `attempt` (1-based). */
export function retryDelay(attempt: number): number {
  return DELAYS[Math.min(Math.max(attempt, 1), DELAYS.length) - 1]
}

/** HTTP statuses worth retrying: timeouts, rate limits and server errors. */
export function retryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599)
}
