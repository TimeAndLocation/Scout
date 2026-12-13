import type {
  AuthStatus,
  AvailabilityProgress,
  AvailabilityResult,
  BrowsePage,
  BrowseQuery,
  DownloadEntry,
  DownloadRequest,
  EmulatorRelease,
  EmulatorStatus,
  ForumTopic,
  GameDetails,
  ReviewSort,
  ReviewsPage,
  Settings,
  SteamBuildInfo,
  SteamTag,
  TorrentClient
} from './types'

/** Every IPC channel name lives here so main and preload never drift. */
export const IPC = {
  steamBrowse: 'steam:browse',
  steamDetails: 'steam:details',
  steamTags: 'steam:tags',
  steamBuildInfo: 'steam:build-info',
  steamReviews: 'steam:reviews',

  availabilityCheckGame: 'availability:check-game',
  availabilityCheckTopic: 'availability:check-topic',
  availabilitySearchForums: 'availability:search-forums',
  availabilityCancel: 'availability:cancel',
  availabilityProgress: 'availability:progress',

  authStatus: 'auth:status',
  authOpenLogin: 'auth:open-login',
  authLogout: 'auth:logout',

  settingsGet: 'settings:get',
  settingsSet: 'settings:set',

  downloadsList: 'downloads:list',
  downloadsStart: 'downloads:start',
  downloadsCancel: 'downloads:cancel',
  downloadsPause: 'downloads:pause',
  downloadsResume: 'downloads:resume',
  downloadsRemove: 'downloads:remove',
  downloadsReveal: 'downloads:reveal',
  downloadsApplyEmulator: 'downloads:apply-emulator',
  downloadsRestoreEmulator: 'downloads:restore-emulator',
  downloadsChooseFolder: 'downloads:choose-folder',
  downloadsChanged: 'downloads:changed',

  torrentClients: 'torrent:clients',
  torrentOpen: 'torrent:open',

  emulatorStatus: 'emulator:status',
  emulatorLatest: 'emulator:latest',
  emulatorInstall: 'emulator:install',
  emulatorRemove: 'emulator:remove',

  openExternal: 'shell:open-external',
  clearCache: 'app:clear-cache'
} as const

export type ErrorCode =
  | 'NETWORK'
  | 'HTTP'
  | 'NOT_FOUND'
  | 'NOT_IMPLEMENTED'
  | 'LOGIN_REQUIRED'
  | 'CANCELLED'
  | 'PARSE'
  /** An antivirus blocked or removed a file. */
  | 'BLOCKED'
  | 'UNKNOWN'

export interface SerializedError {
  code: ErrorCode
  message: string
}

/** Handlers return this envelope so errors cross IPC with a code intact. */
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: SerializedError }

/** The API exposed on `window.api` by the preload script. */
export interface AppApi {
  platform: string
  steam: {
    browse(query: BrowseQuery, start: number): Promise<BrowsePage>
    details(appId: number): Promise<GameDetails>
    tags(): Promise<SteamTag[]>
    buildInfo(appId: number): Promise<SteamBuildInfo>
    reviews(appId: number, sort: ReviewSort, cursor?: string | null): Promise<ReviewsPage>
  }
  availability: {
    checkGame(requestId: string, game: { appId: number; name: string }): Promise<AvailabilityResult>
    checkTopic(requestId: string, topic: { url: string; title?: string; appId?: number }): Promise<AvailabilityResult>
    searchForums(query: string): Promise<ForumTopic[]>
    cancel(requestId: string): Promise<void>
    /** Subscribe to progress events. Returns an unsubscribe function. */
    onProgress(listener: (progress: AvailabilityProgress) => void): () => void
  }
  auth: {
    status(refresh?: boolean): Promise<AuthStatus>
    openLogin(): Promise<AuthStatus>
    logout(): Promise<AuthStatus>
  }
  settings: {
    get(): Promise<Settings>
    set(patch: Partial<Settings>): Promise<Settings>
  }
  downloads: {
    list(): Promise<DownloadEntry[]>
    /** Starts a direct download. Resolves with the new entry, or a 'browser' entry when the link was a web page. */
    start(request: DownloadRequest): Promise<DownloadEntry>
    /** Stops the download and deletes its partial file and finished parts. */
    cancel(id: string): Promise<void>
    /** Stops the download and keeps the partial file. */
    pause(id: string): Promise<void>
    /** Continues a paused or failed download from where it stopped. */
    resume(id: string): Promise<void>
    remove(id: string): Promise<void>
    /** Reveals the file or folder in Explorer. Never opens it. */
    reveal(id: string): Promise<void>
    applyEmulator(id: string): Promise<DownloadEntry>
    restoreEmulator(id: string): Promise<DownloadEntry>
    /** Shows a folder picker and saves the choice. Resolves with the folder, or undefined when cancelled. */
    chooseFolder(): Promise<string | undefined>
    /** Subscribe to list changes. Returns an unsubscribe function. */
    onChanged(listener: (entries: DownloadEntry[]) => void): () => void
  }
  torrent: {
    clients(refresh?: boolean): Promise<TorrentClient[]>
    /** Opens a magnet or .torrent link. `client` is a client id or 'system'. */
    open(url: string, client: string): Promise<'client' | 'browser'>
  }
  emulator: {
    status(): Promise<EmulatorStatus>
    /** Latest gbe_fork release from GitHub. */
    latest(): Promise<EmulatorRelease>
    /** Installs the given release (after the user agreed), then turns the setting on. */
    install(version: string): Promise<EmulatorStatus>
    remove(): Promise<EmulatorStatus>
  }
  openExternal(url: string): Promise<void>
  clearCache(): Promise<void>
}

export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'AppError'
  }
}
