import { mirrorRank, multiupTarget } from '@shared/hosts'
import { hostText } from './browser'
import { orderMirrors, parseMultiupCsrf, parseMultiupMirrors, parseMultiupName, parseMultiupProject } from './parse'
import { ResolveError, type HostResolver, type Resolution } from './types'

// multiup.io, a mirror aggregator. Plain page requests in the hosts session
// (it keeps the PHP session cookie that the CSRF token belongs to).
//  - A file: GET /en/download/<hash>/<name> for the CSRF token, then POST
//    /en/mirror/<hash> to get the mirror list. Scout returns the supported
//    mirrors, best first. The downloader tries them in order.
//  - A project: GET /en/project/<hash>, POST the password form if there is
//    one (post password, then cs.rin.ru), then every file becomes one part.

const BASE = 'https://multiup.io'
const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' }

async function file(hash: string, ctx: Parameters<HostResolver['resolve']>[1]): Promise<Resolution> {
  ctx.report('Resolving multiup mirrors')
  const page = await hostText(`${BASE}/en/download/${hash}/file`, ctx.signal)
  if (page.status === 404) throw new ResolveError('multiup says this file does not exist.')
  const csrf = parseMultiupCsrf(page.text)
  const list = await hostText(`${BASE}/en/mirror/${hash}`, ctx.signal, {
    method: 'POST', headers: FORM, body: new URLSearchParams(csrf ? { _csrf_token: csrf } : {}).toString()
  })
  const mirrors = parseMultiupMirrors(list.text)
  if (!mirrors.length) throw new ResolveError('multiup did not list any mirrors for this file.')
  const usable = orderMirrors(mirrors, mirrorRank)
  if (!usable.length) {
    const hosts = [...new Set(mirrors.map((mirror) => mirror.host))].filter((host) => host !== 'UseNet').join(', ')
    throw new ResolveError(`None of this file's multiup mirrors is on a host Scout supports (${hosts}).`)
  }
  const name = parseMultiupName(list.text) ?? parseMultiupName(page.text)
  return {
    files: [{
      kind: 'link', url: usable[0].url, alternatives: usable.slice(1).map((mirror) => mirror.url), fileName: name, via: 'multiup'
    }]
  }
}

async function project(hash: string, ctx: Parameters<HostResolver['resolve']>[1]): Promise<Resolution> {
  ctx.report('Opening the multiup project')
  const url = `${BASE}/en/project/${hash}`
  const page = await hostText(url, ctx.signal)
  if (page.status === 404) throw new ResolveError('multiup says this project does not exist.')
  let result = parseMultiupProject(page.text, BASE)
  let password: string | undefined
  if (result.needsPassword) {
    for (const candidate of ctx.passwords) {
      ctx.report('Unlocking the multiup project')
      const answer = await hostText(url, ctx.signal, {
        method: 'POST', headers: FORM, body: new URLSearchParams({ password: candidate, _csrf_token: result.csrf ?? '' }).toString()
      })
      result = parseMultiupProject(answer.text, BASE)
      if (!result.needsPassword) {
        password = candidate
        break
      }
    }
    if (result.needsPassword) throw new ResolveError('None of the passwords Scout knows opens this multiup project.')
  }
  if (!result.files.length) throw new ResolveError('This multiup project lists no files.')
  return { password, files: result.files.map((item) => ({ kind: 'link', url: item.url, fileName: item.name, via: 'multiup project' })) }
}

export const multiup: HostResolver = {
  id: 'multiup',
  matches: (url) => !!multiupTarget(url),
  resolve(url, ctx) {
    const target = multiupTarget(url)!
    return target.kind === 'project' ? project(target.hash, ctx) : file(target.hash, ctx)
  }
}
