import { net } from 'electron'
import { isPixeldrainMirror, PIXELDRAIN_MIRROR, pixeldrainTarget } from '@shared/hosts'
import { encryptedDns } from '../../services/dns'
import { parsePixeldrainInfo, parsePixeldrainList, pixeldrainMirrorUrl, pixeldrainNodeUrl } from './parse'
import { ResolveError, type HostResolver } from './types'
import { parsed } from './util'

// pixeldrain. The file's name, size and SHA-256 come from pixeldrain's own
// API. The bytes always come from the third-party mirror cdn.pixeldrain.eu.cc
// (same /u/<id> path) and are checked against that SHA-256 afterwards.
// The mirror's /u/<id> redirects to a download node. See pixeldrainNodeUrl
// for the path Scout uses there. On the user's network the mirror only works
// with DNS over HTTPS and Encrypted Client Hello. See services/dns.ts.

/** The mirror's first answer to `/u/<id>`: its redirect target, without following it. */
function mirrorRedirect(url: string, signal: AbortSignal): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const request = net.request({ url, redirect: 'manual' })
    const timer = setTimeout(() => {
      request.abort()
      reject(new ResolveError('The pixeldrain mirror did not answer in time.', true))
    }, 30_000)
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
    const stop = (): void => {
      done()
      request.abort()
      reject(new Error('Cancelled'))
    }
    signal.addEventListener('abort', stop, { once: true })
    request.on('redirect', (_status, _method, location) => {
      done()
      request.abort()
      resolve(location)
    })
    request.on('response', (response) => {
      done()
      request.abort()
      if (response.statusCode === 404) reject(new ResolveError('The pixeldrain mirror does not have this file.'))
      else if (response.statusCode >= 400) reject(new ResolveError(`The pixeldrain mirror answered HTTP ${response.statusCode}.`, response.statusCode >= 500 || response.statusCode === 429))
      else resolve(undefined)
    })
    request.on('error', (error) => {
      done()
      reject(new ResolveError(`Could not reach the pixeldrain mirror: ${error.message}`, true))
    })
    request.end()
  })
}

async function api(path: string, signal: AbortSignal): Promise<unknown> {
  let response: Response
  try {
    response = await net.fetch(`https://pixeldrain.com/api/${path}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) })
  } catch (error) {
    if (signal.aborted) throw new Error('Cancelled')
    throw new ResolveError(`Could not reach pixeldrain: ${(error as Error).message}`, true)
  }
  if (response.status >= 500 || response.status === 429) throw new ResolveError(`pixeldrain answered HTTP ${response.status}.`, true)
  try {
    return await response.json()
  } catch {
    throw new ResolveError(`pixeldrain answered HTTP ${response.status} without data.`)
  }
}

export const pixeldrain: HostResolver = {
  id: 'pixeldrain',
  matches: (url) => !!pixeldrainTarget(url),
  async resolve(url, ctx) {
    const target = pixeldrainTarget(url)!
    if (target.kind === 'list') {
      ctx.report('Reading the pixeldrain list')
      const json = await api(`list/${target.id}`, ctx.signal)
      const files = parsed(() => parsePixeldrainList(json))
      return { files: files.map((file) => ({ kind: 'link', url: `https://pixeldrain.com/u/${file.id}`, fileName: file.name, via: 'pixeldrain list' })) }
    }
    ctx.report('Checking the file on pixeldrain')
    const json = await api(`file/${target.id}/info`, ctx.signal)
    const info = parsed(() => parsePixeldrainInfo(json))
    if (!(await encryptedDns())) {
      throw new ResolveError('The pixeldrain mirror needs DNS over HTTPS, and no DNS-over-HTTPS server answered.')
    }
    ctx.report('Finding a pixeldrain mirror node')
    const entry = pixeldrainMirrorUrl(info.id, PIXELDRAIN_MIRROR)
    const location = await mirrorRedirect(entry, ctx.signal)
    return {
      files: [{
        kind: 'file',
        url: parsed(() => pixeldrainNodeUrl(info.id, entry, location, isPixeldrainMirror)),
        fileName: info.name,
        size: info.size,
        sha256: info.sha256,
        via: 'pixeldrain mirror'
      }]
    }
  }
}
