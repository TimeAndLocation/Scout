// Domain types shared by main, preload and renderer.
// Keep this file free of runtime imports so every process can use it.

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type ThemePreference = 'dark' | 'light' | 'system'

export interface Settings {
  theme: ThemePreference
  /** Steam store country code, controls prices and regional availability. */
  region: string
  /**
   * When true the availability checker returns generated sample data instead of
   * hitting cs.rin.ru. Flip the default to false once the real provider ships.
   */
  useMockAvailability: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  region: 'us',
  useMockAvailability: true
}

// ---------------------------------------------------------------------------
// Steam
// ---------------------------------------------------------------------------

export interface Platforms {
  windows: boolean
  mac: boolean
  linux: boolean
}

export interface PriceInfo {
  /** Formatted final price, e.g. "$19.99" or "Free". */
  final: string
  /** Formatted price before discount, only present when discounted. */
  original?: string
  discountPercent?: number
  isFree?: boolean
}

export type ReviewTone = 'positive' | 'mixed' | 'negative' | 'none'

export interface ReviewSummary {
  label: string
  percent?: number
  count?: number
  tone: ReviewTone
}

/** Lightweight game record used in the browse grid. */
export interface GameSummary {
  appId: number
  name: string
  /** 460x215 header capsule, always available. */
  headerImage: string
  releaseDate?: string
  price?: PriceInfo
  review?: ReviewSummary
  platforms: Platforms
  tagIds: number[]
}

export type SortOption =
  | 'relevance'
  | 'top-sellers'
  | 'reviews'
  | 'release-new'
  | 'name'
  | 'price-asc'
  | 'price-desc'

export type PriceFilter = 'any' | 'free' | 'under-5' | 'under-10' | 'under-20' | 'under-40'

export interface BrowseQuery {
  term: string
  sort: SortOption
  tagIds: number[]
  price: PriceFilter
  onSale: boolean
}

export interface BrowsePage {
  items: GameSummary[]
  total: number
  start: number
  /** Offset for the next page, or null when exhausted. */
  nextStart: number | null
}

export interface SteamTag {
  id: number
  name: string
}

export interface Screenshot {
  thumb: string
  full: string
}

export interface GameDetails {
  appId: number
  name: string
  type: string
  shortDescription: string
  /** Steam's "About this game" HTML. Sanitize before rendering. */
  aboutHtml: string
  headerImage: string
  /** Wide key art for the page banner (library hero or store background). */
  heroImage?: string
  developers: string[]
  publishers: string[]
  releaseDate: { comingSoon: boolean; date: string }
  genres: string[]
  categories: string[]
  price?: PriceInfo
  isFree: boolean
  metacritic?: { score: number; url?: string }
  recommendations?: number
  platforms: Platforms
  screenshots: Screenshot[]
  website?: string
  requirements: { minimum?: string; recommended?: string }
  supportedLanguagesHtml?: string
  review?: ReviewSummary
  storeUrl: string
}

export interface SteamBranch {
  name: string
  buildId: string
  updatedAt?: number
  description?: string
  passwordRequired?: boolean
}

export interface PatchNote {
  title: string
  url: string
  /** Unix ms */
  date: number
}

/** Reference data used to work out which version a forum build is. */
export interface SteamBuildInfo {
  appId: number
  publicBuildId?: string
  /** Unix ms of the last public build update. */
  publicUpdatedAt?: number
  branches: SteamBranch[]
  patchNotes: PatchNote[]
  sources: string[]
}

// ---------------------------------------------------------------------------
// Availability (cs.rin.ru)
// ---------------------------------------------------------------------------

export interface ForumTopic {
  /** Stable id, phpBB topic id (`t=`) when known. */
  id: string
  title: string
  url: string
  forumName?: string
  author?: string
  replies?: number
  views?: number
  /** ISO string or human text as shown on the forum. */
  lastPostAt?: string
  /** Steam app id if the topic links to a store page. */
  appId?: number
}

export type LinkKind = 'filehost' | 'torrent' | 'magnet' | 'direct' | 'other'

export interface DownloadLink {
  label: string
  url: string
  host?: string
  kind: LinkKind
  size?: string
  /** Free text such as "password: cs.rin.ru" or "part 1/3". */
  note?: string
}

export type BuildMatchStatus = 'latest' | 'likely-latest' | 'older' | 'newer' | 'branch' | 'unknown'

export interface BuildMatch {
  status: BuildMatchStatus
  /** Human-readable explanation, shown under the badge. */
  detail: string
  branch?: string
}

export interface BuildCandidate {
  id: string
  /** Display label, e.g. "v1.4.2 · Build 18234411" or the post's heading. */
  label: string
  version?: string
  /** Steam build id if the post mentions one. */
  buildId?: string
  /** ISO date the build was posted. */
  postedAt?: string
  /** e.g. "Clean Steam files", "Goldberg emu", "Repack" */
  flavor?: string
  notes?: string
  sourcePostUrl?: string
  links: DownloadLink[]
  /** Filled in by the main process after the provider returns. */
  match?: BuildMatch
}

export type AvailabilityStatus = 'found' | 'not-found' | 'login-required' | 'error'

export interface AvailabilityResult {
  status: AvailabilityStatus
  /** Provider id, e.g. "csrin" or "mock". */
  provider: string
  mock: boolean
  /** The topic the builds came from. */
  topic?: ForumTopic
  /** Other topics that looked relevant, so the user can pick one manually. */
  otherTopics: ForumTopic[]
  builds: BuildCandidate[]
  message?: string
  buildInfo?: SteamBuildInfo
  /** Unix ms */
  checkedAt: number
}

export interface AvailabilityProgress {
  requestId: string
  stage: string
  detail?: string
}

export type AuthState = 'unknown' | 'signed-in' | 'signed-out' | 'error'

export interface AuthStatus {
  state: AuthState
  username?: string
  message?: string
  checkedAt?: number
}
