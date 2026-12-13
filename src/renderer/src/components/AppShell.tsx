import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate, useNavigationType } from 'react-router'
import {
  ArrowLeft,
  ArrowRight,
  Download,
  Globe,
  LayoutGrid,
  Library,
  MessagesSquare,
  Moon,
  Radar,
  Settings,
  Sun,
  UserRound,
  UserRoundCheck,
  UserRoundX
} from 'lucide-react'
import { api } from '@renderer/lib/api'
import { useSettings } from '@renderer/lib/settings'
import { useAuthStatus } from '@renderer/lib/useAvailability'
import { isActive, useDownloads } from '@renderer/lib/downloads'
import { useBrowserState } from '@renderer/lib/browser'
import { useLibrary } from '@renderer/lib/library'

const scrollPositions = new Map<string, number>()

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
  const { resolvedTheme, update } = useSettings()
  const activeDownloads = useDownloads().filter(isActive).length
  const runningGames = useLibrary().filter((game) => game.running).length
  const browser = useBrowserState()
  const lastFocusCount = useRef(browser.focusCount)
  useScrollRestoration(contentRef)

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
  const canBack = nav?.canGoBack ?? idx > 0
  const canForward = nav?.canGoForward ?? idx < maxIdx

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
          <button className="icon-btn" onClick={() => navigate(-1)} disabled={!canBack} aria-label="Back">
            <ArrowLeft size={16} />
          </button>
          <button className="icon-btn" onClick={() => navigate(1)} disabled={!canForward} aria-label="Forward">
            <ArrowRight size={16} />
          </button>
        </nav>
      </header>

      <aside className="sidebar">
        <nav className="nav" aria-label="Main">
          <NavLink to="/" end className="nav-link">
            <LayoutGrid size={17} />
            <span>Store</span>
          </NavLink>
          <NavLink to="/library" className="nav-link">
            <Library size={17} />
            <span>Library</span>
            {runningGames > 0 && <span className="chip-count nav-count running" title="Running">{runningGames}</span>}
          </NavLink>
          <NavLink to="/forums" className="nav-link">
            <MessagesSquare size={17} />
            <span>Forum search</span>
          </NavLink>
          <NavLink to="/downloads" className="nav-link">
            <Download size={17} />
            <span>Downloads</span>
            {activeDownloads > 0 && <span className="chip-count nav-count">{activeDownloads}</span>}
          </NavLink>
          {(browser.open || location.pathname === '/browser') && (
            <NavLink to="/browser" className="nav-link">
              <Globe size={17} />
              <span>Browser</span>
            </NavLink>
          )}
          <NavLink to="/settings" className="nav-link">
            <Settings size={17} />
            <span>Settings</span>
          </NavLink>
        </nav>

        <div className="sidebar-footer">
          <AccountChip />
          <button
            className="account-chip"
            onClick={() => update({ theme: resolvedTheme === 'dark' ? 'light' : 'dark' })}
            title="Toggle theme"
          >
            {resolvedTheme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            <span className="label">{resolvedTheme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
          </button>
        </div>
      </aside>

      <main className="content" ref={contentRef} id="content">
        <Outlet />
      </main>
    </>
  )
}
