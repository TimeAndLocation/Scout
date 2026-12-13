import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import {
  ArrowLeft,
  ArrowRight,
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
import { hostOf } from '@renderer/lib/format'
import { Spinner, StatePanel } from '@renderer/components/ui'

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

export function BrowserPage(): ReactNode {
  const browser = useBrowserState()
  const downloads = useDownloads()
  const navigate = useNavigate()
  const viewportRef = useRef<HTMLDivElement>(null)
  const [directBusy, setDirectBusy] = useState(false)
  const [directError, setDirectError] = useState<string>()

  const capturedEntry = browser.captured ? downloads.find((entry) => entry.id === browser.captured?.entryId) : undefined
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
  }, [browser.open, browser.blockedPopup, browser.captured, directError])

  useEffect(() => {
    setDirectError(undefined)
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
      await api.browser.downloadCurrent()
      await api.browser.close()
      navigate('/downloads')
    } catch (err) {
      setDirectError(errorInfo(err).message)
    } finally {
      setDirectBusy(false)
    }
  }

  if (!browser.open) {
    return (
      <div className="page">
        <header className="page-header">
          <h1 className="page-title">Browser</h1>
        </header>
        <StatePanel
          icon={<Globe size={30} />}
          title="No page open"
          actions={
            <button className="btn" onClick={() => navigate('/downloads')}>
              View Downloads
            </button>
          }
        >
          Links from a build's Download menu that need a web page open right here so Scout can capture the download automatically.
        </StatePanel>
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
            : capturedEntry.status === 'paused'
              ? 'Paused'
              : capturedEntry.status === 'failed'
                ? capturedEntry.error ?? 'Failed'
                : ''
    : ''

  return (
    <div className="browser-page">
      <div className="browser-bar">
        <div className="browser-nav">
          <button
            type="button"
            className="icon-btn"
            disabled={!browser.canGoBack}
            onClick={() => void api.browser.navigate('back')}
            aria-label="Back"
            title="Back"
          >
            <ArrowLeft size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={!browser.canGoForward}
            onClick={() => void api.browser.navigate('forward')}
            aria-label="Forward"
            title="Forward"
          >
            <ArrowRight size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void api.browser.navigate(browser.loading ? 'stop' : 'reload')}
            aria-label={browser.loading ? 'Stop' : 'Reload'}
            title={browser.loading ? 'Stop' : 'Reload'}
          >
            {browser.loading ? <X size={15} /> : <RotateCw size={14} />}
          </button>
        </div>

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
            title="Open in system browser"
          >
            <ExternalLink size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void handleClose()}
            aria-label="Close browser"
            title="Close browser"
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
        {directError ? (
          <span className="browser-note error">{directError}</span>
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
              title="Dismiss"
            >
              <X size={13} />
            </button>
          </span>
        ) : (
          <span className="browser-note">
            {browser.context?.reason
              ? `${browser.context.reason.replace(/\.?$/, '.')} Click download below and Scout will track it.`
              : 'Click download on the page below. Scout will track and extract it automatically.'}
          </span>
        )}
      </div>

      <div className="browser-viewport" ref={viewportRef} />
    </div>
  )
}
