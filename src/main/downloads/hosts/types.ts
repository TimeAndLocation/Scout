import type { HostId } from '@shared/hosts'

/** A file ready to transfer. */
export interface ResolvedFile {
  kind: 'file'
  url: string
  /** Download with the hosts browser session (cookies and user agent of the page Scout loaded). */
  hostsSession?: boolean
  fileName?: string
  /** Exact size in bytes, only when the host's API states it. Checked after download. */
  size?: number
  /** Published checksums. Scout checks the finished file against them. */
  sha256?: string
  md5?: string
  /** Short description of where it comes from, e.g. "pixeldrain mirror". */
  via: string
}

/** Another host link to resolve when its turn comes, e.g. one mirror from a filecrypt container or a privatebin paste. */
export interface LinkedFile {
  kind: 'link'
  url: string
  /** Other links for the same file, tried in order if `url` fails. */
  alternatives?: string[]
  fileName?: string
  via: string
}

export interface Resolution {
  /** One file, or several when the link is a folder, list, project or container. */
  files: Array<ResolvedFile | LinkedFile>
  /** Password that opened a protected link, if any. */
  password?: string
}

export interface ResolveContext {
  signal: AbortSignal
  /** Shows a short stage on the Downloads page, e.g. "Waiting for vikingfile". */
  report(stage: string): void
  /** Post password first, then cs.rin.ru and csrin.org. */
  passwords: string[]
}

export interface HostResolver {
  id: HostId
  matches(url: URL): boolean
  resolve(url: URL, ctx: ResolveContext): Promise<Resolution>
}

/**
 * Thrown when a host link cannot be turned into a file. The downloader opens
 * the link in the browser instead, unless `retryable` says it was a network
 * problem worth retrying.
 */
export class ResolveError extends Error {
  retryable: boolean

  constructor(message: string, retryable = false) {
    super(message)
    this.retryable = retryable
  }
}
