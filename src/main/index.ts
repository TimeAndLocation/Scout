import { app, BrowserWindow, nativeTheme, net, Notification, protocol, shell } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { release } from 'node:os'
import { chromeColors } from '@shared/theme'
import { UI_SCALES, type Settings } from '@shared/types'
import { refreshBrowserLayout } from './downloads/inAppBrowser'
import { registerIpc } from './ipc'
import { listDownloads, loadDownloads, startWaitingDownloads } from './downloads/manager'
import { IPC } from '@shared/ipc'
import { setupAlerts } from './alerts'
import { setupTray } from './tray'
import { ART_SCHEME, artFilePath, loadLibrary } from './library/store'
import { configureEncryptedDns, disableQuic } from './services/dns'
import { getSettings, loadSettings, onSettingsChange, updateSettings } from './services/settings'

// QUIC would send host names in the clear. See services/dns.ts.
disableQuic()

const TITLEBAR_HEIGHT = 44
const TRANSPARENT = '#00000000'

// Mica needs Windows 11 22H2 (build 22621) or later.
const MICA_SUPPORTED = process.platform === 'win32' && Number(release().split('.')[2]) >= 22621

let mainWindow: BrowserWindow | null = null

/** True once Scout is really quitting, so closing the window no longer hides it to the tray. */
let quitting = false

/** Windows starts Scout with this flag; with Close to tray on, it then opens in the tray only. */
const LOGIN_FLAG = '--tray'

// One Scout at a time. Opening it again brings the running one forward, even from the tray.
const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) app.quit()

/** Brings the window forward, creating it if needed, and opens a page when given one. */
function showWindow(path?: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow(true)
  const win = mainWindow!
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  if (!path) return
  const go = (): void => win.webContents.send(IPC.appNavigate, path)
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', go)
  else go()
}

function inFront(): boolean {
  return !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized() && mainWindow.isFocused()
}

/** Keeps the Windows login item in step with Start with Windows. Only the installed app registers itself. */
function applyLoginItem(): void {
  if (!app.isPackaged || process.platform !== 'win32') return
  const { startWithWindows } = getSettings()
  if (app.getLoginItemSettings({ args: [LOGIN_FLAG] }).openAtLogin !== startWithWindows) {
    app.setLoginItemSettings({ openAtLogin: startWithWindows, args: [LOGIN_FLAG] })
  }
}

/** The first time the window hides to the tray, say where Scout went. */
function trayHint(): void {
  if (getSettings().trayHintShown || !Notification.isSupported()) return
  updateSettings({ trayHintShown: true })
  new Notification({
    title: 'Scout is still running',
    body: 'Downloads keep going in the background. Click the Scout icon in the notification area to open it, or right-click it to quit.',
    silent: true
  }).show()
}

function useMica(): boolean {
  return MICA_SUPPORTED && getSettings().mica
}

/** Title bar overlay colours. They match --bg in tokens.css, or let Mica show through. */
function chrome(): { color: string; symbolColor: string } {
  const s = getSettings()
  const colours = chromeColors({ dark: nativeTheme.shouldUseDarkColors, tone: s.tone, pureBlack: s.pureBlack, highContrast: s.highContrast })
  return useMica() ? { ...colours, color: TRANSPARENT } : colours
}

/** The overlay is sized in window pixels and the title bar in CSS pixels, so it grows with the zoom. */
function overlayHeight(): number {
  return Math.round(TITLEBAR_HEIGHT * getSettings().uiScale)
}

function applyTheme(): void {
  nativeTheme.themeSource = getSettings().theme
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (process.platform !== 'darwin') mainWindow.setTitleBarOverlay({ ...chrome(), height: overlayHeight() })
  if (MICA_SUPPORTED) mainWindow.setBackgroundMaterial(useMica() ? 'mica' : 'none')
  mainWindow.setBackgroundColor(chrome().color)
}

/** Settings that change the title bar or the window backdrop. */
const CHROME_KEYS: Array<keyof Settings> = ['theme', 'tone', 'pureBlack', 'highContrast', 'mica', 'uiScale']

function applyZoom(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.setZoomFactor(getSettings().uiScale)
  refreshBrowserLayout()
}

/** Moves the UI scale one step up or down, or back to 100% for 0. Saved like any other setting. */
function stepScale(direction: -1 | 0 | 1): void {
  const current = getSettings().uiScale
  const index = UI_SCALES.indexOf(current)
  const next = direction === 0 ? 1 : UI_SCALES[Math.min(UI_SCALES.length - 1, Math.max(0, (index < 0 ? UI_SCALES.indexOf(1) : index) + direction))]
  if (next !== current) updateSettings({ uiScale: next })
}

function createWindow(visible = true): void {
  nativeTheme.themeSource = getSettings().theme

  mainWindow = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 960,
    minHeight: 620,
    show: false,
    title: 'Scout',
    backgroundColor: chrome().color,
    ...(useMica() ? { backgroundMaterial: 'mica' as const } : {}),
    titleBarStyle: 'hidden',
    ...(process.platform !== 'darwin' ? { titleBarOverlay: { ...chrome(), height: overlayHeight() } } : {}),
    trafficLightPosition: { x: 16, y: 14 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      zoomFactor: getSettings().uiScale
    }
  })

  mainWindow.once('ready-to-show', () => {
    if (visible) mainWindow?.show()
  })

  // With Close to tray on, closing only hides the window. Quit from the tray menu ends Scout.
  mainWindow.on('close', (event) => {
    if (quitting || !getSettings().closeToTray) return
    event.preventDefault()
    mainWindow?.hide()
    trayHint()
  })

  // Ctrl with plus, minus or 0, and Ctrl with the mouse wheel, change the UI scale setting
  // instead of Chromium's own zoom, so Settings, the title bar and the saved value stay in step.
  mainWindow.webContents.setVisualZoomLevelLimits(1, 1)
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return
    const direction = input.key === '=' || input.key === '+' ? 1 : input.key === '-' ? -1 : input.key === '0' ? 0 : undefined
    if (direction === undefined) return
    event.preventDefault()
    stepScale(direction)
  })
  mainWindow.webContents.on('zoom-changed', (_event, direction) => stepScale(direction === 'in' ? 1 : -1))

  // Any link that tries to open a window goes to the system browser instead.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|magnet|steam):/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    const internal = url.startsWith('file:') || (devUrl && url.startsWith(devUrl))
    if (!internal) {
      event.preventDefault()
      if (/^(https?|magnet|steam):/i.test(url)) void shell.openExternal(url)
    }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

// Library images the user picked are served from userData through this scheme.
protocol.registerSchemesAsPrivileged([{ scheme: ART_SCHEME, privileges: { standard: true, secure: true } }])

app.on('before-quit', () => {
  quitting = true
})

app.on('second-instance', () => showWindow())

app.whenReady().then(() => {
  if (!singleInstance) return
  app.setAppUserModelId('dev.local.scout')
  protocol.handle(ART_SCHEME, (request) => {
    const path = artFilePath(request.url)
    return path ? net.fetch(pathToFileURL(path).toString()) : new Response(null, { status: 404 })
  })
  void configureEncryptedDns()
  loadSettings()
  loadDownloads()
  loadLibrary(listDownloads())
  registerIpc()
  onSettingsChange((next, prev) => {
    if (next.uiScale !== prev.uiScale) applyZoom()
    if (CHROME_KEYS.some((key) => next[key] !== prev[key])) applyTheme()
    if (next.maxDownloads !== prev.maxDownloads) startWaitingDownloads()
    if (next.startWithWindows !== prev.startWithWindows) applyLoginItem()
  })
  nativeTheme.on('updated', applyTheme)
  applyLoginItem()
  setupTray({
    show: showWindow,
    quit: () => app.quit()
  })
  setupAlerts(inFront, showWindow)
  // Started by Windows with Close to tray on: stay in the tray until opened.
  createWindow(!(process.argv.includes(LOGIN_FLAG) && getSettings().closeToTray))

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
