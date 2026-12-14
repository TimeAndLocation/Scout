import { app, BrowserWindow, nativeTheme, shell } from 'electron'
import { join } from 'node:path'
import { release } from 'node:os'
import { chromeColors } from '@shared/theme'
import type { Settings } from '@shared/types'
import { registerIpc } from './ipc'
import { listDownloads, loadDownloads } from './downloads/manager'
import { loadLibrary } from './library/store'
import { configureEncryptedDns, disableQuic } from './services/dns'
import { getSettings, loadSettings, onSettingsChange } from './services/settings'

// QUIC would send host names in the clear. See services/dns.ts.
disableQuic()

const TITLEBAR_HEIGHT = 44
const TRANSPARENT = '#00000000'

// Mica needs Windows 11 22H2 (build 22621) or later.
const MICA_SUPPORTED = process.platform === 'win32' && Number(release().split('.')[2]) >= 22621

let mainWindow: BrowserWindow | null = null

function useMica(): boolean {
  return MICA_SUPPORTED && getSettings().mica
}

/** Title bar overlay colours. They match --bg in tokens.css, or let Mica show through. */
function chrome(): { color: string; symbolColor: string } {
  const s = getSettings()
  const colours = chromeColors({ dark: nativeTheme.shouldUseDarkColors, tone: s.tone, pureBlack: s.pureBlack, highContrast: s.highContrast })
  return useMica() ? { ...colours, color: TRANSPARENT } : colours
}

function applyTheme(): void {
  nativeTheme.themeSource = getSettings().theme
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (process.platform !== 'darwin') mainWindow.setTitleBarOverlay({ ...chrome(), height: TITLEBAR_HEIGHT })
  if (MICA_SUPPORTED) mainWindow.setBackgroundMaterial(useMica() ? 'mica' : 'none')
  mainWindow.setBackgroundColor(chrome().color)
}

/** Settings that change the title bar or the window backdrop. */
const CHROME_KEYS: Array<keyof Settings> = ['theme', 'tone', 'pureBlack', 'highContrast', 'mica']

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
    ...(useMica() ? { backgroundMaterial: 'mica' as const } : {}),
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
    if (CHROME_KEYS.some((key) => next[key] !== prev[key])) applyTheme()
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
