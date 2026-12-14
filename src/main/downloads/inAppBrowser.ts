import { BrowserWindow, nativeTheme, shell, WebContentsView, type DownloadItem, type WebContents } from 'electron'
import { existsSync } from 'node:fs'
import { IPC } from '@shared/ipc'
import { chromeColors } from '@shared/theme'
import type { PartLink } from '@shared/downloads'
import type { BrowserBounds, InAppBrowserContext, InAppBrowserState } from '@shared/types'
import { decidePopupAction, sanitizeBounds, shouldBlockRequest, uniqueDownloadName } from './browserPolicy'
import { hostsSession } from './hosts/browser'
import { inside, webUrl } from './safety'
import { getSettings } from '../services/settings'

// Contained in-app browser built on Electron's WebContentsView.
// Lets the user interact with unsupported file hosts (1fichier, MEGA, Google Drive,
// DataNodes, etc.) or fallback pages directly inside Scout, intercepting any
// download via `will-download` so Scout tracks, extracts, patches and adds it
// to the library like any other download.

export interface BrowserCaptureContext extends InAppBrowserContext {
  sourceUrl: string
  /** Absolute folder where captured files are written (must already exist). */
  dir: string
  /** Download root folder (parent of `partsFolder` if any). */
  root: string
  partsFolder?: string
  /** Every part's link when the page is one part of a multi-part upload. */
  parts?: PartLink[]
  /** The part whose page is open, so a file without a part number goes there. */
  activePart?: number
  /** Entries this tab started for split archives found by file name, by volume stem. */
  volumeEntries?: Record<string, string>
}

export interface CapturedBrowserDownload {
  item: DownloadItem
  tempPath: string
  finalName: string
  dir: string
  entryId: string
  partIndex: number
}

/** Where a captured file goes, or why Scout skips it. */
export type CapturePlacement =
  | { dir: string; entryId: string; partIndex: number; context: BrowserCaptureContext }
  | { skip: string }

interface CaptureHandler {
  /** Runs synchronously inside `will-download`: picks the entry, part and folder. May bind the tab to an entry. */
  place(fileName: string, context: BrowserCaptureContext): CapturePlacement
  /** Tracks the file through download, extraction and the library. */
  attach(capture: CapturedBrowserDownload): void
  /** Frees a placed part whose file never started. */
  release(entryId: string, partIndex: number): void
}

interface SessionHandle {
  view: WebContentsView
  hostWindow: BrowserWindow
  attached: boolean
  retired: boolean
  context: BrowserCaptureContext
  activeDownloads: Set<DownloadItem>
  onDownload: (_event: Electron.Event, item: DownloadItem, contents: WebContents) => void
}

const EMPTY_STATE: InAppBrowserState = {
  open: false,
  focusCount: 0,
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  adblockEnabled: true,
  adblockCount: 0
}

let state: InAppBrowserState = { ...EMPTY_STATE }
let current: SessionHandle | null = null
let lastBounds: BrowserBounds | null = null
let wantVisible = false
let captureHandler: CaptureHandler | null = null
let sessionHooksInstalled = false
let adblockBroadcastTimer: NodeJS.Timeout | undefined
const reservedPaths = new Set<string>()

function installSessionHooks(): void {
  if (sessionHooksInstalled) return
  sessionHooksInstalled = true
  hostsSession().webRequest.onBeforeRequest((details, callback) => {
    if (!state.adblockEnabled || !current || current.view.webContents.isDestroyed()) return callback({})
    if (details.webContentsId !== current.view.webContents.id) return callback({})
    const pageUrl = current.view.webContents.getURL() || state.url
    if (!shouldBlockRequest(details.url, pageUrl, details.resourceType)) return callback({})
    state = { ...state, adblockCount: state.adblockCount + 1 }
    adblockBroadcastTimer ??= setTimeout(() => {
      adblockBroadcastTimer = undefined
      broadcast()
    }, 250)
    callback({ cancel: true })
  })
  nativeTheme.on('updated', () => {
    if (current && !current.view.webContents.isDestroyed()) {
      current.view.setBackgroundColor(bgColor())
    }
  })
}

export function setBrowserCaptureHandler(handler: CaptureHandler): void {
  captureHandler = handler
}

function broadcast(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.browserChanged, state)
  }
}

export function getBrowserState(): InAppBrowserState {
  return state
}

function publicContext(ctx: BrowserCaptureContext): InAppBrowserContext {
  return {
    game: ctx.game,
    version: ctx.version,
    appId: ctx.appId,
    flavor: ctx.flavor,
    passwords: ctx.passwords,
    entryId: ctx.entryId,
    reason: ctx.reason,
    set: ctx.parts && ctx.parts.length > 1 ? { hosts: ctx.parts.map((part) => part.host), active: ctx.activePart } : undefined
  }
}

/** --bg of the current theme, so the view matches .browser-viewport before a page paints. */
function bgColor(): string {
  const { tone, pureBlack, highContrast } = getSettings()
  return chromeColors({ dark: nativeTheme.shouldUseDarkColors, tone, pureBlack, highContrast }).color
}

function detach(handle: SessionHandle): void {
  if (!handle.attached) return
  handle.attached = false
  if (!handle.hostWindow.isDestroyed()) {
    try {
      handle.hostWindow.contentView.removeChildView(handle.view)
    } catch {
      /* already removed */
    }
  }
}

function destroyHandle(handle: SessionHandle): void {
  detach(handle)
  hostsSession().removeListener('will-download', handle.onDownload)
  if (!handle.view.webContents.isDestroyed()) {
    handle.view.webContents.close()
  }
}

/** Retires a session: destroys immediately if idle, or hides until active DownloadItems finish. */
function retire(handle: SessionHandle): void {
  handle.retired = true
  detach(handle)
  if (handle.activeDownloads.size === 0) {
    destroyHandle(handle)
  }
}

function syncNav(handle: SessionHandle): void {
  if (handle !== current || handle.view.webContents.isDestroyed()) return
  const wc = handle.view.webContents
  const nav = wc.navigationHistory
  const url = wc.getURL() || state.url
  const title = wc.getTitle() || state.title
  state = {
    ...state,
    url,
    title,
    loading: wc.isLoading(),
    canGoBack: nav ? nav.canGoBack() : false,
    canGoForward: nav ? nav.canGoForward() : false
  }
  broadcast()
}

function applyLayout(): void {
  if (!current || current.hostWindow.isDestroyed() || current.view.webContents.isDestroyed()) return
  current.view.setBackgroundColor(bgColor())
  const show = wantVisible && lastBounds && lastBounds.width > 0 && lastBounds.height > 0
  if (show) {
    if (!current.attached) {
      current.hostWindow.contentView.addChildView(current.view)
      current.attached = true
    }
    // The renderer measures in CSS pixels; the view is placed in window pixels, so scale by the page zoom.
    const zoom = current.hostWindow.webContents.getZoomFactor()
    const b = lastBounds!
    current.view.setBounds({
      x: Math.round(b.x * zoom),
      y: Math.round(b.y * zoom),
      width: Math.round(b.width * zoom),
      height: Math.round(b.height * zoom)
    })
  } else {
    detach(current)
  }
}

function resolveWindow(preferred?: BrowserWindow): BrowserWindow | undefined {
  if (preferred && !preferred.isDestroyed()) return preferred
  const focused = BrowserWindow.getFocusedWindow()
  if (focused && !focused.isDestroyed()) return focused
  return BrowserWindow.getAllWindows().find((win) => !win.isDestroyed())
}

/**
 * Opens `rawUrl` inside Scout's contained in-app browser with download capture
 * wired to `context`. Returns false when no app window is available.
 */
export function openInAppBrowser(rawUrl: string, context: BrowserCaptureContext, preferredWindow?: BrowserWindow): boolean {
  const url = webUrl(rawUrl).href
  const hostWindow = resolveWindow(preferredWindow)
  if (!hostWindow) return false

  if (current) {
    retire(current)
    current = null
  }
  installSessionHooks()

  const view = new WebContentsView({
    webPreferences: {
      session: hostsSession(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  view.setBackgroundColor(bgColor())

  const wc = view.webContents
  wc.setAudioMuted(true)

  const handle: SessionHandle = {
    view,
    hostWindow,
    attached: false,
    retired: false,
    context,
    activeDownloads: new Set(),
    onDownload: () => undefined
  }

  handle.onDownload = (_event, item, contents): void => {
    if (contents.id !== wc.id) return
    const rawName = item.getFilename() || 'download'
    let placed: CapturePlacement
    try {
      if (!captureHandler) throw new Error('Downloads are not ready yet.')
      placed = captureHandler.place(rawName, handle.context)
    } catch (error) {
      placed = { skip: `Scout could not save ${rawName}: ${(error as Error).message}` }
    }
    if ('skip' in placed) {
      item.cancel()
      if (handle === current) {
        state = { ...state, notice: placed.skip }
        broadcast()
      }
      return
    }
    handle.context = placed.context
    const dir = placed.dir
    const finalName = uniqueDownloadName(
      (name) => {
        const full = inside(dir, name)
        return reservedPaths.has(full) || existsSync(full)
      },
      rawName
    )
    let tempPath: string
    let finalPath: string
    try {
      finalPath = inside(dir, finalName)
      tempPath = inside(dir, `${finalName}.download`)
    } catch {
      item.cancel()
      captureHandler!.release(placed.entryId, placed.partIndex)
      return
    }
    reservedPaths.add(finalPath)
    reservedPaths.add(tempPath)
    // Must be called synchronously inside will-download to avoid the OS Save As prompt.
    item.setSavePath(tempPath)
    handle.activeDownloads.add(item)
    item.once('done', () => {
      reservedPaths.delete(finalPath)
      reservedPaths.delete(tempPath)
      handle.activeDownloads.delete(item)
      if (handle.retired && handle.activeDownloads.size === 0) {
        destroyHandle(handle)
      }
    })

    captureHandler!.attach({ item, tempPath, finalName, dir, entryId: placed.entryId, partIndex: placed.partIndex })
    if (handle === current) {
      state = {
        ...state,
        context: publicContext(handle.context),
        captured: { entryId: placed.entryId, fileName: finalName },
        blockedPopup: undefined,
        notice: undefined
      }
      broadcast()
    }
  }
  hostsSession().on('will-download', handle.onDownload)

  wc.setWindowOpenHandler(({ url: popupUrl, disposition }) => {
    const decision = decidePopupAction(popupUrl, wc.getURL() || url, disposition)
    if (decision === 'navigate') {
      void wc.loadURL(popupUrl).catch(() => undefined)
    } else if (decision === 'block' && handle === current) {
      state = { ...state, blockedPopup: popupUrl }
      broadcast()
    }
    return { action: 'deny' }
  })

  wc.on('will-navigate', (event, targetUrl) => {
    if (!/^https?:/i.test(targetUrl)) event.preventDefault()
  })

  wc.on('will-frame-navigate', (details) => {
    if (details.isMainFrame) return
    if (!/^(?:https?:|about:blank|about:srcdoc|data:|blob:)/i.test(details.url)) {
      details.preventDefault()
    }
  })

  wc.on('did-start-loading', () => syncNav(handle))
  wc.on('did-stop-loading', () => syncNav(handle))
  wc.on('did-navigate', () => {
    if (handle === current) {
      state = { ...state, blockedPopup: undefined, adblockCount: 0, notice: undefined }
    }
    syncNav(handle)
  })
  wc.on('did-navigate-in-page', () => syncNav(handle))
  wc.on('page-title-updated', () => syncNav(handle))

  hostWindow.once('closed', () => {
    if (current === handle) {
      current = null
      state = { ...EMPTY_STATE, focusCount: state.focusCount, adblockEnabled: state.adblockEnabled }
    }
    destroyHandle(handle)
  })

  current = handle
  state = {
    open: true,
    focusCount: state.focusCount + 1,
    url,
    title: '',
    loading: true,
    canGoBack: false,
    canGoForward: false,
    adblockEnabled: state.adblockEnabled,
    adblockCount: 0,
    context: publicContext(context),
    blockedPopup: undefined,
    captured: undefined,
    notice: undefined
  }
  broadcast()
  applyLayout()
  void wc.loadURL(url).catch(() => undefined)
  return true
}

export function setBrowserBounds(raw: unknown): void {
  const bounds = sanitizeBounds(raw)
  if (!bounds) return
  lastBounds = bounds
  applyLayout()
}

/** Places the view again, after the window's zoom changed. */
export function refreshBrowserLayout(): void {
  applyLayout()
}

export function setBrowserVisible(visible: boolean): void {
  wantVisible = visible
  applyLayout()
}

export function navigateBrowser(action: 'back' | 'forward' | 'reload' | 'stop' | { url: string }): void {
  if (!current || current.view.webContents.isDestroyed()) return
  const wc = current.view.webContents
  const nav = wc.navigationHistory
  if (typeof action === 'object' && action && typeof action.url === 'string') {
    const safe = webUrl(action.url).href
    state = { ...state, blockedPopup: undefined }
    broadcast()
    void wc.loadURL(safe).catch(() => undefined)
    return
  }
  if (action === 'back' && nav?.canGoBack()) nav.goBack()
  else if (action === 'forward' && nav?.canGoForward()) nav.goForward()
  else if (action === 'reload') wc.reload()
  else if (action === 'stop') wc.stop()
}

/** Loads part `index` of the open multi-part upload, so a file without a part number goes to that part. */
export function openBrowserPart(index: unknown): void {
  if (!current || current.view.webContents.isDestroyed()) return
  const part = typeof index === 'number' && Number.isInteger(index) ? current.context.parts?.[index] : undefined
  if (!part) return
  const url = webUrl(part.url).href
  current.context = { ...current.context, activePart: index as number }
  state = { ...state, context: publicContext(current.context), blockedPopup: undefined, notice: undefined }
  broadcast()
  void current.view.webContents.loadURL(url).catch(() => undefined)
}

/** The download the open tab adds parts to, if any. */
export function browserEntryId(): string | undefined {
  return current && !current.view.webContents.isDestroyed() ? current.context.entryId : undefined
}

export function dismissBlockedPopup(): void {
  if (!state.blockedPopup) return
  state = { ...state, blockedPopup: undefined }
  broadcast()
}

export function setBrowserAdblock(enabled: boolean): void {
  const next = enabled === true
  if (state.adblockEnabled === next) return
  state = { ...state, adblockEnabled: next, adblockCount: 0 }
  broadcast()
  if (current && !current.view.webContents.isDestroyed()) {
    current.view.webContents.reload()
  }
}

export async function openCurrentInExternalBrowser(): Promise<void> {
  const url = current && !current.view.webContents.isDestroyed() ? current.view.webContents.getURL() : state.url
  if (!url) return
  await shell.openExternal(webUrl(url).href)
}

export function currentBrowserDownloadInfo(): { url: string; context: BrowserCaptureContext } | undefined {
  if (!current || current.view.webContents.isDestroyed()) return undefined
  const url = current.view.webContents.getURL() || state.url
  if (!url) return undefined
  return { url, context: current.context }
}

export function closeInAppBrowser(): void {
  wantVisible = false
  clearTimeout(adblockBroadcastTimer)
  adblockBroadcastTimer = undefined
  if (current) {
    retire(current)
    current = null
  }
  state = { ...EMPTY_STATE, focusCount: state.focusCount, adblockEnabled: state.adblockEnabled }
  broadcast()
}
