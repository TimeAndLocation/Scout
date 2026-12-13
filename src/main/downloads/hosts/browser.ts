import { BrowserWindow, session, type Session } from 'electron'
import { ResolveError } from './types'

// The hosts browser session and a hidden window for pages that need a real
// browser (Cloudflare Turnstile, gofile's signed API calls, filecrypt).
// The user agent stays Electron's own. Changing it (even only removing the
// Electron token) made vikingfile's Turnstile check fail in testing, because
// the check compares it with what the browser reports elsewhere.

export const HOSTS_PARTITION = 'persist:hosts'

let locked = false

/**
 * The session for file-host pages and their downloads. Pages there are
 * untrusted, so every permission request (notifications, camera, opening
 * external apps through custom protocols and the rest) is refused.
 */
export function hostsSession(): Session {
  const hosts = session.fromPartition(HOSTS_PARTITION)
  if (!locked) {
    locked = true
    hosts.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    hosts.setPermissionCheckHandler(() => false)
  }
  return hosts
}

function cancelled(): Error {
  return new Error('Cancelled')
}

/** `fetch` in the hosts session with a timeout and the caller's signal. Network failures are retryable. */
export async function hostFetch(url: string, signal: AbortSignal, init: RequestInit = {}): Promise<Response> {
  try {
    return await hostsSession().fetch(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), credentials: 'include' })
  } catch (error) {
    if (signal.aborted) throw cancelled()
    throw new ResolveError(`Could not reach ${new URL(url).hostname}: ${(error as Error).message}`, true)
  }
}

export async function hostJson(url: string, signal: AbortSignal, init: RequestInit = {}): Promise<{ status: number; json: unknown }> {
  const response = await hostFetch(url, signal, init)
  if (response.status >= 500 || response.status === 429) throw new ResolveError(`${new URL(url).hostname} answered HTTP ${response.status}.`, true)
  try {
    return { status: response.status, json: await response.json() }
  } catch {
    throw new ResolveError(`${new URL(url).hostname} answered HTTP ${response.status} without data.`)
  }
}

export async function hostText(url: string, signal: AbortSignal, init: RequestInit = {}): Promise<{ status: number; url: string; text: string }> {
  const response = await hostFetch(url, signal, init)
  if (response.status >= 500 || response.status === 429) throw new ResolveError(`${new URL(url).hostname} answered HTTP ${response.status}.`, true)
  return { status: response.status, url: response.url || url, text: await response.text() }
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(cancelled())
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(cancelled())
    }, { once: true })
  })
}

/** Waits `seconds`, reporting a countdown, e.g. "Waiting for origrid, 12 s". */
export async function countdown(seconds: number, label: string, report: (stage: string) => void, signal: AbortSignal): Promise<void> {
  for (let left = Math.ceil(seconds); left > 0; left--) {
    report(`${label}, ${left} s`)
    await sleep(1000, signal)
  }
}

export interface CapturedDownload {
  url: string
  fileName: string
  size?: number
}

export interface PageOptions {
  /** Navigations to URLs this does not match are stopped and kept as results. */
  stayOn?: RegExp
  /** Also capture frame navigations (filecrypt shows the host page in a frame). Off by default, because chat widgets and ads load in frames too. */
  frames?: boolean
}

/**
 * A page in a hidden window. Popups are refused, downloads the page starts are
 * captured and cancelled (Scout downloads them itself), and navigation to a
 * URL that `stayOn` does not match is stopped and kept as a result.
 */
export class HostPage {
  readonly win: BrowserWindow
  private downloads: CapturedDownload[] = []
  private leaves: string[] = []
  private shown = false
  private title = ''
  private closedByUser = false

  private readonly stayOn?: RegExp

  constructor(private readonly signal: AbortSignal, options: PageOptions = {}) {
    this.stayOn = options.stayOn
    this.win = new BrowserWindow({
      show: false,
      width: 1100,
      height: 820,
      title: 'Scout',
      autoHideMenuBar: true,
      webPreferences: { session: hostsSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
    })
    const contents = this.win.webContents
    contents.setAudioMuted(true)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    const leave = (event: Electron.Event, url: string): void => {
      // Nothing but web pages: no custom protocols, files or app links.
      if (!/^https?:/i.test(url)) return event.preventDefault()
      if (!this.stayOn || this.stayOn.test(url)) return
      event.preventDefault()
      this.leaves.push(url)
    }
    contents.on('will-navigate', leave)
    contents.on('will-redirect', leave)
    contents.on('will-frame-navigate', (details) => {
      if (details.isMainFrame) return
      if (!/^(?:https?:|about:blank|about:srcdoc|data:|blob:)/i.test(details.url)) return details.preventDefault()
      if (!options.frames || !this.stayOn || this.stayOn.test(details.url) || !/^https?:/i.test(details.url)) return
      details.preventDefault()
      this.leaves.push(details.url)
    })
    this.win.on('page-title-updated', (event) => {
      if (this.shown) event.preventDefault()
    })
    this.win.on('close', () => {
      if (this.shown && !this.signal.aborted) this.closedByUser = true
    })
    this.onDownload = this.onDownload.bind(this)
    hostsSession().on('will-download', this.onDownload)
    signal.addEventListener('abort', () => this.close(), { once: true })
  }

  private onDownload(_event: Electron.Event, item: Electron.DownloadItem, contents: Electron.WebContents): void {
    if (this.win.isDestroyed() || contents.id !== this.win.webContents.id) return
    this.downloads.push({ url: item.getURL(), fileName: item.getFilename(), size: item.getTotalBytes() || undefined })
    item.cancel()
  }

  private check(): void {
    if (this.signal.aborted) throw cancelled()
    if (this.closedByUser || this.win.isDestroyed()) throw new ResolveError('The check window was closed before it finished.')
  }

  async load(url: string): Promise<void> {
    this.check()
    await this.win.loadURL(url).catch(() => undefined) // a cancelled load (redirect, download) is fine
  }

  eval<T>(script: string): Promise<T> {
    this.check()
    return this.win.webContents.executeJavaScript(script, true) as Promise<T>
  }

  currentUrl(): string {
    return this.win.isDestroyed() ? '' : this.win.webContents.getURL()
  }

  /** Polls `check` every `interval` ms until it returns something truthy. */
  async waitFor<T>(check: () => Promise<T | undefined | null | false> | T | undefined | null | false, timeoutMs: number, interval = 700): Promise<T | undefined> {
    const end = Date.now() + timeoutMs
    while (Date.now() < end) {
      this.check()
      try {
        const value = await check()
        if (value) return value
      } catch (error) {
        if (this.signal.aborted || error instanceof ResolveError) throw error
        /* page mid-navigation */
      }
      await sleep(interval, this.signal)
    }
    return undefined
  }

  takeDownload(): CapturedDownload | undefined {
    return this.downloads.shift()
  }

  takeLeave(): string | undefined {
    return this.leaves.shift()
  }

  /** Shows the window so the user can finish a check. `instructions` is one line in the title bar. */
  reveal(instructions: string): void {
    this.check()
    if (this.shown) return
    this.shown = true
    this.title = `Scout: ${instructions}`
    this.win.setTitle(this.title)
    this.win.show()
    this.win.focus()
  }

  get revealed(): boolean {
    return this.shown
  }

  close(): void {
    hostsSession().removeListener('will-download', this.onDownload)
    if (!this.win.isDestroyed()) this.win.destroy()
  }
}

/** Runs `task` with a fresh hidden page and always closes it. */
export async function withPage<T>(signal: AbortSignal, options: PageOptions, task: (page: HostPage) => Promise<T>): Promise<T> {
  const page = new HostPage(signal, options)
  try {
    return await task(page)
  } finally {
    page.close()
  }
}
