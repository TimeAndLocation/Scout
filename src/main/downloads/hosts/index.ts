import { HOST_NAMES, supportedHost, type HostId } from '@shared/hosts'
import { filecrypt } from './filecrypt'
import { gofile } from './gofile'
import { mocha } from './mocha'
import { multiup } from './multiup'
import { origrid } from './origrid'
import { pixeldrain } from './pixeldrain'
import { privatebin } from './privatebin'
import { ResolveError, type HostResolver, type LinkedFile, type ResolvedFile, type ResolveContext } from './types'
import { vikingfile } from './vikingfile'

// The resolver registry. One module per host, all with the same interface.
// resolveSource() turns one download part into one file, following nested
// links (a multiup mirror, a filecrypt row) and trying alternatives in order.

const RESOLVERS: Record<HostId, HostResolver> = { pixeldrain, gofile, multiup, filecrypt, privatebin, vikingfile, mocha, origrid }

export { ResolveError } from './types'
export type { ResolvedFile, LinkedFile } from './types'

export function resolverFor(link: string): HostResolver | undefined {
  const host = supportedHost(link)
  return host ? RESOLVERS[host] : undefined
}

export function needsResolving(link: string): boolean {
  return !!resolverFor(link)
}

export type SourceOutcome =
  | { kind: 'file'; file: ResolvedFile; password?: string }
  /** The link holds several files: the downloader turns them into parts. */
  | { kind: 'many'; files: Array<ResolvedFile | LinkedFile>; link: string; password?: string }

export interface SourceRequest {
  url: string
  alternatives?: string[]
  /** File name to pick when the link holds several files. */
  pick?: string
}

const MAX_DEPTH = 3
const NO_MIRROR = 'No mirror worked.'

function label(link: string): string {
  const host = supportedHost(link)
  return host ? HOST_NAMES[host] : new URL(link).hostname
}

async function resolveOne(link: string, request: SourceRequest, ctx: ResolveContext, depth: number): Promise<SourceOutcome> {
  const resolver = resolverFor(link)
  if (!resolver) throw new ResolveError(`Scout cannot download from ${new URL(link).hostname}.`)
  const resolution = await resolver.resolve(new URL(link), ctx)
  let files = resolution.files
  if (request.pick && files.length > 1) {
    files = files.filter((file) => file.fileName === request.pick)
    if (!files.length) throw new ResolveError(`${label(link)} no longer lists ${request.pick}.`)
  }
  if (!files.length) throw new ResolveError(`${label(link)} returned no files.`)
  if (files.length > 1) return { kind: 'many', files, link, password: resolution.password }
  const [file] = files
  if (file.kind === 'file') return { kind: 'file', file, password: resolution.password }
  if (depth >= MAX_DEPTH) throw new ResolveError('Too many links in a row.')
  const inner = await resolveSource({ url: file.url, alternatives: file.alternatives }, ctx, depth + 1)
  if (inner.kind === 'file') {
    inner.file.fileName ??= file.fileName
    inner.file.via = file.via === inner.file.via ? file.via : `${file.via}, ${inner.file.via}`
  }
  inner.password ??= resolution.password
  return inner
}

/**
 * Resolves a part to a file. Tries `url`, then each alternative. Throws a
 * ResolveError listing why each one failed, or a retryable one when the last
 * failure was a network problem.
 */
export async function resolveSource(request: SourceRequest, ctx: ResolveContext, depth = 0): Promise<SourceOutcome> {
  const candidates = [request.url, ...(request.alternatives ?? [])].filter((link, index, all) => all.indexOf(link) === index)
  const failures: string[] = []
  let retryable = false
  for (const link of candidates) {
    ctx.signal.throwIfAborted()
    try {
      return await resolveOne(link, request, ctx, depth)
    } catch (error) {
      if (ctx.signal.aborted) throw error
      if (!(error instanceof ResolveError)) throw error
      retryable = error.retryable
      const name = label(link)
      const message = error.message.startsWith(NO_MIRROR) ? `None of the ${name} mirrors Scout supports worked.${error.message.slice(NO_MIRROR.length)}` : error.message
      failures.push(message.toLowerCase().includes(name.toLowerCase()) ? message : `${name}: ${message}`)
    }
  }
  throw new ResolveError(candidates.length > 1 ? `${NO_MIRROR} ${failures.join(' ')}` : failures[0], retryable)
}
