import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate, useNavigationType } from 'react-router'
import {
  ArrowLeft,
  ArrowRight,
  Download,
  Globe,
  LayoutGrid,
  Library,
  MessagesSquare,
  Radar,
  Settings,
  UserRound,
  UserRoundCheck,
  UserRoundX
} from 'lucide-react'
import { api } from '@renderer/lib/api'
import { useAuthStatus } from '@renderer/lib/useAvailability'
import { isUnfinished, useDownloads } from '@renderer/lib/downloads'
import { useCrumb } from '@renderer/lib/crumb'
import { useBrowserState } from '@renderer/lib/browser'
import { useLibrary } from '@renderer/lib/library'
import { useSettings } from '@renderer/lib/settings'
import type { StartPage } from '@shared/types'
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

function AccountChip(): ReactNode {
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
    <button className={`account-chip ${state}`} onClick={() => navigate('/settings')} title={`cs.rin.ru: ${sub}`}>
      <Icon size={16} />
      <span className="label">
        cs.rin.ru
        <small>{sub}</small>
      </span>
      {state === 'signed-out' && <span className="account-action">Sign in</span>}
    </button>
  )
}

export function AppShell(): ReactNode {
  const contentRef = useRef<HTMLElement>(null)
  const navigate = useNavigate()
  const location = useLocation()
  const downloads = useDownloads()
  const openDownloads = downloads.filter(isUnfinished).length
  const failedDownloads = downloads.filter((entry) => entry.status === 'failed').length
  const downloadCount = openDownloads + failedDownloads
  const { section, nested } = useSection()
  const crumb = useCrumb()
  const navClass = (path: SectionPath) => ({ isActive }: { isActive: boolean }) =>
    `nav-link${isActive || (nested && section === path) ? ' active' : ''}`
  const runningGames = useLibrary().filter((game) => game.running).length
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

      <aside className="sidebar">
        <nav className="nav" aria-label="Main">
          <NavLink to="/" end className={navClass('/')}>
            <LayoutGrid size={17} />
            <span>Store</span>
          </NavLink>
          <NavLink to="/library" className={navClass('/library')}>
            <Library size={17} />
            <span>Library</span>
            {runningGames > 0 && (
              <span className="nav-count running num" aria-label={`${runningGames} running`}>
                {runningGames} running
              </span>
            )}
          </NavLink>
          <NavLink to="/forums" className={navClass('/forums')}>
            <MessagesSquare size={17} />
            <span>Forum search</span>
          </NavLink>
          <NavLink to="/downloads" className={navClass('/downloads')}>
            <Download size={17} />
            <span>Downloads</span>
            {downloadCount > 0 && (
              <span
                className={`nav-count num${failedDownloads ? ' failed' : ''}`}
                aria-label={[openDownloads && `${openDownloads} in progress`, failedDownloads && `${failedDownloads} failed`].filter(Boolean).join(', ')}
                data-tip={[openDownloads && `${openDownloads} in progress`, failedDownloads && `${failedDownloads} failed`].filter(Boolean).join(', ')}
              >
                {failedDownloads ? `${failedDownloads} failed` : openDownloads}
              </span>
            )}
          </NavLink>
          <NavLink to="/browser" className={navClass('/browser')}>
            <Globe size={17} />
            <span>Browser</span>
            {browser.open && <span className="nav-count num" aria-label="A page is open">1</span>}
          </NavLink>
          <NavLink to="/settings" className={navClass('/settings')}>
            <Settings size={17} />
            <span>Settings</span>
          </NavLink>
        </nav>

        <div className="sidebar-footer">
          <AccountChip />
        </div>
      </aside>

      <main className="content" ref={contentRef} id="content">
        {startRedirect ? <Navigate to={startRedirect} replace /> : <Outlet />}
      </main>

      <EmulatorNotice />
    </>
  )
}
