import type {
  AuthStatus,
  AvailabilityProgress,
  AvailabilityResult,
  BrowsePage,
  BrowseQuery,
  ForumTopic,
  GameDetails,
  ReviewSort,
  ReviewsPage,
  Settings,
  SteamBuildInfo,
  SteamTag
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
