import { mochaToken } from '@shared/hosts'
import { hostJson, sleep, withPage } from './browser'
import { mochaFileUrl, parseMochaShare } from './parse'
import { ResolveError, type HostResolver } from './types'
import { parsed } from './util'

// mocha. Name and exact size come from api.mocha.my/api/shares/<token>. The
// download needs a ticket from a Cloudflare Turnstile check, so Scout opens
// the share page in a hidden window and clicks "Download file". The page says
// the first two clicks open ads; Scout refuses every popup. The next click
// runs the check, and the page then navigates to a signed storage URL
// (valid for a day, supports Range), which Scout captures instead of loading.

const PAGE = /^https:\/\/(?:[a-z0-9-]+\.)*mocha\.my(?:\/|$)/i

// Turnstile draws its iframe in a shadow root, so the check is found by its container or its text.
const CLICK = `(() => {
  const text = (document.body && document.body.innerText) || ''
  if (document.querySelector('iframe[src*="challenges.cloudflare.com"], .cf-turnstile, [id^="cf-chl-widget"]') ||
    /not a bot|verify you are human|protected by cloudflare turnstile/i.test(text)) return 'check'
  const button = [...document.querySelectorAll('button')].find((item) => /^download file$/i.test((item.innerText || '').trim()))
  if (!button) return 'none'
  if (button.disabled) return 'busy'
  button.click()
  return 'clicked'
})()`

function unlockScript(password: string): string {
  return `(() => {
    const input = document.querySelector('input[type="password"]')
    if (!input) return false
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(password)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    const form = input.closest('form')
    if (form) form.requestSubmit()
    return true
  })()`
}

export const mocha: HostResolver = {
  id: 'mocha',
  matches: (url) => !!mochaToken(url),
  async resolve(url, ctx) {
    const token = mochaToken(url)!
    ctx.report('Checking mocha')
    const { json } = await hostJson(`https://api.mocha.my/api/shares/${encodeURIComponent(token)}`, ctx.signal)
    const share = parsed(() => parseMochaShare(json))
    ctx.report('Waiting for mocha')
    return withPage(ctx.signal, { stayOn: PAGE }, async (page) => {
      await page.load(`https://mocha.my/share/${encodeURIComponent(token)}`)
      if (!(await page.waitFor(() => page.eval<boolean>(`!!document.querySelector('button, input[type="password"]')`), 30_000))) {
        throw new ResolveError('The mocha page did not load.', true)
      }
      let password: string | undefined
      if (share.passwordProtected) {
        for (const candidate of ctx.passwords) {
          ctx.report('Unlocking the mocha share')
          if (!(await page.eval<boolean>(unlockScript(candidate)))) break
          await sleep(2500, ctx.signal)
          if (!(await page.eval<boolean>(`!!document.querySelector('input[type="password"]')`))) {
            password = candidate
            break
          }
        }
        if (!password) throw new ResolveError('None of the passwords Scout knows opens this mocha share.')
      }
      const end = Date.now() + 6 * 60_000
      let clicks = 0
      let lastClick = 0
      let checkSince: number | undefined
      while (Date.now() < end) {
        const captured = page.takeDownload()?.url ?? page.takeLeave()
        // An ad can navigate the page too, so only the signed file URL counts.
        if (captured && mochaFileUrl(captured, share.name)) {
          return { password, files: [{ kind: 'file' as const, url: captured, fileName: share.name, size: share.size, via: 'mocha' }] }
        }
        if (Date.now() - lastClick > 3500) {
          const state = await page.eval<string>(CLICK).catch(() => 'none')
          if (state === 'clicked' && clicks < 8) {
            clicks++
            lastClick = Date.now()
          }
          if (state === 'check') checkSince ??= Date.now()
          // The check usually passes on its own within seconds. If it asks for a click, the user does it.
          const stuck = (checkSince && Date.now() - checkSince > 30_000) || (clicks >= 8 && Date.now() - lastClick > 30_000)
          if (stuck && !page.revealed) {
            page.reveal('Complete the check to continue. Scout closes this window when it is done.')
            ctx.report('Waiting for you to finish the mocha check')
          }
        }
        await sleep(700, ctx.signal)
      }
      throw new ResolveError('mocha did not start the download.')
    })
  }
}
