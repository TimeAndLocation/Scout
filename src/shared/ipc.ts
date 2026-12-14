import type {
  AuthStatus,
  AvailabilityProgress,
  AvailabilityResult,
  ArtColor,
  ArtKind,
  AvailabilitySummary,
  BrowsePage,
  BrowseQuery,
  BrowserBounds,
  DownloadEntry,
  DownloadRequest,
  EmulatorRelease,
  EmulatorStatus,
  FolderSize,
  ForumTopic,
  GameDetails,
  GameExecutable,
  GameNewsPage,
  InAppBrowserState,
  LibraryGame,
  ReviewFilter,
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
  steamNews: 'steam:news',
  steamArtColor: 'steam:art-color',

  availabilityCheckGame: 'availability:check-game',
  availabilityCheckTopic: 'availability:check-topic',
  availabilitySearchForums: 'availability:search-forums',
  availabilityCancel: 'availability:cancel',
  availabilityProgress: 'availability:progress',
  availabilityCached: 'availability:cached',

  authStatus: 'auth:status',
  authOpenLogin: 'auth:open-login',
  authLogout: 'auth:logout',

  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  settingsChanged: 'settings:changed',
  appNavigate: 'app:navigate',
  appInfo: 'app:info',

  downloadsList: 'downloads:list',
  downloadsStart: 'downloads:start',
  downloadsOpenBrowser: 'downloads:open-browser',
  downloadsOpenInBrowser: 'downloads:open-in-browser',
  downloadsCancel: 'downloads:cancel',
  downloadsPause: 'downloads:pause',
  downloadsResume: 'downloads:resume',
  downloadsRemove: 'downloads:remove',
  downloadsReveal: 'downloads:reveal',
  downloadsApplyEmulator: 'downloads:apply-emulator',
  downloadsRestoreEmulator: 'downloads:restore-emulator',
  downloadsChooseFolder: 'downloads:choose-folder',
  downloadsChanged: 'downloads:changed',

  browserState: 'browser:state',
  browserChanged: 'browser:changed',
  browserSetBounds: 'browser:set-bounds',
  browserSetVisible: 'browser:set-visible',
  browserNavigate: 'browser:navigate',
  browserOpenPart: 'browser:open-part',
  browserOpenExternal: 'browser:open-external',
  browserDownloadCurrent: 'browser:download-current',
  browserDismissPopup: 'browser:dismiss-popup',
  browserSetAdblock: 'browser:set-adblock',
  browserClose: 'browser:close',

  libraryList: 'library:list',
  libraryChanged: 'library:changed',
  libraryLaunch: 'library:launch',
  libraryStop: 'library:stop',
  libraryFavorite: 'library:favorite',
  libraryRemove: 'library:remove',
  libraryReveal: 'library:reveal',
  libraryExecutables: 'library:executables',
  librarySetExecutable: 'library:set-executable',
  libraryBrowseExecutable: 'library:browse-executable',
  libraryAddFolder: 'library:add-folder',
  libraryRefresh: 'library:refresh',
  librarySize: 'library:size',
  libraryRename: 'library:rename',
  libraryChooseArt: 'library:choose-art',
  libraryIconFromExe: 'library:icon-from-exe',
  libraryResetArt: 'library:reset-art',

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
  /** Windows 11 22H2 or later, where the Mica backdrop works. */
  supportsMica: boolean
  /** packaged is false when running from source, where Start with Windows is not offered. */
  appInfo(): Promise<{ packaged: boolean }>
  /** The main process asks for a page, e.g. after a notification click. Returns an unsubscribe function. */
  onNavigate(listener: (path: string) => void): () => void
  steam: {
    browse(query: BrowseQuery, start: number): Promise<BrowsePage>
    details(appId: number): Promise<GameDetails>
    tags(): Promise<SteamTag[]>
    buildInfo(appId: number): Promise<SteamBuildInfo>
    reviews(appId: number, sort: ReviewSort, cursor?: string | null, filter?: ReviewFilter): Promise<ReviewsPage>
    /** Announcements and updates, as the Steam library lists them. */
    news(appId: number, offset?: number): Promise<GameNewsPage>
    /** Main hue of a Steam image, or null for art with too little colour. Only Steam CDN URLs. */
    artColor(url: string): Promise<ArtColor | null>
  }
  availability: {
    checkGame(requestId: string, game: { appId: number; name: string }): Promise<AvailabilityResult>
    checkTopic(requestId: string, topic: { url: string; title?: string; appId?: number }): Promise<AvailabilityResult>
    searchForums(query: string): Promise<ForumTopic[]>
    cancel(requestId: string): Promise<void>
    /** Subscribe to progress events. Returns an unsubscribe function. */
    onProgress(listener: (progress: AvailabilityProgress) => void): () => void
    /** The last finished check per Steam app for the active provider. Reads a local file only. */
    cached(): Promise<Record<number, AvailabilitySummary>>
  }
  auth: {
    status(refresh?: boolean): Promise<AuthStatus>
    openLogin(): Promise<AuthStatus>
    logout(): Promise<AuthStatus>
  }
  settings: {
    get(): Promise<Settings>
    set(patch: Partial<Settings>): Promise<Settings>
    /** Subscribe to every settings change, including ones main makes itself (zoom shortcuts). Returns an unsubscribe function. */
    onChanged(listener: (settings: Settings) => void): () => void
  }
  downloads: {
    list(): Promise<DownloadEntry[]>
    /** Starts a direct download. Resolves with the new entry, or a 'browser' entry when the link was a web page. */
    start(request: DownloadRequest): Promise<DownloadEntry>
    /** Opens a download link in Scout's contained in-app browser so downloads started there are tracked. */
    openBrowser(request: DownloadRequest): Promise<InAppBrowserState>
    /** Opens an entry's next missing part in Scout's browser. Files downloaded there join the entry. */
    openInBrowser(id: string): Promise<InAppBrowserState>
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
  browser: {
    state(): Promise<InAppBrowserState>
    setBounds(bounds: BrowserBounds): Promise<void>
    setVisible(visible: boolean): Promise<void>
    navigate(action: 'back' | 'forward' | 'reload' | 'stop' | { url: string }): Promise<void>
    /** Loads part `index` of the multi-part upload the browser shows. */
    openPart(index: number): Promise<void>
    openExternal(): Promise<void>
    /** Starts a direct Scout download for the current URL when it is on a supported host. */
    downloadCurrent(): Promise<DownloadEntry>
    dismissPopup(): Promise<void>
    setAdblock(enabled: boolean): Promise<void>
    close(): Promise<void>
    onChanged(listener: (state: InAppBrowserState) => void): () => void
  }
  library: {
    list(): Promise<LibraryGame[]>
    /** Starts the game's executable from its folder. */
    launch(id: string): Promise<void>
    /** Stops the game process Scout started. */
    stop(id: string): Promise<void>
    setFavorite(id: string, favorite: boolean): Promise<LibraryGame>
    /** Removes the game. `deleteFiles` moves its folder to the Recycle Bin. */
    remove(id: string, deleteFiles: boolean): Promise<void>
    /** Shows the game folder in Explorer. */
    reveal(id: string): Promise<void>
    /** Every .exe in the game folder, best first. */
    executables(id: string): Promise<GameExecutable[]>
    setExecutable(id: string, path: string): Promise<LibraryGame>
    /** Shows a file picker in the game folder. Resolves with undefined when cancelled. */
    browseExecutable(id: string): Promise<LibraryGame | undefined>
    /** Shows a folder picker and adds the folder as a game. */
    addFolder(): Promise<LibraryGame | undefined>
    /** Fetches artwork for every game again. */
    refresh(): Promise<LibraryGame[]>
    /** Disk space the game folder takes. Cached for a day. */
    size(id: string): Promise<FolderSize>
    /** Renames the game. An empty name goes back to the one Scout found. */
    rename(id: string, name: string): Promise<LibraryGame>
    /** Shows an image picker and uses the file for that artwork. Resolves with undefined when cancelled. */
    chooseArt(id: string, kind: ArtKind): Promise<LibraryGame | undefined>
    /** Uses the icon of the game's executable as its list icon. */
    iconFromExe(id: string): Promise<LibraryGame>
    /** Drops the picked image, going back to Steam's art. */
    resetArt(id: string, kind: ArtKind): Promise<LibraryGame>
    /** Subscribe to library changes. Returns an unsubscribe function. */
    onChanged(listener: (games: LibraryGame[]) => void): () => void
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
