import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Lock,
  RotateCw,
  ShieldCheck,
  ShieldOff,
  X
} from 'lucide-react'
import { supportedHost } from '@shared/hosts'
import { api, errorInfo } from '@renderer/lib/api'
import { useBrowserState } from '@renderer/lib/browser'
import { formatBytes, useDownloads } from '@renderer/lib/downloads'
import { formatRelative, hostOf } from '@renderer/lib/format'
import type { DownloadEntry, InAppBrowserContext } from '@shared/types'
import { Spinner } from '@renderer/components/ui'

function CopyChip({ label, text }: { label: string; text: string }): ReactNode {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="browser-chip"
      title={copied ? 'Copied' : `Copy ${label.toLowerCase()}: ${text}`}
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        setCopied(true)
        setTimeout(() => setCopied(false), 1400)
      }}
    >
      <span>{label}:</span>
      <code>{text}</code>
      {copied ? <Check size={12} /> : <Copy size={12} />}
    </button>
  )
}

function RecentThumb({ entry, busy }: { entry: DownloadEntry; busy: boolean }): ReactNode {
  const [broken, setBroken] = useState(false)
  return (
    <span className="browser-recent-icon" aria-hidden>
      {busy ? (
        <Spinner />
      ) : entry.appId && !broken ? (
        <img
          src={`https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${entry.appId}/capsule_184x69.jpg`}
          alt=""
          decoding="async"
          onError={() => setBroken(true)}
        />
      ) : (
        <Globe size={16} />
      )}
    </span>
  )
}

/**
 * The parts of a multi-part upload, one button each: done, downloading with
 * its percentage, or still to get. A button loads that part's page, and a
 * file downloaded without a part number in its name goes to that part.
 */
function PartsBar({ set, entry }: { set?: InAppBrowserContext['set']; entry?: DownloadEntry }): ReactNode {
  const count = Math.max(set?.hosts.length ?? 0, entry?.parts ?? 0)
  if (count < 2) return null
  const parts = Array.from({ length: count }, (_, index) => {
    const source = entry?.sources?.[index]
    const host = set?.hosts[index]
    const percent = source?.capturing?.total ? Math.floor((source.capturing.received / source.capturing.total) * 100) : undefined
    const state = source?.file ? 'done' : source?.capturing ? 'running' : 'missing'
    return { index, host, percent, state }
  })
  const missing = parts.filter((part) => part.state === 'missing').length
  return (
    <span className="browser-parts" role="group" aria-label="Parts">
      <span className="browser-parts-label">
        Parts{entry?.openEnded && missing === 0 ? '' : missing ? ` (${missing} to get)` : ''}
      </span>
      {parts.map((part) => {
        const label = `Part ${part.index + 1}`
        const status = part.state === 'done' ? 'downloaded' : part.state === 'running' ? `downloading${part.percent !== undefined ? `, ${part.percent}%` : ''}` : 'not downloaded yet'
        const active = set?.active === part.index
        return (
          <button
            key={part.index}
            type="button"
            className={`browser-part ${part.state}${active ? ' active' : ''}`}
            aria-current={active ? 'page' : undefined}
            disabled={!part.host}
            title={part.host ? `${label} on ${part.host}, ${status}` : `${label}, ${status}`}
            onClick={() => void api.browser.openPart(part.index)}
          >
            {part.state === 'done' && <Check size={11} />}
            <span className="num">{part.index + 1}</span>
            {part.state === 'running' && part.percent !== undefined && <small className="num">{part.percent}%</small>}
          </button>
        )
      })}
    </span>
  )
}

/** Pages Scout opened for downloads before. Each one opens again in this browser. */
function RecentPages({ entries }: { entries: DownloadEntry[] }): ReactNode {
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  async function reopen(entry: DownloadEntry): Promise<void> {
    setBusy(entry.id)
    setError(undefined)
    try {
      await api.downloads.openInBrowser(entry.id)
    } catch (err) {
      setError(errorInfo(err).message)
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <section className="browser-recent" aria-labelledby="browser-recent-title">
      <h2 id="browser-recent-title" className="section-title">
        Opened recently
      </h2>
      {error && <p className="form-error">{error}</p>}
      <ul>
        {entries.map((entry) => (
          <li key={entry.id}>
            <button type="button" onClick={() => void reopen(entry)} disabled={!!busy}>
              <RecentThumb entry={entry} busy={busy === entry.id} />
              <span className="browser-recent-text">
                <strong>
                  {entry.game} <span>{entry.version}</span>
                </strong>
                <small>{hostOf(entry.sourceUrl)}</small>
              </span>
              <span className="browser-recent-when num">{formatRelative(entry.createdAt)}</span>
              <span className="browser-recent-open">Open again</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function BrowserPage(): ReactNode {
  const browser = useBrowserState()
  const downloads = useDownloads()
  const navigate = useNavigate()
  const viewportRef = useRef<HTMLDivElement>(null)
  const [directBusy, setDirectBusy] = useState(false)
  const [directError, setDirectError] = useState<string>()

  const capturedEntry = browser.captured ? downloads.find((entry) => entry.id === browser.captured?.entryId) : undefined
  const setEntry = browser.context?.entryId ? downloads.find((entry) => entry.id === browser.context?.entryId) : undefined
  const partsEntry = setEntry ?? (capturedEntry && capturedEntry.parts > 1 ? capturedEntry : undefined)
  const [directDone, setDirectDone] = useState<string>()
  const directHost = browser.url ? supportedHost(browser.url) : undefined
  const isHttps = browser.url.startsWith('https://')

  // Show the WebContentsView while this page is mounted and a session is open.
  useLayoutEffect(() => {
    if (!browser.open) {
      void api.browser.setVisible(false)
      return
    }
    const el = viewportRef.current
    if (!el) return

    const sync = (): void => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        void api.browser.setBounds({ x: rect.left, y: rect.top, width: rect.width, height: rect.height })
      }
    }

    sync()
    void api.browser.setVisible(true)
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    window.addEventListener('resize', sync)

    return () => {
      observer.disconnect()
      window.removeEventListener('resize', sync)
      void api.browser.setVisible(false)
    }
  }, [browser.open])

  // Re-sync bounds without hiding if the top strip changes height.
  useLayoutEffect(() => {
    if (!browser.open) return
    const el = viewportRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      void api.browser.setBounds({ x: rect.left, y: rect.top, width: rect.width, height: rect.height })
    }
  }, [browser.open, browser.blockedPopup, browser.captured, browser.notice, browser.context?.set, directError, directDone])

  useEffect(() => {
    setDirectError(undefined)
    setDirectDone(undefined)
  }, [browser.url])

  async function handleClose(): Promise<void> {
    const goDownloads = !!browser.captured
    await api.browser.close()
    if (goDownloads) navigate('/downloads')
    else navigate(-1)
  }

  async function handleDirectDownload(): Promise<void> {
    setDirectBusy(true)
    setDirectError(undefined)
    try {
      const entry = await api.browser.downloadCurrent()
      // On one part of a set, stay here so the other parts can be fetched too.
      if (browser.context?.set && entry.id === browser.context.entryId) {
        setDirectDone(`Scout is downloading part ${(browser.context.set.active ?? 0) + 1} itself.`)
        return
      }
      await api.browser.close()
      navigate('/downloads')
    } catch (err) {
      setDirectError(errorInfo(err).message)
    } finally {
      setDirectBusy(false)
    }
  }

  if (!browser.open) {
    const recent = downloads
      .filter((entry) => entry.status === 'browser' && /^https?:/i.test(entry.sourceUrl))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 5)
    return (
      <div className="browser-page">
        <div className="browser-idle">
          <header className="page-header">
            <h1 className="page-title">Browser</h1>
            <button className="btn" onClick={() => navigate('/downloads')}>
              <Download size={15} />
              View downloads
            </button>
          </header>
          <p className="browser-idle-lede">
            File hosts that need a web page open here instead of in your system browser. Click the download on the page and Scout tracks,
            extracts and adds it to your library.
          </p>
          <p className="browser-idle-hosts">Works with mega.nz, 1fichier, MediaFire, Google Drive and most other file hosts.</p>
          {recent.length > 0 ? (
            <RecentPages entries={recent} />
          ) : (
            <p className="browser-idle-hint">Choose a file host from a build's Download menu on a game page to open it here.</p>
          )}
        </div>
      </div>
    )
  }

  const capturedProgress = capturedEntry
    ? capturedEntry.status === 'downloading'
      ? [
          capturedEntry.total
            ? `${formatBytes(capturedEntry.received)} of ${formatBytes(capturedEntry.total)}`
            : formatBytes(capturedEntry.received),
          capturedEntry.speed > 0 ? `${formatBytes(capturedEntry.speed)}/s` : ''
        ].filter(Boolean).join(', ')
      : capturedEntry.status === 'extracting'
        ? `Extracting ${capturedEntry.extractPercent ?? 0}%`
        : capturedEntry.status === 'patching'
          ? 'Applying emulator'
          : capturedEntry.status === 'finished'
            ? 'Finished'
            : capturedEntry.status === 'browser'
              ? `${capturedEntry.parts - capturedEntry.files.length} more ${capturedEntry.parts - capturedEntry.files.length === 1 ? 'part' : 'parts'} to get`
            : capturedEntry.status === 'paused'
              ? 'Paused'
              : capturedEntry.status === 'failed'
                ? capturedEntry.error ?? 'Failed'
                : ''
    : ''

  return (
    <div className="browser-page">
      <div className="browser-bar">
        {/* Back and forward live in the title bar; they move through this page's history first. */}
        <button
          type="button"
          className="icon-btn"
          onClick={() => void api.browser.navigate(browser.loading ? 'stop' : 'reload')}
          aria-label={browser.loading ? 'Stop' : 'Reload'}
          data-tip={browser.loading ? 'Stop' : 'Reload'}
        >
          {browser.loading ? <X size={15} /> : <RotateCw size={14} />}
        </button>

        <div className="browser-url" title={browser.url}>
          {isHttps ? <Lock size={12} className="browser-lock" /> : <Globe size={12} className="browser-lock" />}
          <span>{browser.url || 'Loading...'}</span>
        </div>

        <div className="browser-actions">
          {directHost && (
            <button
              type="button"
              className="btn sm primary"
              disabled={directBusy}
              onClick={() => void handleDirectDownload()}
              title={`Download directly with Scout's ${directHost} resolver`}
            >
              {directBusy ? <Spinner /> : <Download size={13} />}
              Download with Scout
            </button>
          )}
          <button
            type="button"
            className={`btn sm ghost browser-shield${browser.adblockEnabled ? ' on' : ''}`}
            aria-pressed={browser.adblockEnabled}
            onClick={() => void api.browser.setAdblock(!browser.adblockEnabled)}
            title={
              browser.adblockEnabled
                ? `Ad blocker on (${browser.adblockCount} blocked on this page). Click to turn off and reload.`
                : 'Ad blocker off. Click to turn on and reload.'
            }
          >
            {browser.adblockEnabled ? <ShieldCheck size={14} /> : <ShieldOff size={14} />}
            <span>{browser.adblockEnabled ? 'Adblock on' : 'Adblock off'}</span>
            {browser.adblockEnabled && browser.adblockCount > 0 && (
              <span className="browser-shield-count num">{browser.adblockCount}</span>
            )}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void api.browser.openExternal()}
            aria-label="Open in system browser"
            data-tip="Open in system browser"
          >
            <ExternalLink size={14} />
          </button>
          <button
            type="button"
            className="icon-btn tip-end"
            onClick={() => void handleClose()}
            aria-label="Close browser"
            data-tip="Close browser"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="browser-strip">
        {browser.context && (
          <span className="browser-game">
            <strong>{browser.context.game}</strong>
            <span>{browser.context.version}</span>
          </span>
        )}
        {browser.context?.passwords?.map((pw) => (
          <CopyChip key={pw} label="Password" text={pw} />
        ))}
        <PartsBar set={browser.context?.set} entry={partsEntry} />
        {directError ? (
          <span className="browser-note error">{directError}</span>
        ) : directDone ? (
          <span className="browser-note captured">
            <Check size={13} />
            <span>{directDone}</span>
          </span>
        ) : browser.notice ? (
          <span className="browser-note popup">{browser.notice}</span>
        ) : browser.captured ? (
          <span className="browser-note captured">
            <Check size={13} />
            <span>
              Tracking <strong>{browser.captured.fileName}</strong>
              {capturedProgress ? ` (${capturedProgress})` : ''}
            </span>
            <Link className="btn sm" to="/downloads">
              View in Downloads
            </Link>
          </span>
        ) : browser.blockedPopup ? (
          <span className="browser-note popup">
            <span>Blocked popup from {hostOf(browser.blockedPopup)}</span>
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => void api.browser.navigate({ url: browser.blockedPopup! })}
            >
              Open anyway
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void api.browser.dismissPopup()}
              aria-label="Dismiss popup notice"
              data-tip="Dismiss"
            >
              <X size={13} />
            </button>
          </span>
        ) : (
          <span className="browser-note">
            {browser.context?.reason
              ? `${browser.context.reason.replace(/\.?$/, '.')} Click download below and Scout will track it.`
              : browser.context?.set
                ? 'Download each part from its page. Scout keeps the parts together and extracts once the last one is in.'
                : 'Click download on the page below. Scout will track and extract it automatically.'}
          </span>
        )}
      </div>

      <div className="browser-viewport" ref={viewportRef} />
    </div>
  )
}
