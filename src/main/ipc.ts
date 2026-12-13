import { BrowserWindow, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { AppError, IPC, type IpcResult } from '@shared/ipc'
import type { BrowseQuery, ReviewSort, Settings } from '@shared/types'
import * as availability from './availability/service'
import { getAuthStatus, logout, openLoginWindow } from './availability/csrin/client'
import { clearAllCaches } from './services/cache'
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
  return /^(https?|magnet|steam):/i.test(url)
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
  handle(IPC.settingsSet, (_e, patch: Partial<Settings>) => {
    const next = updateSettings(patch)
    if (patch.region) clearAllCaches()
    return next
  })

  handle(IPC.openExternal, async (_e, url: string) => {
    if (!isSafeExternal(url)) throw new AppError('UNKNOWN', 'Refusing to open this link type')
    await shell.openExternal(url)
  })
  handle(IPC.clearCache, () => clearAllCaches())
}
