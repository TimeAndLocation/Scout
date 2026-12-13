import { vikingfileId } from '@shared/hosts'
import { hostText, withPage } from './browser'
import { parseVikingPage, vikingDownloadLink } from './parse'
import { ResolveError, type HostResolver } from './types'
import { parsed } from './util'

// vikingfile. The page runs a Cloudflare Turnstile check, POSTs its token to
// /f/<id> and puts the answer on #download-link: vikingfile.com/d/<id>/<name>,
// which redirects to a presigned S3 URL that supports Range. The check passes
// on its own in a hidden window. If it asks for a click, Scout shows the window.

const LINK = `(() => {
  const link = document.getElementById('download-link')
  return link ? { href: link.href, text: (link.textContent || '').trim() } : null
})()`

export const vikingfile: HostResolver = {
  id: 'vikingfile',
  matches: (url) => !!vikingfileId(url),
  async resolve(url, ctx) {
    const id = vikingfileId(url)!
    const pageUrl = `https://vikingfile.com/f/${encodeURIComponent(id)}`
    ctx.report('Checking vikingfile')
    const page = await hostText(pageUrl, ctx.signal)
    // A Cloudflare challenge (403) on the plain request is fine: the window passes it.
    const name = page.status === 403 ? undefined : parsed(() => parseVikingPage(page.text, page.status)).name
    ctx.report('Waiting for vikingfile')
    return withPage(ctx.signal, {}, async (win) => {
      await win.load(pageUrl)
      const found = async (): Promise<string | undefined> => {
        const state = await win.eval<{ href: string; text: string } | null>(LINK)
        if (state && /^error\b/i.test(state.text)) throw new ResolveError(`vikingfile says: ${state.text.replace(/^error\s*:\s*/i, '')}`)
        return vikingDownloadLink(state?.href)
      }
      let link = await win.waitFor(found, 45_000)
      if (!link) {
        win.reveal('Complete the check to continue. Scout closes this window when it is done.')
        ctx.report('Waiting for you to finish the vikingfile check')
        link = await win.waitFor(found, 5 * 60_000)
      }
      if (!link) throw new ResolveError('vikingfile did not give a download link.')
      const title = name ?? (await win.eval<string>('document.title').catch(() => undefined))
      return { files: [{ kind: 'file', url: link, fileName: title || undefined, via: 'vikingfile' }] }
    })
  }
}
