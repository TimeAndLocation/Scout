import { app, BrowserWindow, session, shell, type Session } from 'electron'
import { AppError } from '@shared/ipc'
import type { AuthStatus } from '@shared/types'
import { BROWSER_UA } from '../../services/http'
import { CSRIN_FORUM, CSRIN_ORIGIN, parseSession } from './parser'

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
 * The menu logout link includes an image before the account name.
 */

export const CSRIN_PARTITION = 'persist:csrin'

const SECURITY_TITLE = /CS RIN - Security check/i
const CHECK_TIMEOUT_MS = 25_000

let configured = false

/**
 * A normal browser user agent with Scout's name and version on the end, so
 * forum staff can tell Scout's requests apart and throttle or contact us.
 * Used for every cs.rin.ru request, including the login and security-check windows.
 */
export function csrinUserAgent(): string {
  return `${BROWSER_UA} Scout/${app.getVersion()}`
}

export function csrinSession(): Session {
  const ses = session.fromPartition(CSRIN_PARTITION)
  if (!configured) {
    ses.setUserAgent(csrinUserAgent())
    configured = true
  }
  return ses
}

export function isSecurityCheck(html: string): boolean {
  return SECURITY_TITLE.test(html.slice(0, 2000))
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
  if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled')
  csrinSession()
  const win = hiddenWindow()
  const lifetime = new AbortController()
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
      }, { once: true, signal: lifetime.signal })
    })
    void win.loadURL(url).catch(() => undefined) // errors surface through did-fail-load
    await done
    const html: string = await win.webContents.executeJavaScript('document.documentElement.outerHTML')
    return { url: win.webContents.getURL(), html }
  } finally {
    lifetime.abort()
    if (!win.isDestroyed()) win.destroy()
  }
}

export interface FetchedPage {
  /** Final URL after redirects. */
  url: string
  status: number
  html: string
  /** Wall-clock ms of the HTTP fetch itself (excludes hidden-window security solve). */
  fetchMs?: number
}

interface SecuritySolve {
  promise: Promise<{ url: string; html: string }>
  controller: AbortController
  waiters: number
}

let activeSolve: SecuritySolve | null = null

function waitAbortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(new AppError('CANCELLED', 'Cancelled'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new AppError('CANCELLED', 'Cancelled'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

/**
 * GET a forum page with the user's cookies. Tries a plain session fetch first
 * (fast), and falls back to a hidden window to pass the security check.
 * Concurrent callers share a single hidden-window solve and avoid refetching
 * the URL that the hidden window already rendered.
 */
export async function fetchHtml(url: string, signal?: AbortSignal): Promise<FetchedPage> {
  const ses = csrinSession()
  const attempt = async (): Promise<FetchedPage> => {
    const started = performance.now()
    try {
      const res = await ses.fetch(url, {
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000),
        credentials: 'include',
        headers: { 'Accept-Language': 'en-US,en;q=0.9' }
      })
      const html = await res.text()
      return { url: res.url || url, status: res.status, html, fetchMs: performance.now() - started }
    } catch (err) {
      if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled')
      throw new AppError('NETWORK', `Could not reach cs.rin.ru: ${(err as Error).message}`)
    }
  }

  let page = await attempt()
  if (!isSecurityCheck(page.html)) {
    debug(`fetch ok ${page.status} ${Math.round(page.fetchMs ?? 0)}ms ${url}`)
    return page
  }

  // Another concurrent request is already solving the security check: wait for it, then retry plain fetch.
  if (activeSolve) {
    const solve = activeSolve
    solve.waiters++
    try {
      await waitAbortable(solve.promise, signal)
    } catch (err) {
      if (signal?.aborted) {
        if (--solve.waiters === 0) solve.controller.abort()
        throw new AppError('CANCELLED', 'Cancelled')
      }
      // If the leading solve failed with a non-abort error, let this caller retry below.
    } finally {
      if (!signal?.aborted) solve.waiters = Math.max(0, solve.waiters - 1)
    }
    page = await attempt()
    if (!isSecurityCheck(page.html)) {
      debug(`fetch ok after shared solve ${page.status} ${Math.round(page.fetchMs ?? 0)}ms ${url}`)
      return page
    }
  }

  debug(`security check on ${url}, solving in hidden window`)
  const controller = new AbortController()
  const solve: SecuritySolve = {
    controller,
    waiters: 1,
    promise: renderHtml(url, controller.signal)
  }
  activeSolve = solve
  void solve.promise.finally(() => {
    if (activeSolve === solve) activeSolve = null
  })

  try {
    const rendered = await waitAbortable(solve.promise, signal)
    debug(`rendered after security solve ${url}`)
    // Return the already-loaded DOM directly instead of burning a second HTTP request on the same URL.
    return { url: rendered.url, status: 200, html: rendered.html }
  } catch (err) {
    if (signal?.aborted) {
      if (--solve.waiters === 0) solve.controller.abort()
      throw new AppError('CANCELLED', 'Cancelled')
    }
    throw err
  }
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
let sessionVersion = 0
const sessionListeners = new Set<() => void>()

function bumpSession(): void {
  sessionVersion++
  for (const listener of sessionListeners) listener()
}

export function onSessionChange(listener: () => void): () => void {
  sessionListeners.add(listener)
  return () => sessionListeners.delete(listener)
}

export function currentSession(): number {
  return sessionVersion
}

export function signedOut(explicit = false): AuthStatus {
  if (explicit || authStatus.state === 'signed-in') bumpSession()
  authStatus = { state: 'signed-out', checkedAt: Date.now() }
  return authStatus
}

export async function getAuthStatus(refresh = false): Promise<AuthStatus> {
  if (!refresh && authStatus.state !== 'unknown') return authStatus
  if (authCheck) return authCheck
  authCheck = (async () => {
    try {
      const page = await fetchHtml(`${CSRIN_FORUM}/index.php`)
      if (isSecurityCheck(page.html)) throw new Error('could not get past the security check')
      const { signedIn, username } = parseSession(page.html)
      if (!signedIn) return signedOut()
      authStatus = { state: 'signed-in', username, checkedAt: Date.now() }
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
      if (URL.parse(url)?.origin === CSRIN_ORIGIN) void win.loadURL(url)
      else if (/^https?:/.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })

    let closing = false
    win.webContents.on('did-finish-load', async () => {
      if (closing || win.isDestroyed()) return
      const url = win.webContents.getURL()
      if (URL.parse(url)?.origin !== CSRIN_ORIGIN) return
      try {
        const signedIn: boolean = await win.webContents.executeJavaScript(
          `!!document.querySelector('#menubar a[href*="mode=logout"], #username_logged_in a[href*="mode=logout"]')`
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
      bumpSession()
      authStatus = { state: 'unknown' }
      void getAuthStatus(true).then(resolve)
    })

    void win.loadURL(`${CSRIN_FORUM}/ucp.php?mode=login`)
  })
}

export async function logout(): Promise<AuthStatus> {
  await csrinSession().clearStorageData()
  return signedOut(true)
}
