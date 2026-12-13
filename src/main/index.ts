import { app, BrowserWindow, nativeTheme, shell } from 'electron'
import { join } from 'node:path'
import { registerIpc } from './ipc'
import { listDownloads, loadDownloads } from './downloads/manager'
import { loadLibrary } from './library/store'
import { configureEncryptedDns, disableQuic } from './services/dns'
import { getSettings, loadSettings, onSettingsChange } from './services/settings'

// QUIC would send host names in the clear. See services/dns.ts.
disableQuic()

// Title bar overlay colours must match --bg in src/renderer/src/styles/tokens.css.
const CHROME = {
  dark: { color: '#110f0d', symbolColor: '#aeaaa5' },
  light: { color: '#f5f3f0', symbolColor: '#67635d' }
}
const TITLEBAR_HEIGHT = 44

let mainWindow: BrowserWindow | null = null

function chrome(): { color: string; symbolColor: string } {
  return nativeTheme.shouldUseDarkColors ? CHROME.dark : CHROME.light
}

function applyTheme(): void {
  nativeTheme.themeSource = getSettings().theme
  if (mainWindow && !mainWindow.isDestroyed() && process.platform !== 'darwin') {
    mainWindow.setTitleBarOverlay({ ...chrome(), height: TITLEBAR_HEIGHT })
  }
  mainWindow?.setBackgroundColor(chrome().color)
}

function createWindow(): void {
  nativeTheme.themeSource = getSettings().theme

  mainWindow = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 960,
    minHeight: 620,
    show: false,
    title: 'Scout',
    backgroundColor: chrome().color,
    titleBarStyle: 'hidden',
    ...(process.platform !== 'darwin' ? { titleBarOverlay: { ...chrome(), height: TITLEBAR_HEIGHT } } : {}),
    trafficLightPosition: { x: 16, y: 14 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())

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

app.whenReady().then(() => {
  app.setAppUserModelId('dev.local.scout')
  void configureEncryptedDns()
  loadSettings()
  loadDownloads()
  loadLibrary(listDownloads())
  registerIpc()
  onSettingsChange((next, prev) => {
    if (next.theme !== prev.theme) applyTheme()
  })
  nativeTheme.on('updated', applyTheme)
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
