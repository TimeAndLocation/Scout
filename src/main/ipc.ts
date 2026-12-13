import { BrowserWindow, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { AppError, IPC, type IpcResult } from '@shared/ipc'
import type { BrowseQuery, DownloadRequest, ReviewSort, Settings } from '@shared/types'
import * as availability from './availability/service'
import { getAuthStatus, logout, openLoginWindow } from './availability/csrin/client'
import { clearAllCaches } from './services/cache'
import { emulatorStatus, installEmulator, latestRelease, removeEmulator } from './downloads/emulator'
import {
  applyToDownload,
  cancelDownload,
  chooseDownloadFolder,
  listDownloads,
  pauseDownload,
  removeDownload,
  resumeDownload,
  restoreDownload,
  revealDownload,
  startDownload
} from './downloads/manager'
import { openTorrent, torrentClients } from './downloads/torrent'
import { getSettings, updateSettings } from './services/settings'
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
function settingsPatch(raw: Partial<Settings>): Partial<Settings> {
  const patch: Partial<Settings> = {}
  if (!raw || typeof raw !== 'object') return patch
  if (raw.theme === 'dark' || raw.theme === 'light' || raw.theme === 'system') patch.theme = raw.theme
  if (typeof raw.region === 'string' && /^[a-z]{2}$/.test(raw.region)) patch.region = raw.region
  if (typeof raw.showAdultContent === 'boolean') patch.showAdultContent = raw.showAdultContent
  if (typeof raw.useMockAvailability === 'boolean') patch.useMockAvailability = raw.useMockAvailability
  if (typeof raw.torrentClient === 'string' && /^[a-z]{2,20}$/.test(raw.torrentClient)) patch.torrentClient = raw.torrentClient
  if (typeof raw.deleteArchives === 'boolean') patch.deleteArchives = raw.deleteArchives
  if (raw.autoEmulator === false) patch.autoEmulator = false
  return patch
}

const id = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[a-z0-9]{4,40}$/.test(value)) throw new AppError('UNKNOWN', 'Invalid download id')
  return value
}

export function registerIpc(): void {
  handle(IPC.steamBrowse, (_e, query: BrowseQuery, start: number) => steam.browse(query, start))
  handle(IPC.steamDetails, (_e, appId: number) => steam.details(appId))
  handle(IPC.steamTags, () => steam.tags())
  handle(IPC.steamBuildInfo, (_e, appId: number) => getBuildInfo(appId))
  handle(IPC.steamReviews, (_e, appId: number, sort: ReviewSort, cursor?: string | null) =>
    getReviews(appId, sort, cursor)
  )

  handle(IPC.availabilityCheckGame, (e, requestId: string, game: { appId: number; name: string }) =>
    availability.checkGame(requestId, game, e.sender)
  )
  handle(IPC.availabilityCheckTopic, (e, requestId: string, topic: { url: string; title?: string; appId?: number }) =>
    availability.checkTopic(requestId, topic, e.sender)
  )
  handle(IPC.availabilitySearchForums, (_e, query: string) => availability.searchForums(query))
  handle(IPC.availabilityCancel, (_e, requestId: string) => availability.cancel(requestId))

  handle(IPC.authStatus, (_e, refresh?: boolean) => getAuthStatus(refresh))
  handle(IPC.authOpenLogin, (e) => openLoginWindow(BrowserWindow.fromWebContents(e.sender) ?? undefined))
  handle(IPC.authLogout, () => logout())

  handle(IPC.settingsGet, () => getSettings())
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
  handle(IPC.downloadsCancel, (_e, value: string) => cancelDownload(id(value)))
  handle(IPC.downloadsPause, (_e, value: string) => pauseDownload(id(value)))
  handle(IPC.downloadsResume, (_e, value: string) => resumeDownload(id(value)))
  handle(IPC.downloadsRemove, (_e, value: string) => removeDownload(id(value)))
  handle(IPC.downloadsReveal, (_e, value: string) => revealDownload(id(value)))
  handle(IPC.downloadsApplyEmulator, (_e, value: string) => applyToDownload(id(value)))
  handle(IPC.downloadsRestoreEmulator, (_e, value: string) => restoreDownload(id(value)))
  handle(IPC.downloadsChooseFolder, (e) => chooseDownloadFolder(BrowserWindow.fromWebContents(e.sender) ?? undefined))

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
  handle(IPC.clearCache, () => clearAllCaches())
}
