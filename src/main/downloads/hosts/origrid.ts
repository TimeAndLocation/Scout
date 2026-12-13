import { origridId } from '@shared/hosts'
import { countdown, hostText } from './browser'
import { parseOrigridPage } from './parse'
import { ResolveError, type HostResolver } from './types'
import { parsed } from './util'

// origrid. A plain page: the download button links to /dl/<signed token>,
// which redirects to a presigned Cloudflare R2 URL that supports Range.
// The token is short-lived, so an interrupted download resolves again.
// The page states a wait (`waitSeconds`), which Scout waits out first.

export const origrid: HostResolver = {
  id: 'origrid',
  matches: (url) => !!origridId(url),
  async resolve(url, ctx) {
    const id = origridId(url)!
    ctx.report('Checking origrid')
    const page = await hostText(`https://origrid.io/d/${encodeURIComponent(id)}`, ctx.signal)
    if (page.status === 404 || page.status === 410) throw new ResolveError('origrid says the file does not exist.')
    if (page.status !== 200) throw new ResolveError(`origrid answered HTTP ${page.status}.`)
    const info = parsed(() => parseOrigridPage(page.text, 'https://origrid.io/'))
    if (info.waitSeconds > 0) await countdown(info.waitSeconds, 'Waiting for origrid', ctx.report, ctx.signal)
    return { files: [{ kind: 'file', url: info.url, fileName: info.name, size: info.size, hostsSession: true, via: 'origrid' }] }
  }
}
