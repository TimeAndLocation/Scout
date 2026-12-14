import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate, useNavigationType } from 'react-router'
import { ArrowLeft, ArrowRight, PanelLeftClose, PanelLeftOpen, Radar, UserRound, UserRoundCheck, UserRoundX } from 'lucide-react'
import { api } from '@renderer/lib/api'
import { useAuthStatus } from '@renderer/lib/useAvailability'
import { isUnfinished, useDownloads } from '@renderer/lib/downloads'
import { useCrumb } from '@renderer/lib/crumb'
import { useBrowserState } from '@renderer/lib/browser'
import { useLibrary } from '@renderer/lib/library'
import { useSettings } from '@renderer/lib/settings'
import { NAV, navHidden, navOrder } from '@renderer/lib/nav'
import { filterHref, filterKey, parseBrowse } from '@renderer/lib/browseParams'
import type { NavItem, StartPage } from '@shared/types'
import { EmulatorNotice } from './EmulatorNotice'

const scrollPositions = new Map<string, number>()

const LAST_PATH_KEY = 'scout:last-path'
const START_PATHS: Record<Exclude<StartPage, 'last'>, string> = {
  store: '/',
  library: '/library',
  downloads: '/downloads',
  forums: '/forums'
}

/** The page that was open when Scout last closed. The Browser is left out: its page does not survive a restart. */
function lastPath(): string | undefined {
  try {
    const path = localStorage.getItem(LAST_PATH_KEY)
    return path && path.startsWith('/') && !path.startsWith('/browser') ? path : undefined
  } catch {
    return undefined
  }
}

// Worked out once, on the first render, so the Store never mounts just to be left again.
let startTarget: string | null | undefined

/**
 * Where to send a fresh launch, from the Start page setting. Only a launch on the Store
 * (no other page in the URL) is redirected, and only once; afterwards Store is just Store.
 */
function useStartRedirect(): string | undefined {
  const { settings } = useSettings()
  const { pathname, search } = useLocation()
  if (startTarget === undefined) {
    const target = settings.startPage === 'last' ? lastPath() : START_PATHS[settings.startPage]
    startTarget = pathname === '/' && !search && target && target !== '/' ? target : null
  }
  useEffect(() => {
    if (pathname !== '/') startTarget = null
    try {
      localStorage.setItem(LAST_PATH_KEY, pathname + search)
    } catch {
      // Storage can be unavailable; the setting then falls back to the Store.
    }
  }, [pathname, search])
  return startTarget && pathname === '/' ? startTarget : undefined
}

/** Top-level sections, in sidebar order. A game page belongs to the one it was opened from. */
const SECTIONS = [
  { path: '/', label: 'Store' },
  { path: '/library', label: 'Library' },
  { path: '/forums', label: 'Forum search' },
  { path: '/downloads', label: 'Downloads' },
  { path: '/browser', label: 'Browser' },
  { path: '/settings', label: 'Settings' }
] as const

type SectionPath = (typeof SECTIONS)[number]['path']

let lastSection: SectionPath = '/'

function sectionOf(pathname: string): SectionPath | undefined {
  if (pathname === '/') return '/'
  return SECTIONS.find((section) => section.path !== '/' && (pathname === section.path || pathname.startsWith(`${section.path}/`)))?.path
}

/** The sidebar section that owns this page: its own, or the one the game page was opened from. */
function useSection(): { section: SectionPath; nested: boolean } {
  const { pathname } = useLocation()
  const own = sectionOf(pathname)
  if (own) {
    lastSection = own
    return { section: own, nested: false }
  }
  return { section: lastSection, nested: true }
}

function Breadcrumb({ section, title }: { section: SectionPath; title: string }): ReactNode {
  const parent = SECTIONS.find((item) => item.path === section)!
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <Link to={parent.path}>{parent.label}</Link>
      <span className="crumb-sep" aria-hidden>/</span>
      <span aria-current="page">{title || 'Loading'}</span>
    </nav>
  )
}

/** Highest history index reached, so Forward knows when there is nothing ahead. */
let maxIdx = 0

/** The content pane scrolls (not the window), so restore positions by hand. */
function useScrollRestoration(ref: React.RefObject<HTMLElement | null>): void {
  const location = useLocation()
  const navType = useNavigationType()
  const keyRef = useRef(location.key)
  // Scroll events caused by navigation itself (content swap, restore) must not
  // overwrite the position saved for the page we just left.
  const ignoreUntil = useRef(0)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onScroll = (): void => {
      if (performance.now() < ignoreUntil.current) return
      scrollPositions.set(keyRef.current, el.scrollTop)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [ref])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    keyRef.current = location.key
    ignoreUntil.current = performance.now() + 200
    const saved = navType === 'POP' ? scrollPositions.get(location.key) : undefined
    if (saved === undefined) {
      el.scrollTop = 0
      return
    }
    // Content may still be laying out from cache; retry for a few frames.
    let tries = 0
    const apply = (): void => {
      ignoreUntil.current = performance.now() + 200
      el.scrollTop = saved
      if (Math.abs(el.scrollTop - saved) > 2 && tries++ < 20) requestAnimationFrame(apply)
    }
    apply()
  }, [location.key, navType, ref])
}

function AccountChip({ iconsOnly }: { iconsOnly: boolean }): ReactNode {
  const navigate = useNavigate()
  const { data } = useAuthStatus()
  const state = data?.state ?? 'unknown'
  const sub =
    state === 'signed-in'
      ? data?.username
        ? `Signed in as ${data.username}`
        : 'Signed in'
      : state === 'signed-out'
        ? 'Not signed in'
        : state === 'error'
          ? 'Unreachable'
          : 'Checking sign-in…'
  const Icon = state === 'signed-in' ? UserRoundCheck : state === 'error' ? UserRoundX : UserRound

  return (
    <button
      className={`account-chip ${state}${iconsOnly ? ' tip-right' : ''}`}
      onClick={() => navigate('/settings')}
      title={iconsOnly ? undefined : `cs.rin.ru: ${sub}`}
      aria-label={iconsOnly ? `cs.rin.ru: ${sub}` : undefined}
      data-tip={iconsOnly ? `cs.rin.ru: ${sub}` : undefined}
    >
      <Icon size={16} />
      <span className="label">
        cs.rin.ru
        <small>{sub}</small>
      </span>
      {state === 'signed-out' && <span className="account-action">Sign in</span>}
    </button>
  )
}

// Below this width the sidebar shows icons only, whatever the setting says.
const narrowQuery = window.matchMedia('(max-width: 1080px)')
const subscribeNarrow = (onChange: () => void): (() => void) => {
  narrowQuery.addEventListener('change', onChange)
  return () => narrowQuery.removeEventListener('change', onChange)
}

interface Badge {
  text: string
  /** Read out, and shown as the tip when the sidebar is icons only. */
  label: string
  tone?: 'running' | 'failed'
  tip?: boolean
}

function Sidebar({ section, nested }: { section: SectionPath; nested: boolean }): ReactNode {
  const { settings, update } = useSettings()
  const location = useLocation()
  const narrow = useSyncExternalStore(subscribeNarrow, () => narrowQuery.matches)
  const iconsOnly = settings.sidebarCollapsed || narrow

  const downloads = useDownloads()
  const openDownloads = downloads.filter(isUnfinished).length
  const failedDownloads = downloads.filter((entry) => entry.status === 'failed').length
  const runningGames = useLibrary().filter((game) => game.running).length
  const browser = useBrowserState()

  useEffect(() => {
    document.documentElement.dataset.sidebar = iconsOnly ? 'icons' : 'full'
  }, [iconsOnly])

  const collapsed = settings.sidebarCollapsed
  useEffect(() => {
    if (narrow) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() !== 'b' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return
      e.preventDefault()
      void update({ sidebarCollapsed: !collapsed })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [narrow, collapsed, update])

  const downloadLabel = [openDownloads && `${openDownloads} in progress`, failedDownloads && `${failedDownloads} failed`].filter(Boolean).join(', ')
  const badges: Partial<Record<NavItem, Badge>> = {
    library: runningGames > 0 ? { text: `${runningGames} running`, label: `${runningGames} running`, tone: 'running' } : undefined,
    downloads:
      openDownloads + failedDownloads > 0
        ? { text: failedDownloads ? `${failedDownloads} failed` : `${openDownloads}`, label: downloadLabel, tone: failedDownloads ? 'failed' : undefined, tip: true }
        : undefined,
    browser: browser.open ? { text: '1', label: 'A page is open' } : undefined
  }

  // Saved filters sit under Store. The one matching the open Store page is highlighted instead of Store.
  const saved = !iconsOnly && settings.savedInSidebar && !navHidden(settings, 'store') ? settings.savedFilters : []
  const currentFilter = location.pathname === '/' ? filterKey(parseBrowse(new URLSearchParams(location.search))) : undefined
  const activeSaved = saved.find((filter) => filterKey(filter.query) === currentFilter)

  const modKey = api.platform === 'darwin' ? 'Cmd' : 'Ctrl'
  const toggleLabel = iconsOnly ? 'Expand sidebar' : 'Collapse sidebar'

  return (
    <aside className="sidebar">
      <nav className="nav" aria-label="Main">
        {navOrder(settings)
          .filter((item) => !navHidden(settings, item))
          .map((item) => {
            const { path, label, icon: Icon } = NAV[item]
            const badge = badges[item]
            const name = badge ? `${label}, ${badge.label}` : label
            const link = (
              <NavLink
                key={item}
                to={path}
                end={item === 'store'}
                className={({ isActive }) => {
                  const active = isActive || (nested && section === path)
                  if (active && item === 'store' && activeSaved) return 'nav-link active-parent'
                  return `nav-link${active ? ' active' : ''}${iconsOnly ? ' tip-right' : ''}`
                }}
                aria-label={iconsOnly ? name : undefined}
                data-tip={iconsOnly ? name : undefined}
              >
                <Icon size={17} />
                <span className="nav-label">{label}</span>
                {badge &&
                  (iconsOnly ? (
                    <span className={`nav-dot${badge.tone ? ` ${badge.tone}` : ''}`} aria-hidden />
                  ) : (
                    <span
                      className={`nav-count num${badge.tone ? ` ${badge.tone}` : ''}`}
                      aria-label={badge.label}
                      data-tip={badge.tip ? badge.label : undefined}
                    >
                      {badge.text}
                    </span>
                  ))}
              </NavLink>
            )
            if (item !== 'store' || !saved.length) return link
            return [
              link,
              <div key="saved" className="nav-saved" role="group" aria-label="Saved filters">
                {saved.map((filter) => (
                  <Link
                    key={filter.id}
                    to={filterHref(filter.query)}
                    className={filter === activeSaved ? 'active' : undefined}
                    aria-current={filter === activeSaved ? 'page' : undefined}
                    title={filter.name}
                  >
                    {filter.name}
                  </Link>
                ))}
              </div>
            ]
          })}
      </nav>

      <div className="sidebar-footer">
        {!narrow && (
          <button
            type="button"
            className="nav-link sidebar-toggle tip-right"
            onClick={() => void update({ sidebarCollapsed: !collapsed })}
            aria-label={toggleLabel}
            data-tip={`${toggleLabel} (${modKey}+B)`}
          >
            {iconsOnly ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
            <span className="nav-label">Collapse</span>
          </button>
        )}
        <AccountChip iconsOnly={iconsOnly} />
      </div>
    </aside>
  )
}

export function AppShell(): ReactNode {
  const contentRef = useRef<HTMLElement>(null)
  const navigate = useNavigate()
  const location = useLocation()
  const { section, nested } = useSection()
  const crumb = useCrumb()
  const browser = useBrowserState()
  const lastFocusCount = useRef(browser.focusCount)
  useScrollRestoration(contentRef)
  const startRedirect = useStartRedirect()

  useEffect(() => {
    if (browser.open && browser.focusCount > lastFocusCount.current) {
      lastFocusCount.current = browser.focusCount
      if (location.pathname !== '/browser') navigate('/browser')
    } else if (!browser.open) {
      lastFocusCount.current = browser.focusCount
    }
  }, [browser.open, browser.focusCount, location.pathname, navigate])

  useEffect(() => {
    document.documentElement.dataset.platform = api.platform
  }, [])

  // A notification or the tray menu asks for a page.
  useEffect(() => api.onNavigate((path) => navigate(path)), [navigate])

  // History state from react-router tells us whether Back/Forward are possible.
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0
  const navType = useNavigationType()
  if (navType === 'PUSH' || idx > maxIdx) maxIdx = idx
  // Chromium's Navigation API knows the real history; fall back to router indexes.
  const nav = (window as { navigation?: { canGoBack?: boolean; canGoForward?: boolean } }).navigation
  const appBack = nav?.canGoBack ?? idx > 0
  const appForward = nav?.canGoForward ?? idx < maxIdx
  // On the Browser page the one pair of arrows moves through the open page's
  // history first, then through Scout's.
  const inBrowser = location.pathname === '/browser' && browser.open
  const pageBack = inBrowser && browser.canGoBack
  const pageForward = inBrowser && browser.canGoForward
  const canBack = pageBack || appBack
  const canForward = pageForward || appForward
  const goBack = (): void => (pageBack ? void api.browser.navigate('back') : void navigate(-1))
  const goForward = (): void => (pageForward ? void api.browser.navigate('forward') : void navigate(1))

  return (
    <>
      <header className="titlebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            <Radar size={14} strokeWidth={2.5} />
          </span>
          <span>Scout</span>
        </div>
        <nav className="titlebar-nav" aria-label="History">
          <button
            className="icon-btn"
            onClick={goBack}
            disabled={!canBack}
            aria-label={pageBack ? 'Back to the previous web page' : 'Back'}
            data-tip={pageBack ? 'Back (web page)' : 'Back'}
          >
            <ArrowLeft size={16} />
          </button>
          <button
            className="icon-btn"
            onClick={goForward}
            disabled={!canForward}
            aria-label={pageForward ? 'Forward to the next web page' : 'Forward'}
            data-tip={pageForward ? 'Forward (web page)' : 'Forward'}
          >
            <ArrowRight size={16} />
          </button>
        </nav>
        {/* Game pages always show where they came from; a section page shows one only when it names an item (Library / Balatro). */}
        {(nested || crumb) && <Breadcrumb section={section} title={crumb} />}
      </header>

      <Sidebar section={section} nested={nested} />

      <main className="content" ref={contentRef} id="content">
        {startRedirect ? <Navigate to={startRedirect} replace /> : <Outlet />}
      </main>

      <EmulatorNotice />
    </>
  )
}
