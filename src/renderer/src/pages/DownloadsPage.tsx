import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { AlertTriangle, ChevronDown, Download, FolderOpen, Globe, Library, ListX, Pause, Play, RotateCcw, Trash2, Wand2 } from 'lucide-react'
import { isCleanSteamFiles } from '@shared/downloads'
import type { DownloadEntry } from '@shared/types'
import { api, errorInfo } from '@renderer/lib/api'
import { canResume, formatBytePair, formatBytes, formatEta, isActive, isUnfinished, partsDone, progressOf, useDownloads } from '@renderer/lib/downloads'
import { formatDay, formatRelative } from '@renderer/lib/format'
import { useLibrary } from '@renderer/lib/library'
import { useQuery } from '@tanstack/react-query'
import { Spinner, StatePanel } from '@renderer/components/ui'

const STATUS: Record<DownloadEntry['status'], { label: string; tone: string }> = {
  queued: { label: 'Queued', tone: '' },
  downloading: { label: 'Downloading', tone: 'info' },
  paused: { label: 'Paused', tone: 'warning' },
  extracting: { label: 'Extracting', tone: 'info' },
  patching: { label: 'Applying emulator', tone: 'info' },
  finished: { label: 'Done', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: '' },
  browser: { label: 'Opened in browser', tone: '' }
}

function emulatorText(entry: DownloadEntry): { text: string; tone: string; title?: string } | undefined {
  const record = entry.emulator
  if (!record) return undefined
  if (record.state === 'applied') return { text: 'Emulator applied', tone: '', title: `gbe_fork ${record.version ?? ''}` }
  if (record.state === 'failed') return { text: 'Emulator failed', tone: 'danger', title: record.message }
  if (record.state === 'restored') return { text: 'Original files restored', tone: '' }
  return { text: 'No Steam DLLs', tone: '', title: record.message }
}

/** Overall size: "31.2 of 52.8 GB" while running, the final size when done. */
function sizeText(entry: DownloadEntry): { text: string; muted?: boolean } {
  if (entry.status === 'browser') return entry.received ? { text: formatBytes(entry.received) } : { text: 'Size unknown', muted: true }
  if (entry.status === 'downloading' || entry.status === 'paused' || entry.status === 'failed' || entry.status === 'queued') {
    if (!entry.received) return { text: entry.total ? formatBytes(entry.total) : '' }
    return { text: entry.total ? formatBytePair(entry.received, entry.total) : formatBytes(entry.received) }
  }
  if (entry.status === 'extracting') return { text: entry.total ? formatBytes(entry.total) : '' }
  return { text: entry.status === 'finished' && entry.received ? formatBytes(entry.received) : '' }
}

/** Which part of a multi-part set is in flight: "Part 7 of 12". Bytes per part live in the details. */
function partText(entry: DownloadEntry): string {
  if (entry.parts <= 1) return ''
  if (entry.status === 'browser') return `${partsDone(entry)} of ${entry.parts} parts`
  if (entry.status !== 'downloading' && entry.status !== 'paused') return ''
  // Browser parts can run side by side, so count them instead of naming one.
  const running = (entry.sources ?? []).filter((source) => source.capturing).length
  return running > 1 ? `${partsDone(entry)} of ${entry.parts} parts, ${running} downloading` : `Part ${entry.part} of ${entry.parts}`
}

function Thumb({ entry }: { entry: DownloadEntry }): ReactNode {
  const [broken, setBroken] = useState(false)
  if (!entry.appId || broken) {
    return <span className="dl-thumb letter" aria-hidden>{entry.game.replace(/^the\s+/i, '').charAt(0).toUpperCase()}</span>
  }
  return (
    <img
      className="dl-thumb"
      src={`https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${entry.appId}/capsule_184x69.jpg`}
      alt=""
      decoding="async"
      onError={() => setBroken(true)}
    />
  )
}

/** Re-renders every second while a retry countdown shows. */
function useTick(active: boolean): void {
  const [, setNow] = useState(0)
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
}

/** The last column: percent while a download runs, when it paused or ended otherwise. */
function whenText(entry: DownloadEntry, progress: number | undefined): string {
  if (entry.retry) return `Retry in ${Math.max(0, Math.ceil((entry.retry.at - Date.now()) / 1000))} s`
  if (entry.status === 'extracting') return `${entry.extractPercent ?? 0}%`
  if (entry.status === 'downloading' && progress !== undefined) return `${Math.floor(progress * 100)}%`
  // Times name what happened then: "Paused 3 hours ago", "Failed 9 hours ago".
  const at = (verb: string, value: string | number | undefined): string => {
    const when = formatRelative(value)
    return when ? `${verb} ${when}` : ''
  }
  if (entry.status === 'paused') return at('Paused', entry.pausedAt ?? entry.createdAt)
  if (entry.status === 'failed') return at('Failed', entry.finishedAt ?? entry.createdAt)
  if (entry.status === 'finished') return at('Finished', entry.finishedAt ?? entry.createdAt)
  if (entry.status === 'browser') return at('Opened', entry.createdAt)
  if (entry.status === 'cancelled') return at('Cancelled', entry.finishedAt ?? entry.createdAt)
  if (entry.status === 'queued') return at('Added', entry.createdAt)
  return formatRelative(entry.finishedAt ?? entry.createdAt) ?? ''
}

/** A 32px icon button with a tooltip that also shows on keyboard focus. */
function RowIcon({
  label,
  onClick,
  children,
  className = '',
  expanded
}: {
  label: string
  onClick(): void
  children: ReactNode
  className?: string
  expanded?: boolean
}): ReactNode {
  return (
    <button className={`icon-btn ${className}`} data-tip={label} aria-label={label} aria-expanded={expanded} onClick={onClick}>
      {children}
    </button>
  )
}

function DownloadRow({ entry, installed }: { entry: DownloadEntry; installed: boolean }): ReactNode {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [confirming, setConfirming] = useState(false)
  const active = isActive(entry)
  const unfinished = isUnfinished(entry)
  const progress = progressOf(entry)
  const status = entry.retry ? { label: `Retrying ${entry.retry.attempt} of ${entry.retry.of}`, tone: 'warning' } : STATUS[entry.status]
  const resumable = canResume(entry)
  useTick(!!entry.retry)
  const canPatch = entry.status === 'finished' && !!entry.folder
  const libraryGame = useLibrary().find((game) => game.downloadId === entry.id)
  const sources = [...new Set((entry.sources ?? []).map((source) => source.resolved?.via).filter((via): via is string => !!via))]

  // Removing a half-finished download throws its bytes away, so it takes a second click.
  useEffect(() => {
    if (!confirming) return
    const timer = setTimeout(() => setConfirming(false), 4000)
    return () => clearTimeout(timer)
  }, [confirming])

  async function act(task: () => Promise<unknown>): Promise<void> {
    setBusy(true)
    setError(undefined)
    try {
      await task()
    } catch (err) {
      setError(errorInfo(err).message)
      setOpen(true)
    } finally {
      setBusy(false)
    }
  }

  const emulator = emulatorText(entry)
  const part = partText(entry)
  const eta = formatEta(entry)
  const failed = entry.status === 'failed'
  const size = sizeText(entry)
  const removeLabel = unfinished ? 'Cancel and remove' : 'Remove from list'
  const idle = entry.status === 'paused' || !!entry.retry

  return (
    <li className={`dl-row${open ? ' expanded' : ''}${failed ? ' failed' : ''}`}>
      <div className="dl-line" onClick={() => setOpen((value) => !value)}>
        <Thumb entry={entry} />
        <span className="dl-name">
          <strong title={entry.game}>{entry.game}</strong>
          <span className="dl-meta">
            <span title={entry.version}>{entry.version}</span>
            {part && <span className="num">{part}</span>}
            {entry.status === 'paused' && progress !== undefined && <span className="num">{Math.floor(progress * 100)}% done</span>}
            {entry.status === 'downloading' && entry.speed > 0 && <span className="num">{formatBytes(entry.speed)}/s</span>}
            {eta && <span className="num">{eta}</span>}
            {active && entry.stage && <span>{entry.stage}</span>}
            {emulator && <span className={emulator.tone ? `tone-${emulator.tone}` : ''} title={emulator.title}>{emulator.text}</span>}
          </span>
        </span>
        <span className="dl-status">
          <span className={`badge ${status.tone}`}>{status.label}</span>
          {entry.notice && entry.status === 'finished' && !entry.folder && <span className="badge warning" title={entry.notice}>Not extracted</span>}
        </span>
        <span className={`dl-size num${size.muted ? ' muted' : ''}`}>{size.text}</span>
        <span className="dl-when num">{whenText(entry, progress)}</span>
        <span className="dl-actions" onClick={(event) => event.stopPropagation()}>
          {busy && <Spinner />}
          {(entry.status === 'downloading' || entry.status === 'queued') && (
            <RowIcon label="Pause" onClick={() => void act(() => api.downloads.pause(entry.id))}>
              <Pause size={16} />
            </RowIcon>
          )}
          {resumable && failed && (
            <button className="btn sm dl-retry" aria-label="Retry, try the remaining parts again" onClick={() => void act(() => api.downloads.resume(entry.id))}>
              <RotateCcw size={13} />
              Retry
            </button>
          )}
          {resumable && !failed && (
            <RowIcon label="Resume" onClick={() => void act(() => api.downloads.resume(entry.id))}>
              <Play size={16} />
            </RowIcon>
          )}
          {entry.status === 'browser' && entry.sourceUrl && (
            <RowIcon
              label={entry.parts > 1 ? "Get the missing parts in Scout's browser" : "Open the page in Scout's browser"}
              onClick={() => void act(() => api.downloads.openInBrowser(entry.id))}
            >
              <Globe size={16} />
            </RowIcon>
          )}
          {libraryGame && (
            <Link className="icon-btn" to={`/library/${libraryGame.id}`} data-tip="Open in library" aria-label="Open in library">
              <Library size={16} />
            </Link>
          )}
          {!unfinished && (entry.folder || entry.files.length > 0) && (
            <RowIcon label="Show in folder" onClick={() => void act(() => api.downloads.reveal(entry.id))}>
              <FolderOpen size={16} />
            </RowIcon>
          )}
          {confirming ? (
            <button className="btn sm danger-fill" autoFocus onBlur={() => setConfirming(false)} onClick={() => void act(() => api.downloads.remove(entry.id))}>
              Cancel download
            </button>
          ) : (
            <RowIcon
              label={removeLabel}
              className="dl-remove"
              onClick={() => (unfinished && entry.received > 0 ? setConfirming(true) : void act(() => api.downloads.remove(entry.id)))}
            >
              <Trash2 size={16} />
            </RowIcon>
          )}
          <RowIcon label={open ? 'Hide details' : 'Show details'} className="dl-expand" expanded={open} onClick={() => setOpen((value) => !value)}>
            <ChevronDown size={16} />
          </RowIcon>
        </span>
        {failed && entry.error && (
          <p className="dl-reason">
            <AlertTriangle size={14} aria-hidden />
            <span>{entry.error}</span>
          </p>
        )}
        {entry.status === 'browser' && entry.notice && <p className="dl-reason note">{entry.notice}</p>}
        {progress !== undefined && unfinished && (
          <div
            className={`dl-progress${idle ? ' idle' : ''}`}
            role="progressbar"
            aria-label={`${entry.game} progress`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
          >
            <span style={{ width: `${Math.max(1, progress * 100)}%` }} />
          </div>
        )}
        {active && progress === undefined && <div className="progress-track dl-progress dl-indeterminate" />}
      </div>
      {open && (
        <div className="dl-details">
          {error && <p className="dl-error">{error}</p>}
          {entry.notice && entry.status !== 'browser' && <p>{entry.notice}</p>}
          <dl className="kv dl-facts">
            {entry.flavor && (<><dt>Type</dt><dd>{entry.flavor}</dd></>)}
            {sources.length > 0 && (<><dt>Source</dt><dd>{sources.join(', ')}</dd></>)}
            {entry.verified && (<><dt>Checked</dt><dd>{entry.verified}</dd></>)}
            {entry.appId && (<><dt>Steam app</dt><dd className="num">{entry.appId}</dd></>)}
            <dt>Saved in</dt>
            <dd className="dl-path">{entry.folder ? `${entry.root}\\${entry.folder}` : entry.root}</dd>
            {entry.files.length > 0 && (
              <>
                <dt>{entry.files.length === 1 ? 'File' : 'Files'}</dt>
                <dd>
                  <span className="dl-path">{entry.files.join(', ')}</span>
                  {entry.archivesDeleted && <span className="badge dl-inline">Deleted after extracting</span>}
                </dd>
              </>
            )}
            {entry.password && (<><dt>Password</dt><dd className="dl-path">{entry.password}</dd></>)}
            {entry.parts > 1 && (
              <>
                <dt>Parts</dt>
                <dd className="num">
                  {Math.min(partsDone(entry), entry.parts)} of {entry.parts} downloaded
                  {unfinished && entry.partReceived !== undefined && entry.partTotal
                    ? `, part ${entry.part} at ${formatBytePair(entry.partReceived, entry.partTotal)}`
                    : ''}
                </dd>
              </>
            )}
            <dt>Added</dt>
            <dd>{formatDay(entry.createdAt)}</dd>
            {entry.emulator && (
              <>
                <dt>Emulator</dt>
                <dd>
                  {entry.emulator.state === 'applied'
                    ? `gbe_fork ${entry.emulator.version ?? ''} replaced ${entry.emulator.files.map((file) => file.dll).join(', ')}. Originals are kept next to each file.`
                    : entry.emulator.message ?? (entry.emulator.state === 'restored' ? 'Original files restored.' : '')}
                </dd>
              </>
            )}
          </dl>
          {canPatch && (
            <div className="dl-buttons">
              {entry.emulator?.state === 'applied' ? (
                <button className="btn sm" disabled={busy} onClick={() => void act(() => api.downloads.restoreEmulator(entry.id))}>
                  <RotateCcw size={13} />
                  Restore original files
                </button>
              ) : (
                <button
                  className="btn sm"
                  disabled={busy || !installed}
                  title={installed ? undefined : 'Install gbe_fork in Settings first'}
                  onClick={() => void act(() => api.downloads.applyEmulator(entry.id))}
                >
                  <Wand2 size={13} />
                  Apply emulator
                </button>
              )}
              {!installed && entry.emulator?.state !== 'applied' && (
                <Link className="btn ghost sm" to="/settings">Set up in Settings</Link>
              )}
              {!isCleanSteamFiles(entry.flavor) && entry.emulator?.state !== 'applied' && (
                <span className="dl-hint">This build is not marked as Clean Steam files.</span>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  )
}

export function DownloadsPage(): ReactNode {
  const entries = useDownloads()
  const emulator = useQuery({ queryKey: ['emulator-status'], queryFn: () => api.emulator.status() })
  const installed = !!emulator.data?.installed
  const active = entries.filter(isUnfinished)
  const attention = entries.filter((entry) => entry.status === 'failed')
  const history = entries.filter((entry) => !isUnfinished(entry) && entry.status !== 'failed')
  const [clearing, setClearing] = useState(false)
  // What is left to fetch across open downloads with a known size.
  const left = (list: DownloadEntry[]): number => list.reduce((sum, entry) => sum + (entry.total ? Math.max(0, entry.total - entry.received) : 0), 0)
  const remaining = left(active)
  // Failed downloads are not counted as "to go", so their size is named beside it.
  const stalled = left(attention)

  async function clearFinished(): Promise<void> {
    setClearing(true)
    try {
      for (const entry of history) await api.downloads.remove(entry.id)
    } finally {
      setClearing(false)
    }
  }

  return (
    <div className="page downloads">
      <header className="page-header">
        <h1 className="page-title">Downloads</h1>
        {entries.length > 0 && (
          <div className="page-header-end">
            {(remaining > 0 || stalled > 0) && (
              <span className="dl-remaining num">
                {remaining > 0 && `${formatBytes(remaining)} to go`}
                {stalled > 0 && <span className="dl-remaining-failed">{remaining > 0 ? ', ' : ''}{formatBytes(stalled)} failed</span>}
              </span>
            )}
            <span className="page-sub num">
              {[active.length && `${active.length} active`, attention.length && `${attention.length} failed`, history.length && `${history.length} finished`].filter(Boolean).join(', ')}
            </span>
            {history.length > 0 && (
              <button className="btn" onClick={() => void clearFinished()} disabled={clearing}>
                {clearing ? <Spinner /> : <ListX size={15} />}
                Clear finished
              </button>
            )}
          </div>
        )}
      </header>
      {!entries.length && (
        <StatePanel icon={<Download size={30} />} title="No downloads yet">
          Direct links and supported file hosts from a build's Download menu appear here.
        </StatePanel>
      )}
      {active.length > 0 && (
        <section className="dl-section">
          <h2>Active</h2>
          <ul className="dl-list">{active.map((entry) => <DownloadRow key={entry.id} entry={entry} installed={installed} />)}</ul>
        </section>
      )}
      {attention.length > 0 && (
        <section className="dl-section">
          <h2>Needs attention</h2>
          <ul className="dl-list">{attention.map((entry) => <DownloadRow key={entry.id} entry={entry} installed={installed} />)}</ul>
        </section>
      )}
      {history.length > 0 && (
        <section className="dl-section">
          <h2>Finished</h2>
          <ul className="dl-list">{history.map((entry) => <DownloadRow key={entry.id} entry={entry} installed={installed} />)}</ul>
        </section>
      )}
    </div>
  )
}
