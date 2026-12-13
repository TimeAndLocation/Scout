import { domainRank, filecryptContainer, supportedHost } from '@shared/hosts'
import { sleep, withPage, type HostPage } from './browser'
import { chooseFilecryptLinks, parseFilecryptRows } from './parse'
import { ResolveError, type HostResolver, type LinkedFile } from './types'

// filecrypt. A container page behind Cloudflare (passes on its own in a
// hidden window) and then usually its own captcha (cutcaptcha), which needs a
// person: Scout shows the window with one line of instructions and waits.
// Scout never tries to solve a captcha. Once the container is open, each
// mirror row's /Link/<id>.html page redirects (in the page or a frame) to the
// real host URL, which Scout captures and resolves with the other resolvers.
// DLC and Click'n'Load are not used.

const FILECRYPT = /^https?:\/\/(?:[a-z0-9-]+\.)*filecrypt\.(?:cc|co|to)(?:\/|$)/i

const STATE = `(() => {
  const html = document.documentElement.outerHTML
  const text = (document.body && document.body.innerText) || ''
  if (/openLink\\(|\\/Link\\/[A-Za-z0-9_-]{4,}\\.html/.test(html) && document.querySelector('tr')) return { kind: 'rows', html }
  if (document.querySelector('input[name="password"]')) return { kind: 'password' }
  if (/cutcaptcha|g-recaptcha|h-captcha|not a robot|security check/i.test(html + text) && !/just a moment/i.test(document.title)) return { kind: 'captcha' }
  if (/not found|does not exist|deleted|offline/i.test(document.title)) return { kind: 'gone' }
  return { kind: 'loading' }
})()`

function passwordScript(password: string): string {
  return `(() => {
    const input = document.querySelector('input[name="password"]')
    if (!input) return false
    input.value = ${JSON.stringify(password)}
    const form = input.form
    if (!form) return false
    form.requestSubmit ? form.requestSubmit() : form.submit()
    return true
  })()`
}

type State = { kind: 'rows'; html: string } | { kind: 'password' | 'captcha' | 'gone' | 'loading' }

/** Opens a /Link/ page and returns the first supported host URL it leads to. */
async function follow(page: HostPage, href: string, signal: AbortSignal): Promise<string | undefined> {
  while (page.takeLeave());
  await page.load(href)
  const end = Date.now() + 20_000
  while (Date.now() < end) {
    for (let url = page.takeLeave(); url; url = page.takeLeave()) {
      if (supportedHost(url)) return url
    }
    await sleep(500, signal)
  }
  return undefined
}

export const filecrypt: HostResolver = {
  id: 'filecrypt',
  matches: (url) => !!filecryptContainer(url),
  async resolve(url, ctx) {
    ctx.report('Opening filecrypt')
    return withPage(ctx.signal, { stayOn: FILECRYPT, frames: true }, async (page) => {
      await page.load(url.href)
      const passwords = [...ctx.passwords]
      let password: string | undefined
      let tried: string | undefined
      const start = Date.now()
      let state: State = { kind: 'loading' }
      for (;;) {
        state = await page.eval<State>(STATE).catch((): State => ({ kind: 'loading' }))
        if (state.kind === 'rows') break
        if (state.kind === 'gone') throw new ResolveError('filecrypt says this container does not exist.')
        if (state.kind === 'password') {
          password = undefined
          const next = passwords.shift()
          if (!next) throw new ResolveError(tried ? 'None of the passwords Scout knows opens this filecrypt container.' : 'This filecrypt container needs a password.')
          ctx.report('Unlocking the filecrypt container')
          tried = next
          await page.eval(passwordScript(next))
          password = next
          await sleep(2500, ctx.signal)
          continue
        }
        const waited = Date.now() - start
        if (!page.revealed && (state.kind === 'captcha' || waited > 40_000)) {
          page.reveal('Close any ad, then solve the check in this window. Scout continues on its own.')
          ctx.report('Waiting for you to solve the filecrypt check')
        }
        // A solve just before the limit makes the page navigate (state "loading"), so only a check still
        // on screen times out at six minutes. Anything else gets one more minute to show the container.
        if (waited > (state.kind === 'captcha' ? 6 : 7) * 60_000) throw new ResolveError('The filecrypt check was not finished in time.')
        await sleep(1000, ctx.signal)
      }
      if (page.revealed && !page.win.isDestroyed()) page.win.hide()

      const files = chooseFilecryptLinks(parseFilecryptRows(state.html, page.currentUrl() || url.href), domainRank)
      if (!files.length) throw new ResolveError('This filecrypt container has no mirror on a host Scout supports.')
      ctx.report('Reading filecrypt links')
      const result: LinkedFile[] = []
      for (const file of files) {
        const links: string[] = []
        for (const href of file.links) {
          const target = await follow(page, href, ctx.signal)
          if (target && !links.includes(target)) links.push(target)
        }
        if (links.length) result.push({ kind: 'link', url: links[0], alternatives: links.slice(1), fileName: file.fileName, via: 'filecrypt' })
      }
      if (!result.length) throw new ResolveError('filecrypt did not lead to any supported host.')
      return { files: result, password }
    })
  }
}
