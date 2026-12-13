import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type AppApi, type IpcResult } from '@shared/ipc'
import type { AvailabilityProgress } from '@shared/types'

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = (await ipcRenderer.invoke(channel, ...args)) as IpcResult<T>
  if (res.ok) return res.data
  // Only `message` survives contextBridge, so the code rides along as a prefix.
  // The renderer parses it back out with errorInfo() in lib/api.ts.
  throw new Error(`[${res.error.code}] ${res.error.message}`)
}

const api: AppApi = {
  platform: process.platform,
  steam: {
    browse: (query, start) => invoke(IPC.steamBrowse, query, start),
    details: (appId) => invoke(IPC.steamDetails, appId),
    tags: () => invoke(IPC.steamTags),
    buildInfo: (appId) => invoke(IPC.steamBuildInfo, appId),
    reviews: (appId, sort, cursor) => invoke(IPC.steamReviews, appId, sort, cursor)
  },
  availability: {
    checkGame: (requestId, game) => invoke(IPC.availabilityCheckGame, requestId, game),
    checkTopic: (requestId, topic) => invoke(IPC.availabilityCheckTopic, requestId, topic),
    searchForums: (query) => invoke(IPC.availabilitySearchForums, query),
    cancel: (requestId) => invoke(IPC.availabilityCancel, requestId),
    onProgress: (listener) => {
      const wrapped = (_e: Electron.IpcRendererEvent, progress: AvailabilityProgress): void => listener(progress)
      ipcRenderer.on(IPC.availabilityProgress, wrapped)
      return () => ipcRenderer.removeListener(IPC.availabilityProgress, wrapped)
    }
  },
  auth: {
    status: (refresh) => invoke(IPC.authStatus, refresh),
    openLogin: () => invoke(IPC.authOpenLogin),
    logout: () => invoke(IPC.authLogout)
  },
  settings: {
    get: () => invoke(IPC.settingsGet),
    set: (patch) => invoke(IPC.settingsSet, patch)
  },
  openExternal: (url) => invoke(IPC.openExternal, url),
  clearCache: () => invoke(IPC.clearCache)
}

contextBridge.exposeInMainWorld('api', api)
