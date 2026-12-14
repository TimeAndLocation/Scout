import { app, BrowserWindow, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { AppError, IPC, type IpcResult } from '@shared/ipc'
import { CARD_FIELDS, MAX_DOWNLOADS, NAV_ITEMS, SORT_OPTIONS, UI_SCALES, type BrowseQuery, type DownloadRequest, type MaxDownloads, type NavItem, type ReviewFilter, type ReviewSort, type SavedFilter, type Settings, type UiScale } from '@shared/types'
import * as availability from './availability/service'
import { cachedChecks, clearCheckIndex } from './availability/checkIndex'
import { getAuthStatus, logout, openLoginWindow } from './availability/csrin/client'
import { clearAllCaches } from './services/cache'
import { emulatorStatus, installEmulator, latestRelease, removeEmulator } from './downloads/emulator'
import {
  applyToDownload,
  cancelDownload,
  chooseDownloadFolder,
  downloadCurrentFromBrowser,
  listDownloads,
  openBrowserDownload,
  openEntryInBrowser,
  pauseDownload,
  removeDownload,
  resumeDownload,
  restoreDownload,
  revealDownload,
  startDownload
} from './downloads/manager'
import {
  closeInAppBrowser,
  dismissBlockedPopup,
  getBrowserState,
  navigateBrowser,
  openBrowserPart,
  openCurrentInExternalBrowser,
  setBrowserAdblock,
  setBrowserBounds,
  setBrowserVisible
} from './downloads/inAppBrowser'
import { openTorrent, torrentClients } from './downloads/torrent'
import {
  addFolder,
  browseExecutable,
  chooseArt,
  gameExecutables,
  iconFromExecutable,
  renameGame,
  resetArt,
  gameFolderSize,
  launchGame,
  listLibrary,
  refreshLibrary,
  removeGame,
  revealGame,
  setExecutable,
  setFavorite,
  stopGame
} from './library/store'
import { gameNews } from './services/steam/library'
import { artColor } from './services/steam/artColor'
import { ACCENT_NAMES, TONE_NAMES } from '@shared/theme'
import { getSettings, onSettingsChange, updateSettings } from './services/settings'
import { getBuildInfo } from './services/steam/buildInfo'
import { getReviews } from './services/steam/reviews'
import * as steam from './services/steam/store'

type Handler = (event: IpcMainInvokeEvent, ...args: never[]) => unknown

/** Wraps a handler so thrown errors travel to the renderer with their code. */
function handle(channel: string, fn: Handler): void {
  ipcMain.handle(channel, async (event, ...args): Promise<IpcResult<unknown>> => {
    try {
      return { ok: true, data: await fn(event, ...(args as never[])) }
    } catch (err) {
      const e = err instanceof AppError ? err : new AppError('UNKNOWN', (err as Error)?.message ?? String(err))
      if (e.code !== 'CANCELLED') console.error(`[ipc] ${channel}:`, e.message)
      return { ok: false, error: { code: e.code, message: e.message } }
    }
  })
}

function isSafeExternal(url: string): boolean {
  return typeof url === 'string' && /^(https?|magnet|steam):/i.test(url)
}

/**
 * The renderer may change only plain preferences. The download folder goes
 * through the folder picker, and the emulator switch turns on only after a
 * successful install.
 */
function navItems(raw: unknown[]): NavItem[] {
  return [...new Set(raw)].filter((item): item is NavItem => NAV_ITEMS.includes(item as NavItem))
}

function savedFilters(raw: unknown[]): SavedFilter[] {
  const out: SavedFilter[] = []
  for (const item of raw.slice(0, 100)) {
    if (!item || typeof item !== 'object') continue
    const { id, name, query } = item as Partial<SavedFilter>
    if (typeof id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(id) || out.some((f) => f.id === id)) continue
    if (typeof name !== 'string' || !name.trim()) continue
    if (!query || typeof query !== 'object') continue
    const term = typeof query.term === 'string' ? query.term.trim().slice(0, 200) : ''
    const sort = SORT_OPTIONS.includes(query.sort) ? query.sort : term ? 'relevance' : 'top-sellers'
    const tagIds = Array.isArray(query.tagIds) ? query.tagIds.filter((tag) => Number.isSafeInteger(tag) && tag > 0).slice(0, 50) : []
    out.push({ id, name: name.trim().slice(0, 60), query: { term, sort, tagIds } })
  }
  return out
}

function settingsPatch(raw: Partial<Settings>): Partial<Settings> {
  const patch: Partial<Settings> = {}
  if (!raw || typeof raw !== 'object') return patch
  if (raw.theme === 'dark' || raw.theme === 'light' || raw.theme === 'system') patch.theme = raw.theme
  if (typeof raw.accent === 'string' && ACCENT_NAMES.includes(raw.accent)) patch.accent = raw.accent
  if (typeof raw.tone === 'string' && TONE_NAMES.includes(raw.tone)) patch.tone = raw.tone
  if (typeof raw.pureBlack === 'boolean') patch.pureBlack = raw.pureBlack
  if (typeof raw.highContrast === 'boolean') patch.highContrast = raw.highContrast
  if (typeof raw.gameTint === 'boolean') patch.gameTint = raw.gameTint
  if (typeof raw.mica === 'boolean') patch.mica = raw.mica
  if (UI_SCALES.includes(raw.uiScale as UiScale)) patch.uiScale = raw.uiScale
  if (Array.isArray(raw.cardHidden)) patch.cardHidden = [...new Set(raw.cardHidden)].filter((field) => CARD_FIELDS.includes(field))
  if (typeof raw.hideOwned === 'boolean') patch.hideOwned = raw.hideOwned
  if (raw.cardSize === 'small' || raw.cardSize === 'medium' || raw.cardSize === 'large') patch.cardSize = raw.cardSize
  if (typeof raw.compactRows === 'boolean') patch.compactRows = raw.compactRows
  if (raw.motion === 'system' || raw.motion === 'reduce' || raw.motion === 'full') patch.motion = raw.motion
  if (typeof raw.startPage === 'string' && ['store', 'library', 'downloads', 'forums', 'last'].includes(raw.startPage)) patch.startPage = raw.startPage
  if (Array.isArray(raw.navOrder)) patch.navOrder = navItems(raw.navOrder)
  if (Array.isArray(raw.navHidden)) patch.navHidden = navItems(raw.navHidden).filter((item) => item !== 'settings')
  if (typeof raw.sidebarCollapsed === 'boolean') patch.sidebarCollapsed = raw.sidebarCollapsed
  if (Array.isArray(raw.savedFilters)) patch.savedFilters = savedFilters(raw.savedFilters)
  if (typeof raw.savedInSidebar === 'boolean') patch.savedInSidebar = raw.savedInSidebar
  if (typeof raw.region === 'string' && /^[a-z]{2}$/.test(raw.region)) patch.region = raw.region
  if (typeof raw.showAdultContent === 'boolean') patch.showAdultContent = raw.showAdultContent
  if (typeof raw.useMockAvailability === 'boolean') patch.useMockAvailability = raw.useMockAvailability
  if (typeof raw.torrentClient === 'string' && /^[a-z]{2,20}$/.test(raw.torrentClient)) patch.torrentClient = raw.torrentClient
  if (typeof raw.deleteArchives === 'boolean') patch.deleteArchives = raw.deleteArchives
  if (typeof raw.notifyFinished === 'boolean') patch.notifyFinished = raw.notifyFinished
  if (typeof raw.notifyFailed === 'boolean') patch.notifyFailed = raw.notifyFailed
  if (typeof raw.alertSound === 'boolean') patch.alertSound = raw.alertSound
  if (MAX_DOWNLOADS.includes(raw.maxDownloads as MaxDownloads)) patch.maxDownloads = raw.maxDownloads
  if (typeof raw.closeToTray === 'boolean') patch.closeToTray = raw.closeToTray
  if (typeof raw.startWithWindows === 'boolean') patch.startWithWindows = raw.startWithWindows
  if (typeof raw.hideEmulatorNotice === 'boolean') patch.hideEmulatorNotice = raw.hideEmulatorNotice
  if (raw.autoEmulator === false) patch.autoEmulator = false
  return patch
}

const id = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[a-z0-9]{2,40}$/.test(value)) throw new AppError('UNKNOWN', 'Invalid id')
  return value
}

const appId = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new AppError('UNKNOWN', 'Invalid app id')
  return value
}

export function registerIpc(): void {
  handle(IPC.steamBrowse, (_e, query: BrowseQuery, start: number) => steam.browse(query, start))
  handle(IPC.steamDetails, (_e, appId: number) => steam.details(appId))
  handle(IPC.steamTags, () => steam.tags())
  handle(IPC.steamBuildInfo, (_e, appId: number) => getBuildInfo(appId))
  handle(IPC.steamReviews, (_e, appId: number, sort: ReviewSort, cursor?: string | null, filter?: ReviewFilter) =>
    getReviews(appId, sort, cursor, filter === 'positive' || filter === 'negative' ? filter : 'all')
  )
  handle(IPC.steamNews, (_e, value: number, offset?: number) =>
    gameNews(appId(value), Number.isSafeInteger(offset) && offset! > 0 ? offset : 0)
  )
  handle(IPC.steamArtColor, (_e, url: string) => artColor(url))

  handle(IPC.availabilityCheckGame, (e, requestId: string, game: { appId: number; name: string }) =>
    availability.checkGame(requestId, game, e.sender)
  )
  handle(IPC.availabilityCheckTopic, (e, requestId: string, topic: { url: string; title?: string; appId?: number }) =>
    availability.checkTopic(requestId, topic, e.sender)
  )
  handle(IPC.availabilitySearchForums, (_e, query: string) => availability.searchForums(query))
  handle(IPC.availabilityCancel, (_e, requestId: string) => availability.cancel(requestId))
  handle(IPC.availabilityCached, () => cachedChecks(getSettings().useMockAvailability === true))

  handle(IPC.authStatus, (_e, refresh?: boolean) => getAuthStatus(refresh))
  handle(IPC.authOpenLogin, (e) => openLoginWindow(BrowserWindow.fromWebContents(e.sender) ?? undefined))
  handle(IPC.authLogout, () => logout())

  handle(IPC.settingsGet, () => getSettings())
  handle(IPC.appInfo, () => ({ packaged: app.isPackaged }))
  onSettingsChange((next) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(IPC.settingsChanged, next)
    }
  })
  handle(IPC.settingsSet, async (_e, raw: Partial<Settings>) => {
    const patch = settingsPatch(raw)
    // Turning the emulator back on is fine once it is installed. The first time goes through install.
    if (raw?.autoEmulator === true && (await emulatorStatus()).installed) patch.autoEmulator = true
    const next = updateSettings(patch)
    if (patch.region) clearAllCaches()
    return next
  })

  handle(IPC.downloadsList, () => listDownloads())
  handle(IPC.downloadsStart, (_e, request: DownloadRequest) => startDownload(request))
  handle(IPC.downloadsOpenBrowser, (e, request: DownloadRequest) =>
    openBrowserDownload(request, BrowserWindow.fromWebContents(e.sender) ?? undefined)
  )
  handle(IPC.downloadsOpenInBrowser, (e, value: string) =>
    openEntryInBrowser(id(value), BrowserWindow.fromWebContents(e.sender) ?? undefined)
  )
  handle(IPC.downloadsCancel, (_e, value: string) => cancelDownload(id(value)))
  handle(IPC.downloadsPause, (_e, value: string) => pauseDownload(id(value)))
  handle(IPC.downloadsResume, (_e, value: string) => resumeDownload(id(value)))
  handle(IPC.downloadsRemove, (_e, value: string) => removeDownload(id(value)))
  handle(IPC.downloadsReveal, (_e, value: string) => revealDownload(id(value)))
  handle(IPC.downloadsApplyEmulator, (_e, value: string) => applyToDownload(id(value)))
  handle(IPC.downloadsRestoreEmulator, (_e, value: string) => restoreDownload(id(value)))
  handle(IPC.downloadsChooseFolder, (e) => chooseDownloadFolder(BrowserWindow.fromWebContents(e.sender) ?? undefined))

  handle(IPC.browserState, () => getBrowserState())
  handle(IPC.browserSetBounds, (_e, bounds: unknown) => setBrowserBounds(bounds))
  handle(IPC.browserSetVisible, (_e, visible: boolean) => setBrowserVisible(visible === true))
  handle(IPC.browserNavigate, (_e, action: 'back' | 'forward' | 'reload' | 'stop' | { url: string }) => navigateBrowser(action))
  handle(IPC.browserOpenPart, (_e, index: unknown) => openBrowserPart(index))
  handle(IPC.browserOpenExternal, () => openCurrentInExternalBrowser())
  handle(IPC.browserDownloadCurrent, () => downloadCurrentFromBrowser())
  handle(IPC.browserDismissPopup, () => dismissBlockedPopup())
  handle(IPC.browserSetAdblock, (_e, enabled: boolean) => setBrowserAdblock(enabled === true))
  handle(IPC.browserClose, () => closeInAppBrowser())

  handle(IPC.libraryList, () => listLibrary())
  handle(IPC.libraryLaunch, (_e, value: string) => launchGame(id(value)))
  handle(IPC.libraryStop, (_e, value: string) => stopGame(id(value)))
  handle(IPC.libraryFavorite, (_e, value: string, favorite: boolean) => setFavorite(id(value), favorite === true))
  handle(IPC.libraryRemove, (_e, value: string, deleteFiles: boolean) => removeGame(id(value), deleteFiles === true))
  handle(IPC.libraryReveal, (_e, value: string) => revealGame(id(value)))
  handle(IPC.libraryExecutables, (_e, value: string) => gameExecutables(id(value)))
  handle(IPC.librarySetExecutable, (_e, value: string, path: string) => setExecutable(id(value), path))
  handle(IPC.libraryBrowseExecutable, (e, value: string) => browseExecutable(id(value), BrowserWindow.fromWebContents(e.sender) ?? undefined))
  handle(IPC.libraryAddFolder, (e) => addFolder(BrowserWindow.fromWebContents(e.sender) ?? undefined))
  handle(IPC.libraryRefresh, () => refreshLibrary())
  handle(IPC.librarySize, (_e, value: string) => gameFolderSize(id(value)))
  handle(IPC.libraryRename, (_e, value: string, name: string) => renameGame(id(value), name))
  handle(IPC.libraryChooseArt, (e, value: string, kind: string) => chooseArt(id(value), kind, BrowserWindow.fromWebContents(e.sender) ?? undefined))
  handle(IPC.libraryIconFromExe, (_e, value: string) => iconFromExecutable(id(value)))
  handle(IPC.libraryResetArt, (_e, value: string, kind: string) => resetArt(id(value), kind))

  handle(IPC.torrentClients, (_e, refresh?: boolean) => torrentClients(refresh === true))
  handle(IPC.torrentOpen, (_e, url: string, client: string) => openTorrent(url, client))

  handle(IPC.emulatorStatus, () => emulatorStatus())
  handle(IPC.emulatorLatest, () => latestRelease(true))
  handle(IPC.emulatorInstall, (_e, version: string) => {
    if (typeof version !== 'string') throw new AppError('UNKNOWN', 'Invalid version')
    return installEmulator(version)
  })
  handle(IPC.emulatorRemove, () => removeEmulator())

  handle(IPC.openExternal, async (_e, url: string) => {
    if (!isSafeExternal(url)) throw new AppError('UNKNOWN', 'Refusing to open this link type')
    await shell.openExternal(url)
  })
  handle(IPC.clearCache, () => {
    clearAllCaches()
    clearCheckIndex()
  })
}
