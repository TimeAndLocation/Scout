import { findPasswords } from '@shared/downloads'
import { privatebinTarget, supportedHost } from '@shared/hosts'
import { sleep, withPage } from './browser'
import { choosePrivatebinLinks, extractPrivatebinUrls } from './parse'
import { ResolveError, type HostResolver, type LinkedFile } from './types'

// PrivateBin (e.g. privatebin.rinuploads.org). The paste decrypts client-side
// in the browser using the key in the URL fragment (`#...`). Some instances
// sit behind Cloudflare; if a human check appears, Scout shows the window and
// waits for the user instead of trying to bypass it.

const STATE = `(() => {
  const visible = (el) => {
    if (!el) return false
    const style = getComputedStyle(el)
    return style.display !== 'none' && style.visibility !== 'hidden' && el.offsetParent !== null
  }
  const errEl = document.getElementById('errormessage')
  const errText = visible(errEl) ? (errEl.textContent || '').trim() : ''
  const pw = document.querySelector('#passworddecrypt, #passwordmodal input[type="password"], form#passwordform input[type="password"]')
  if (visible(pw)) return { kind: 'password', wrong: /wrong|incorrect|could not decrypt/i.test(errText) }
  if (errText && /does not exist|expired|deleted|not found|could not decrypt/i.test(errText)) {
    return { kind: 'error', message: errText }
  }
  const pretty = document.getElementById('prettyprint')
  const plain = document.getElementById('plaintext')
  const container = (visible(pretty) && (pretty.innerText || '').trim()) ? pretty
    : (visible(plain) && (plain.innerText || '').trim()) ? plain
    : null
  if (container) {
    const text = (container.innerText || container.textContent || '').trim()
    const hrefs = [...container.querySelectorAll('a[href]')].map((a) => a.href).filter(Boolean)
    if (text || hrefs.length) return { kind: 'ready', text, hrefs }
  }
  const title = document.title || ''
  const bodyText = (document.body && document.body.innerText) || ''
  if (/just a moment|attention required|verify you are human/i.test(title + ' ' + bodyText) ||
      document.querySelector('iframe[src*="challenges.cloudflare.com"], #turnstile-wrapper, .cf-turnstile')) {
    return { kind: 'challenge' }
  }
  return { kind: 'loading' }
})()`

function passwordScript(password: string): string {
  return `(() => {
    const input = document.querySelector('#passworddecrypt, #passwordmodal input[type="password"], form#passwordform input[type="password"]')
    if (!input) return false
    input.value = ${JSON.stringify(password)}
    input.dispatchEvent(new Event('input', { bubbles: true }))
    const form = input.form || document.getElementById('passwordform')
    if (!form) return false
    form.requestSubmit ? form.requestSubmit() : form.submit()
    return true
  })()`
}

type State =
  | { kind: 'ready'; text: string; hrefs: string[] }
  | { kind: 'password'; wrong: boolean }
  | { kind: 'error'; message: string }
  | { kind: 'challenge' | 'loading' }

export const privatebin: HostResolver = {
  id: 'privatebin',
  matches: (url) => !!privatebinTarget(url),
  async resolve(url, ctx) {
    ctx.report('Opening privatebin')
    const escapedHost = url.hostname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const stayOn = new RegExp(`^https?:\\/\\/${escapedHost}(?:\\/|$)`, 'i')
    return withPage(ctx.signal, { stayOn }, async (page) => {
      await page.load(url.href)
      const passwords = [...ctx.passwords]
      let unlockPassword: string | undefined
      let tried: string | undefined
      const start = Date.now()
      let challengeSince: number | undefined
      let state: State = { kind: 'loading' }

      for (;;) {
        state = await page.eval<State>(STATE).catch((): State => ({ kind: 'loading' }))
        if (state.kind === 'ready') break
        if (state.kind === 'error') {
          throw new ResolveError(`privatebin says: ${state.message}`)
        }
        if (state.kind === 'password') {
          if (page.revealed && !page.win.isDestroyed()) page.win.hide()
          unlockPassword = undefined
          const next = passwords.shift()
          if (!next) {
            throw new ResolveError(tried ? 'None of the passwords Scout knows opens this privatebin paste.' : 'This privatebin paste needs a password.')
          }
          ctx.report('Unlocking the privatebin paste')
          tried = next
          await page.eval(passwordScript(next))
          unlockPassword = next
          await sleep(1500, ctx.signal)
          continue
        }
        const now = Date.now()
        const waited = now - start
        if (state.kind === 'challenge') challengeSince ??= now
        else challengeSince = undefined

        if (!page.revealed && ((challengeSince !== undefined && now - challengeSince >= 5_000) || waited > 25_000)) {
          page.reveal('Complete the check in this window. Scout continues on its own.')
          ctx.report('Waiting for you to finish the privatebin check')
        }
        if (waited > (page.revealed ? 6 : 2) * 60_000) {
          throw new ResolveError('The privatebin check was not finished in time.')
        }
        await sleep(700, ctx.signal)
      }

      if (page.revealed && !page.win.isDestroyed()) page.win.hide()

      const urls = extractPrivatebinUrls(state.text, state.hrefs)
      const choices = choosePrivatebinLinks(urls, (link) => supportedHost(link))
      if (!choices.length) {
        throw new ResolveError('This privatebin paste has no mirror on a host Scout supports.')
      }
      const pastePassword = findPasswords(state.text)[0] ?? unlockPassword
      const files: LinkedFile[] = choices.map((choice) => ({
        kind: 'link',
        url: choice.url,
        alternatives: choice.alternatives,
        via: 'privatebin'
      }))
      return { files, password: pastePassword }
    })
  }
}
