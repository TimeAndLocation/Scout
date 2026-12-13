import { createHash } from 'node:crypto'
import { gofileCode } from '@shared/hosts'
import { withPage } from './browser'
import { parseGofileResponse } from './parse'
import { ResolveError, type HostResolver } from './types'
import { parsed } from './util'

// gofile. The contents API needs a guest account token and an
// X-Website-Token that gofile's own obfuscated script (wt.obf.js) computes
// from a server-rotated secret. gofile bans IPs that send tokens from old
// secrets, so Scout never computes it itself: it opens the folder page in a
// hidden window, lets the page create the guest account, then calls the API
// from inside the page with the page's own generateWT(). Files then download
// with the guest token cookie from the hosts session.

const READY = `typeof globalThis.generateWT === 'function' && /(?:^|;\\s*)accountToken=/.test(document.cookie)`

function contentsScript(code: string, passwordHash?: string): string {
  return `(async () => {
    const token = document.cookie.match(/(?:^|;\\s*)accountToken=([^;]+)/)?.[1]
    const wt = await globalThis.generateWT(token)
    const query = new URLSearchParams({ page: '1', pageSize: '1000', sortField: 'name', sortDirection: '1' })
    const password = ${JSON.stringify(passwordHash ?? '')}
    if (password) query.set('password', password)
    const response = await fetch('https://api.gofile.io/contents/' + encodeURIComponent(${JSON.stringify(code)}) + '?' + query, {
      headers: { Authorization: 'Bearer ' + token, 'X-Website-Token': wt, 'X-BL': navigator.language || '' }
    })
    return await response.json()
  })()`
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

export const gofile: HostResolver = {
  id: 'gofile',
  matches: (url) => !!gofileCode(url),
  async resolve(url, ctx) {
    const code = gofileCode(url)!
    ctx.report('Opening gofile')
    return withPage(ctx.signal, {}, async (page) => {
      await page.load(`https://gofile.io/d/${encodeURIComponent(code)}`)
      ctx.report('Waiting for gofile')
      if (!(await page.waitFor(() => page.eval<boolean>(READY), 45_000))) throw new ResolveError('gofile did not finish loading.', true)
      let wrong = false
      for (const password of [undefined, ...ctx.passwords]) {
        if (password) ctx.report('Unlocking the gofile folder')
        const json = await page.eval<unknown>(contentsScript(code, password && sha256(password)))
        const result = parsed(() => parseGofileResponse(json))
        if (result.kind === 'password') {
          wrong ||= result.wrong
          continue
        }
        const files = result.files.map((file) => ({
          kind: 'file' as const, url: file.link, fileName: file.name, size: file.size, md5: file.md5, hostsSession: true, via: 'gofile'
        }))
        return { files, password }
      }
      throw new ResolveError(wrong ? 'None of the passwords Scout knows opens this gofile folder.' : 'This gofile folder needs a password.')
    })
  }
}
