// Domain types shared by main, preload and renderer.
// Keep this file free of runtime imports so every process can use it.

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type ThemePreference = 'dark' | 'light' | 'system'

/** Accent colour presets. Values live in shared/theme.ts. */
export type AccentName = 'amber' | 'rose' | 'violet' | 'blue' | 'teal' | 'lime'

/** Tint of the greys: warm graphite, cool slate, or no tint. */
export type ToneName = 'warm' | 'cool' | 'neutral'

/** Zoom steps for the whole window, smallest first. 1 is the default. */
export const UI_SCALES = [0.8, 0.9, 1, 1.1, 1.25] as const
export type UiScale = (typeof UI_SCALES)[number]

/** Column width of the Store grid. */
export type CardSize = 'small' | 'medium' | 'large'

/** 'system' follows the Windows animation setting. */
export type MotionPreference = 'system' | 'reduce' | 'full'

/** The page Scout opens on. 'last' reopens the page that was open when Scout closed. */
export type StartPage = 'store' | 'library' | 'downloads' | 'forums' | 'last'

/** 'ask', 'system', or the id of a detected client such as 'qbittorrent'. */
export type TorrentClientChoice = string

export interface Settings {
  /** Absolute folder Scout downloads into. Filled with Downloads\Scout on first load. */
  downloadFolder: string
  torrentClient: TorrentClientChoice
  /** Apply gbe_fork to "Clean Steam files" downloads. Only true while gbe_fork is installed. */
  autoEmulator: boolean
  /** True once the user ticks "Don't show this again" on the startup emulator notice. */
  hideEmulatorNotice: boolean
  /** Delete downloaded archives once they extracted successfully. */
  deleteArchives: boolean
  /** Windows notification when a download is ready, while Scout is not in front. */
  notifyFinished: boolean
  /** Windows notification when a download fails or needs the browser. */
  notifyFailed: boolean
  /** Notifications play the system sound. */
  alertSound: boolean
  /** Downloads that transfer at the same time; the rest wait their turn. 0 means no limit. */
  maxDownloads: MaxDownloads
  /** Closing the window keeps Scout running in the notification area. */
  closeToTray: boolean
  /** Open Scout when Windows starts. With closeToTray, it opens in the tray. */
  startWithWindows: boolean
  /** Set once the "still running in the tray" notice was shown. */
  trayHintShown: boolean
  theme: ThemePreference
  accent: AccentName
  tone: ToneName
  /** Dark theme only: true black window and content backgrounds, for OLED screens. */
  pureBlack: boolean
  /** Brighter text and stronger borders, in both themes. */
  highContrast: boolean
  /** Recolour a game's page with the main hue of its header art. */
  gameTint: boolean
  /** Windows 11 Mica backdrop behind the sidebar and title bar. */
  mica: boolean
  /** Zoom factor of the whole window, one of UI_SCALES. */
  uiScale: UiScale
  cardSize: CardSize
  /** Details left off Store cards. */
  cardHidden: CardField[]
  /** Leave games already in the library out of the Store. */
  hideOwned: boolean
  /** Tighter rows in Downloads, the Library list and Forum search. */
  compactRows: boolean
  motion: MotionPreference
  startPage: StartPage
  /** Sidebar order. Items missing here take their default place. */
  navOrder: NavItem[]
  /** Sidebar items left out. Settings is always shown. */
  navHidden: NavItem[]
  /** Sidebar shows icons only. */
  sidebarCollapsed: boolean
  /** Store searches saved by name, newest last. */
  savedFilters: SavedFilter[]
  /** List saved filters in the sidebar under Store. */
  savedInSidebar: boolean
  /** Steam store country code, controls which games are listed. */
  region: string
  /**
   * Steam hides games tagged "Adult Only Sexual Content" or "Frequent Nudity
   * or Sexual Content" from signed-out visitors. True lifts that filter.
   */
  showAdultContent: boolean
  /**
   * When true the availability checker returns generated sample data instead of
   * hitting cs.rin.ru.
   */
  useMockAvailability: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  downloadFolder: '',
  torrentClient: 'ask',
  autoEmulator: false,
  hideEmulatorNotice: false,
  deleteArchives: true,
  notifyFinished: true,
  notifyFailed: true,
  alertSound: true,
  maxDownloads: 0,
  closeToTray: false,
  startWithWindows: false,
  trayHintShown: false,
  theme: 'dark',
  accent: 'amber',
  tone: 'warm',
  pureBlack: false,
  highContrast: false,
  gameTint: true,
  mica: false,
  uiScale: 1,
  cardSize: 'medium',
  cardHidden: [],
  hideOwned: false,
  compactRows: false,
  motion: 'system',
  startPage: 'store',
  navOrder: ['store', 'library', 'forums', 'downloads', 'browser', 'settings'],
  navHidden: [],
  sidebarCollapsed: false,
  savedFilters: [],
  savedInSidebar: true,
  region: 'us',
  showAdultContent: false,
  useMockAvailability: false
}

// ---------------------------------------------------------------------------
// Steam
// ---------------------------------------------------------------------------

/** The main colour of a game's art, as OKLCH hue (degrees) and chroma. */
export interface ArtColor {
  h: number
  c: number
}

export interface Platforms {
  windows: boolean
  mac: boolean
  linux: boolean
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

export const MAX_DOWNLOADS = [0, 1, 2, 3, 5] as const
export type MaxDownloads = (typeof MAX_DOWNLOADS)[number]

/** Optional details on a Store card. */
export const CARD_FIELDS = ['year', 'reviews', 'check', 'tags', 'owned'] as const
export type CardField = (typeof CARD_FIELDS)[number]

export const SORT_OPTIONS: readonly SortOption[] = ['relevance', 'top-sellers', 'reviews', 'release-new', 'name']

/** Sidebar entries, in their default order. */
export const NAV_ITEMS = ['store', 'library', 'forums', 'downloads', 'browser', 'settings'] as const
export type NavItem = (typeof NAV_ITEMS)[number]

export interface SavedFilter {
  id: string
  name: string
  query: BrowseQuery
}

export interface BrowseQuery {
  term: string
  sort: SortOption
  tagIds: number[]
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

export type ReviewSort = 'helpful' | 'recent'

/** Which reviews to list: every review, only recommendations, or only the others. */
export type ReviewFilter = 'all' | 'positive' | 'negative'

export interface SteamReview {
  id: string
  recommended: boolean
  author: string
  authorUrl?: string
  avatar?: string
  /** e.g. 138.5 */
  hoursOnRecord?: number
  /** Date as Steam prints it, e.g. "August 20, 2023". */
  postedAt?: string
  /** Review body HTML from Steam. Sanitize before rendering. */
  html: string
  helpful?: number
  funny?: number
  url?: string
}

export interface ReviewsPage {
  reviews: SteamReview[]
  /** Opaque cursor for the next page, or null at the end. */
  next: string | null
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
  hostWarning?: boolean
  /** Free text such as "password: cs.rin.ru" or "part 1/3". */
  note?: string
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------

/** What the renderer asks the main process to download. Main re-validates all of it. */
export interface DownloadRequest {
  game: string
  /** The build's short label, e.g. "v1.4.2" or "Build 18234411". */
  version: string
  appId?: number
  flavor?: string
  /** All links of one upload. Main picks every part of the chosen mirror. */
  links: DownloadLink[]
  /** Index into `links` of the link the user clicked. */
  selected: number
  /** Post notes, used only to find an archive password. */
  notes?: string
  /** Archive passwords the post names, in order. cs.rin.ru is always tried after them. */
  passwords?: string[]
}

export type DownloadStatus =
  | 'queued'
  | 'downloading'
  /** Stopped by the user or by Scout closing. The partial file is kept for Resume. */
  | 'paused'
  | 'extracting'
  | 'patching'
  | 'finished'
  | 'failed'
  | 'cancelled'
  /** The link turned out to be a web page and was opened in the browser. */
  | 'browser'

export interface PatchedDll {
  /** Paths relative to the extracted folder, with forward slashes. */
  dll: string
  backup: string
  arch: 'x64' | 'x86'
  appIdFile: string
  /** False when the archive already had a steam_settings/steam_appid.txt. */
  wroteAppId: boolean
  /** True when Scout created the steam_settings folder. */
  createdSettings: boolean
  interfacesFile?: string
  /** True when Scout wrote steam_settings/steam_interfaces.txt from the original DLL. */
  wroteInterfaces?: boolean
  /** How many interface versions were found in the original DLL. */
  interfaces?: number
}

export interface EmulatorRecord {
  state: 'applied' | 'restored' | 'failed' | 'skipped'
  version?: string
  at: number
  files: PatchedDll[]
  message?: string
}

/** Where the current part stopped, so it can continue with a Range request. */
export interface DownloadResume {
  /** 0-based part index. */
  part: number
  /** File name. The partial data is in `<name>.download`. */
  name: string
  etag?: string
  lastModified?: string
  total?: number
}

/** A file URL a host link resolved to. Kept so Resume can reuse it until it stops working. */
export interface ResolvedTarget {
  url: string
  /** Fetch with the hosts browser session (cookies and user agent of the page Scout loaded). */
  hostsSession?: boolean
  /** Short description, e.g. "pixeldrain mirror" or "filecrypt, gofile mirror". */
  via: string
  at: number
}

/** One file of a download: a direct URL, or a supported file-host link that Scout resolves first. */
export interface DownloadSource {
  /** The link to download or resolve. */
  url: string
  /** Other links for the same file, tried in order when `url` cannot be resolved (filecrypt rows, privatebin mirrors). */
  alternatives?: string[]
  /** When `url` holds several files (a gofile folder, a pixeldrain list), the one this part is. */
  pick?: string
  /** File name, exact size and published checksums, when the host gave them. */
  name?: string
  size?: number
  sha256?: string
  md5?: string
  resolved?: ResolvedTarget
  /** The downloaded file, relative to `root`, once this part is complete. */
  file?: string
  /** The link is a web page: this part is downloaded by clicking through it in Scout's browser. */
  browser?: boolean
  /** Bytes so far while Scout's browser downloads this part. */
  capturing?: { received: number; total?: number }
}

export interface DownloadEntry {
  id: string
  game: string
  version: string
  appId?: number
  flavor?: string
  /** URL of the link the user picked, so the build table can show it is in Downloads. */
  sourceUrl: string
  /** Every part, in order. A filecrypt container grows into several parts once resolved. */
  sources: DownloadSource[]
  /** Short stage while Scout resolves a file host, e.g. "Waiting for vikingfile". */
  stage?: string
  /** What was checked after download, e.g. "SHA-256 matches pixeldrain". */
  verified?: string
  /** Passwords named in the post, tried in order before cs.rin.ru. */
  postPasswords?: string[]
  /** Older entries stored a single post password. Read only. */
  postPassword?: string
  /** The password that opened an encrypted archive. */
  password?: string
  resume?: DownloadResume
  /** Bytes of the parts already complete. */
  doneBytes?: number
  /** Set while waiting to retry after a network error. */
  retry?: { attempt: number; of: number; at: number }
  /** Folder being extracted into, so an interrupted extraction can be cleaned up. */
  extractingFolder?: string
  /** True when the archives were deleted after extracting. */
  archivesDeleted?: boolean
  createdAt: number
  finishedAt?: number
  /** When the download was last paused. */
  pausedAt?: number
  status: DownloadStatus
  /** Bytes received across all parts. */
  received: number
  /** Total bytes when every part reported a size. */
  total?: number
  /** Bytes per second, 0 when idle. */
  speed: number
  /** 1-based index of the part being downloaded. */
  part: number
  parts: number
  /** Progress of the current part, for multi-part sets. */
  partReceived?: number
  partTotal?: number
  /** Extraction progress 0-100 while extracting. */
  extractPercent?: number
  /** Download folder this entry was saved in. */
  root: string
  /** Subfolder of `root` that holds the parts of a multi-part set, so their names always match. */
  partsFolder?: string
  /** Downloaded file names, relative to `root`, in part order. */
  files: string[]
  /**
   * The parts were found by file name in Scout's browser, so their number is
   * not known up front. The archive's own headers tell when the last one arrived.
   */
  openEnded?: boolean
  /** Extracted folder name, relative to `root`. */
  folder?: string
  /** Something the user should know that is not a failure, e.g. RAR without 7-Zip. */
  notice?: string
  error?: string
  emulator?: EmulatorRecord
}

export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface InAppBrowserContext {
  game: string
  version: string
  appId?: number
  flavor?: string
  passwords?: string[]
  entryId?: string
  reason?: string
  /** The parts of a multi-part upload when the page opened is one of them. */
  set?: {
    /** Host of each part's link, in order. */
    hosts: string[]
    /** Index of the part whose page is open. */
    active?: number
  }
}

export interface InAppBrowserState {
  open: boolean
  /** Incremented whenever Scout opens a new link so the UI focuses the Browser view. */
  focusCount: number
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  context?: InAppBrowserContext
  /** Built-in ad blocker state for the in-app browser. */
  adblockEnabled: boolean
  /** Number of ad/tracker requests blocked on the current page. */
  adblockCount: number
  /** Last blocked popup URL, offered as a one-click escape hatch in the toolbar. */
  blockedPopup?: string
  /** Most recent download captured in this browser session. */
  captured?: {
    entryId: string
    fileName: string
  }
  /** Something Scout did instead of downloading, e.g. skipping a part it already has. */
  notice?: string
}

export interface TorrentClient {
  /** 'qbittorrent', 'transmission', 'deluge', 'bittorrent', 'utorrent' or 'handler'. */
  id: string
  name: string
  exe: string
  /** True when Windows sends magnet: links to this client. */
  magnetHandler?: boolean
}

export interface EmulatorRelease {
  version: string
  publishedAt?: string
  assetName: string
  size: number
  url: string
  sha256: string
  pageUrl: string
  /** Where Scout would install this release. */
  folder: string
}

export interface EmulatorStatus {
  installed?: { version: string; folder: string; installedAt: number }
  /** True while an install or update runs. */
  busy: boolean
  /** Set when Scout's install folder exists but its DLLs are gone, usually removed by antivirus. */
  damaged?: string
}

export type BuildMatchStatus = 'latest' | 'likely-latest' | 'older' | 'newer' | 'branch' | 'unknown'

export interface BuildMatch {
  status: BuildMatchStatus
  /** Human-readable explanation, shown under the badge. */
  detail: string
  branch?: string
}

export interface BuildUpload {
  id: string
  /** Display label, e.g. "v1.4.2 (Build 18234411)" or the post's heading. */
  label: string
  version?: string
  /** Steam build id if the post mentions one. */
  buildId?: string
  /** ISO date of the last edit, falling back to the post date. */
  postedAt?: string
  patchReason?: string
  /** e.g. "Clean Steam files", "Goldberg emu", "Repack" */
  flavor?: string
  notes?: string
  /** Archive passwords the post names, e.g. "Archive Password: GHRS". */
  passwords?: string[]
  sourcePostUrl?: string
  links: DownloadLink[]
}

export interface BuildCandidate extends BuildUpload {
  uploads?: BuildUpload[]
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
  /** How many topic pages were scanned in this check. */
  scannedPages?: number
  /** Total pages in the topic when known. */
  totalPages?: number
  /** Unix ms */
  checkedAt: number
}

/**
 * The last finished check for a Steam app, kept on disk so the Store can tag
 * games without running a check. Read-only for the renderer.
 */
export interface AvailabilitySummary {
  appId: number
  status: 'found' | 'not-found'
  /** Number of releases listed in the topic. */
  builds: number
  /** Whether one of them matches Steam's current build. */
  hasLatest: boolean
  mock: boolean
  /** Unix ms */
  checkedAt: number
}

/** Disk usage of a library game's folder. */
export interface FolderSize {
  bytes: number
  files: number
  /** Unix ms */
  measuredAt: number
  /** The walk stopped at its file limit, so `bytes` is a lower bound. */
  partial?: boolean
}

export interface AvailabilityProgress {
  requestId: string
  stage: string
  detail?: string
  /** Completion ratio 0..1 when total pages are known. */
  progress?: number
  /** Intermediate result streamed while scanning older pages on large topics. */
  partial?: AvailabilityResult
}

export type AuthState = 'unknown' | 'signed-in' | 'signed-out' | 'error'

export interface AuthStatus {
  state: AuthState
  username?: string
  message?: string
  checkedAt?: number
}

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

/** Where the library logo sits on the hero, from Steam's app info. */
export interface LogoPosition {
  /** 'BottomLeft', 'UpperLeft', 'CenterCenter', 'UpperCenter' or 'BottomCenter'. */
  pinned: string
  widthPct: number
  heightPct: number
}

/** Steam artwork for a library game. Every field is optional: small apps lack some. */
export interface LibraryArt {
  icon?: string
  hero?: string
  logo?: string
  logoPosition?: LogoPosition
  /** Tall 600x900 cover. */
  capsule?: string
  header?: string
  /** Executables Steam launches on Windows, relative to the install folder. */
  steamExecutables?: string[]
  fetchedAt: number
}

/** How the launch target was picked. */
export type ExecutableSource = 'steam' | 'guess' | 'user'

/** Library images a user can replace: the banner behind the title, the logo over it, the list icon. */
export const ART_KINDS = ['hero', 'logo', 'icon'] as const
export type ArtKind = (typeof ART_KINDS)[number]

export interface LibraryGame {
  id: string
  name: string
  /** The name Scout found, kept once the user renames the game. */
  originalName?: string
  appId?: number
  version?: string
  flavor?: string
  /** Absolute install folder. */
  folder: string
  /** The Downloads entry this came from. */
  downloadId?: string
  addedAt: number
  favorite: boolean
  /** Launch target, relative to `folder`. */
  executable?: string
  executableSource?: ExecutableSource
  lastPlayedAt?: number
  /** Total play time Scout measured, in ms. */
  playtimeMs: number
  /** gbe_fork state copied from the download, when it was patched. */
  emulator?: EmulatorRecord['state']
  art?: LibraryArt
  /** Images the user picked, as scout-art: URLs. Saved as file names in the library-art folder. */
  customArt?: Partial<Record<ArtKind, string>>
  /** Live, not saved: the game process Scout started is still running. */
  running?: boolean
  /** Live, not saved: false when the folder was moved or deleted. */
  installed?: boolean
}

export interface GameExecutable {
  /** Relative to the game folder, with backslashes on Windows. */
  path: string
  size: number
  /** True for the one Scout would pick. */
  recommended?: boolean
  /** Steam names this executable in its launch options. */
  steam?: boolean
}

export type GameNewsKind = 'major' | 'update' | 'patch' | 'news' | 'event' | 'release' | 'sale' | 'stream'

export interface GameNewsItem {
  id: string
  title: string
  kind: GameNewsKind
  /** Unix ms. */
  date: number
  summary?: string
  /** Event cover image. */
  image?: string
  /** Post body as HTML built from Steam's BBCode. Sanitize before rendering. */
  bodyHtml: string
  url: string
}

export interface GameNewsPage {
  items: GameNewsItem[]
  /** Offset for the next page, or null at the end. */
  next: number | null
}
