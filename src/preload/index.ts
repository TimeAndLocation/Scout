import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type AppApi, type IpcResult } from '@shared/ipc'
import type { AvailabilityProgress, DownloadEntry, InAppBrowserState, LibraryGame, Settings } from '@shared/types'

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = (await ipcRenderer.invoke(channel, ...args)) as IpcResult<T>
  if (res.ok) return res.data
  // Only `message` survives contextBridge, so the code rides along as a prefix.
  // The renderer parses it back out with errorInfo() in lib/api.ts.
  throw new Error(`[${res.error.code}] ${res.error.message}`)
}

const api: AppApi = {
  platform: process.platform,
  supportsMica: process.platform === 'win32' && Number(process.getSystemVersion().split('.')[2]) >= 22621,
  appInfo: () => invoke(IPC.appInfo),
  onNavigate: (listener) => {
    const wrapped = (_e: Electron.IpcRendererEvent, path: string): void => {
      if (typeof path === 'string' && path.startsWith('/')) listener(path)
    }
    ipcRenderer.on(IPC.appNavigate, wrapped)
    return () => ipcRenderer.removeListener(IPC.appNavigate, wrapped)
  },
  steam: {
    browse: (query, start) => invoke(IPC.steamBrowse, query, start),
    details: (appId) => invoke(IPC.steamDetails, appId),
    tags: () => invoke(IPC.steamTags),
    buildInfo: (appId) => invoke(IPC.steamBuildInfo, appId),
    reviews: (appId, sort, cursor, filter) => invoke(IPC.steamReviews, appId, sort, cursor, filter),
    news: (appId, offset) => invoke(IPC.steamNews, appId, offset),
    artColor: (url) => invoke(IPC.steamArtColor, url)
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
    },
    cached: () => invoke(IPC.availabilityCached)
  },
  auth: {
    status: (refresh) => invoke(IPC.authStatus, refresh),
    openLogin: () => invoke(IPC.authOpenLogin),
    logout: () => invoke(IPC.authLogout)
  },
  settings: {
    get: () => invoke(IPC.settingsGet),
    set: (patch) => invoke(IPC.settingsSet, patch),
    onChanged: (listener) => {
      const wrapped = (_e: Electron.IpcRendererEvent, settings: Settings): void => listener(settings)
      ipcRenderer.on(IPC.settingsChanged, wrapped)
      return () => ipcRenderer.removeListener(IPC.settingsChanged, wrapped)
    }
  },
  downloads: {
    list: () => invoke(IPC.downloadsList),
    start: (request) => invoke(IPC.downloadsStart, request),
    openBrowser: (request) => invoke(IPC.downloadsOpenBrowser, request),
    openInBrowser: (id) => invoke(IPC.downloadsOpenInBrowser, id),
    cancel: (id) => invoke(IPC.downloadsCancel, id),
    pause: (id) => invoke(IPC.downloadsPause, id),
    resume: (id) => invoke(IPC.downloadsResume, id),
    remove: (id) => invoke(IPC.downloadsRemove, id),
    reveal: (id) => invoke(IPC.downloadsReveal, id),
    applyEmulator: (id) => invoke(IPC.downloadsApplyEmulator, id),
    restoreEmulator: (id) => invoke(IPC.downloadsRestoreEmulator, id),
    chooseFolder: () => invoke(IPC.downloadsChooseFolder),
    onChanged: (listener) => {
      const wrapped = (_e: Electron.IpcRendererEvent, entries: DownloadEntry[]): void => listener(entries)
      ipcRenderer.on(IPC.downloadsChanged, wrapped)
      return () => ipcRenderer.removeListener(IPC.downloadsChanged, wrapped)
    }
  },
  browser: {
    state: () => invoke(IPC.browserState),
    setBounds: (bounds) => invoke(IPC.browserSetBounds, bounds),
    setVisible: (visible) => invoke(IPC.browserSetVisible, visible),
    navigate: (action) => invoke(IPC.browserNavigate, action),
    openPart: (index) => invoke(IPC.browserOpenPart, index),
    openExternal: () => invoke(IPC.browserOpenExternal),
    downloadCurrent: () => invoke(IPC.browserDownloadCurrent),
    dismissPopup: () => invoke(IPC.browserDismissPopup),
    setAdblock: (enabled) => invoke(IPC.browserSetAdblock, enabled),
    close: () => invoke(IPC.browserClose),
    onChanged: (listener) => {
      const wrapped = (_e: Electron.IpcRendererEvent, state: InAppBrowserState): void => listener(state)
      ipcRenderer.on(IPC.browserChanged, wrapped)
      return () => ipcRenderer.removeListener(IPC.browserChanged, wrapped)
    }
  },
  library: {
    list: () => invoke(IPC.libraryList),
    launch: (id) => invoke(IPC.libraryLaunch, id),
    stop: (id) => invoke(IPC.libraryStop, id),
    setFavorite: (id, favorite) => invoke(IPC.libraryFavorite, id, favorite),
    remove: (id, deleteFiles) => invoke(IPC.libraryRemove, id, deleteFiles),
    reveal: (id) => invoke(IPC.libraryReveal, id),
    executables: (id) => invoke(IPC.libraryExecutables, id),
    setExecutable: (id, path) => invoke(IPC.librarySetExecutable, id, path),
    browseExecutable: (id) => invoke(IPC.libraryBrowseExecutable, id),
    addFolder: () => invoke(IPC.libraryAddFolder),
    refresh: () => invoke(IPC.libraryRefresh),
    size: (id) => invoke(IPC.librarySize, id),
    rename: (id, name) => invoke(IPC.libraryRename, id, name),
    chooseArt: (id, kind) => invoke(IPC.libraryChooseArt, id, kind),
    iconFromExe: (id) => invoke(IPC.libraryIconFromExe, id),
    resetArt: (id, kind) => invoke(IPC.libraryResetArt, id, kind),
    onChanged: (listener) => {
      const wrapped = (_e: Electron.IpcRendererEvent, games: LibraryGame[]): void => listener(games)
      ipcRenderer.on(IPC.libraryChanged, wrapped)
      return () => ipcRenderer.removeListener(IPC.libraryChanged, wrapped)
    }
  },
  torrent: {
    clients: (refresh) => invoke(IPC.torrentClients, refresh),
    open: (url, client) => invoke(IPC.torrentOpen, url, client)
  },
  emulator: {
    status: () => invoke(IPC.emulatorStatus),
    latest: () => invoke(IPC.emulatorLatest),
    install: (version) => invoke(IPC.emulatorInstall, version),
    remove: () => invoke(IPC.emulatorRemove)
  },
  openExternal: (url) => invoke(IPC.openExternal, url),
  clearCache: () => invoke(IPC.clearCache)
}

contextBridge.exposeInMainWorld('api', api)
