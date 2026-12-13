import { BrowserWindow, session, shell, type Session } from 'electron'
import { AppError } from '@shared/ipc'
import type { AuthStatus } from '@shared/types'
import { BROWSER_UA } from '../../services/http'

/**
 * Transport for cs.rin.ru. Owns the persistent browser session the user signs
 * into, and gets HTML out of the forum past its "Security check" page.
 *
 * Verified on 2026-12-13:
 *  - Every first request gets HTTP 401 with <title>CS RIN - Security check</title>.
 *    A small inline script sets `securitytoken` cookies and redirects through
 *    /securitycheck/<path>. A real browser window passes it in about a second.
 *  - Download links need a signed-in account (phpBB login at ucp.php?mode=login).
 *
 * Not verified yet (next agent): whether `session.fetch` alone keeps working
 * after the token is set, how long the token lasts, and the exact markup for
 * the logged-in user name.
 */

export const CSRIN_ORIGIN = 'https://cs.rin.ru'
export const CSRIN_FORUM = `${CSRIN_ORIGIN}/forum`
export const CSRIN_PARTITION = 'persist:csrin'

const SECURITY_TITLE = /CS RIN - Security check/i
const CHECK_TIMEOUT_MS = 25_000

let configured = false

export function csrinSession(): Session {
  const ses = session.fromPartition(CSRIN_PARTITION)
  if (!configured) {
    ses.setUserAgent(BROWSER_UA)
    configured = true
  }
  return ses
}

export function isSecurityCheck(html: string): boolean {
  return SECURITY_TITLE.test(html.slice(0, 2000))
}

/** phpBB shows a logout link (ucp.php?mode=logout) only to signed-in users. */
export function looksSignedIn(html: string): boolean {
  return /ucp\.php\?mode=logout/i.test(html)
}

/** Best effort: phpBB themes render "Logout [ name ]". Verify against real markup. */
export function extractUsername(html: string): string | undefined {
  const m = html.match(/mode=logout[^>]*>[^<]*\[\s*([^\]<]+?)\s*\]/i)
  return m?.[1]
}

function hiddenWindow(): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 900,
    webPreferences: {
      partition: CSRIN_PARTITION,
      sandbox: true,
      contextIsolation: true,
      javascript: true,
      images: false
    }
  })
  win.webContents.setAudioMuted(true)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  return win
}

/**
 * Loads `url` in a hidden window until the security check is gone, then
 * returns the rendered document. Use this when you need the DOM after JS ran,
 * or when plain `fetchHtml` keeps hitting the check.
 */
export async function renderHtml(url: string, signal?: AbortSignal): Promise<{ url: string; html: string }> {
  csrinSession()
  const win = hiddenWindow()
  try {
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new AppError('NETWORK', 'cs.rin.ru security check did not finish in time')),
        CHECK_TIMEOUT_MS
      )
      const finish = async (): Promise<void> => {
        if (win.isDestroyed()) return
        const title = win.webContents.getTitle()
        if (SECURITY_TITLE.test(title)) return // still on the check page, wait for redirect
        clearTimeout(timer)
        resolve()
      }
      win.webContents.on('did-finish-load', finish)
      win.webContents.on('did-fail-load', (_e, code, desc, _u, isMainFrame) => {
        if (!isMainFrame || code === -3) return // -3 = aborted by redirect
        clearTimeout(timer)
        reject(new AppError('NETWORK', `cs.rin.ru failed to load: ${desc}`))
      })
      signal?.addEventListener('abort', () => {
        clearTimeout(timer)
        reject(new AppError('CANCELLED', 'Cancelled'))
      })
    })
    void win.loadURL(url).catch(() => undefined) // errors surface through did-fail-load
    await done
    const html: string = await win.webContents.executeJavaScript('document.documentElement.outerHTML')
    return { url: win.webContents.getURL(), html }
  } finally {
    if (!win.isDestroyed()) win.destroy()
  }
}

export interface FetchedPage {
  /** Final URL after redirects. */
  url: string
  status: number
  html: string
}

/**
 * GET a forum page with the user's cookies. Tries a plain session fetch first
 * (fast), and falls back to a hidden window to pass the security check, then
 * retries once.
 */
export async function fetchHtml(url: string, signal?: AbortSignal): Promise<FetchedPage> {
  const ses = csrinSession()
  const attempt = async (): Promise<FetchedPage> => {
    try {
      const res = await ses.fetch(url, {
        signal: signal ?? AbortSignal.timeout(20_000),
        credentials: 'include',
        headers: { 'Accept-Language': 'en-US,en;q=0.9' }
      })
      return { url: res.url || url, status: res.status, html: await res.text() }
    } catch (err) {
      if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled')
      throw new AppError('NETWORK', `Could not reach cs.rin.ru: ${(err as Error).message}`)
    }
  }

  let page = await attempt()
  if (!isSecurityCheck(page.html)) {
    debug(`fetch ok ${page.status} ${url}`)
    return page
  }
  debug(`security check on ${url}, solving in hidden window`)
  const rendered = await renderHtml(url, signal)
  page = await attempt()
  if (!isSecurityCheck(page.html)) {
    debug(`fetch ok after solve ${page.status} ${url}`)
    return page
  }
  // The token did not stick for plain fetches; use the rendered DOM instead.
  debug(`fetch still blocked, using rendered DOM for ${url}`)
  return { url: rendered.url, status: 200, html: rendered.html }
}

/** Set SCOUT_DEBUG_CSRIN=1 to log which path each request took. */
function debug(msg: string): void {
  if (process.env['SCOUT_DEBUG_CSRIN']) console.log(`[csrin] ${msg}`)
}

// ---------------------------------------------------------------------------
// Sign-in state
// ---------------------------------------------------------------------------

let authStatus: AuthStatus = { state: 'unknown' }
let authCheck: Promise<AuthStatus> | null = null

export async function getAuthStatus(refresh = false): Promise<AuthStatus> {
  if (!refresh && authStatus.state !== 'unknown') return authStatus
  if (authCheck) return authCheck
  authCheck = (async () => {
    try {
      const page = await fetchHtml(`${CSRIN_FORUM}/index.php`)
      if (isSecurityCheck(page.html)) throw new Error('could not get past the security check')
      authStatus = looksSignedIn(page.html)
        ? { state: 'signed-in', username: extractUsername(page.html), checkedAt: Date.now() }
        : { state: 'signed-out', checkedAt: Date.now() }
    } catch (err) {
      authStatus = { state: 'error', message: (err as Error).message, checkedAt: Date.now() }
    }
    return authStatus
  })().finally(() => {
    authCheck = null
  })
  return authCheck
}

/**
 * Opens a real browser window on the cs.rin.ru login page, sharing the
 * persistent session. Closes itself once a logout link shows up (signed in).
 * Resolves with the fresh status after the window closes.
 */
export function openLoginWindow(parent?: BrowserWindow): Promise<AuthStatus> {
  csrinSession()
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 1000,
      height: 780,
      parent,
      title: 'Sign in to cs.rin.ru',
      autoHideMenuBar: true,
      backgroundColor: '#111111',
      webPreferences: { partition: CSRIN_PARTITION, sandbox: true, contextIsolation: true }
    })

    // Keep forum navigation inside the window, send everything else to the OS browser.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith(CSRIN_ORIGIN)) void win.loadURL(url)
      else if (/^https?:/.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })

    let closing = false
    win.webContents.on('did-finish-load', async () => {
      if (closing || win.isDestroyed()) return
      const url = win.webContents.getURL()
      if (/mode=login/.test(url)) return
      try {
        const signedIn: boolean = await win.webContents.executeJavaScript(
          `!!document.querySelector('a[href*="mode=logout"]')`
        )
        if (signedIn) {
          closing = true
          setTimeout(() => !win.isDestroyed() && win.close(), 700)
        }
      } catch {
        /* page navigated away mid-check */
      }
    })

    win.on('closed', () => {
      authStatus = { state: 'unknown' }
      void getAuthStatus(true).then(resolve)
    })

    void win.loadURL(`${CSRIN_FORUM}/ucp.php?mode=login`)
  })
}

export async function logout(): Promise<AuthStatus> {
  await csrinSession().clearStorageData()
  authStatus = { state: 'signed-out', checkedAt: Date.now() }
  return authStatus
}
