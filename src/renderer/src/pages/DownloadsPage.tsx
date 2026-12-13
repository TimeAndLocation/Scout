import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ChevronRight, Download, ExternalLink, FolderOpen, Library, ListX, Pause, Play, RotateCcw, Square, Wand2 } from 'lucide-react'
import { isCleanSteamFiles } from '@shared/downloads'
import type { DownloadEntry } from '@shared/types'
import { api, errorInfo } from '@renderer/lib/api'
import { canResume, formatBytes, isActive, isUnfinished, progressOf, useDownloads } from '@renderer/lib/downloads'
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

/** Overall size: "31.2 GB of 52.8 GB" while running, the final size when done. */
function sizeText(entry: DownloadEntry): string {
  if (entry.status === 'downloading' || entry.status === 'paused' || entry.status === 'failed') {
    if (!entry.received) return entry.total ? formatBytes(entry.total) : ''
    return entry.total ? `${formatBytes(entry.received)} of ${formatBytes(entry.total)}` : formatBytes(entry.received)
  }
  if (entry.status === 'extracting') return `${entry.extractPercent ?? 0}% extracted`
  return entry.status === 'finished' && entry.received ? formatBytes(entry.received) : ''
}

/** Where a multi-part download is: "Part 7 of 12, 1.1 GB of 4.4 GB". */
function partText(entry: DownloadEntry): string {
  if (entry.parts <= 1 || (entry.status !== 'downloading' && entry.status !== 'paused')) return ''
  if (!entry.partReceived) return `Part ${entry.part} of ${entry.parts}`
  const part = entry.partTotal ? `${formatBytes(entry.partReceived)} of ${formatBytes(entry.partTotal)}` : formatBytes(entry.partReceived)
  return `Part ${entry.part} of ${entry.parts}, ${part}`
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

function speedText(entry: DownloadEntry, progress: number | undefined): string {
  if (entry.retry) return `Retry in ${Math.max(0, Math.ceil((entry.retry.at - Date.now()) / 1000))} s`
  if (entry.status === 'downloading' && entry.speed > 0) return `${formatBytes(entry.speed)}/s`
  if ((entry.status === 'paused' || entry.status === 'downloading') && progress !== undefined) return `${Math.floor(progress * 100)}%`
  if (entry.status === 'failed') return formatRelative(entry.finishedAt ?? entry.createdAt) ?? ''
  return entry.finishedAt ? formatRelative(entry.finishedAt) ?? '' : ''
}

function DownloadRow({ entry, installed }: { entry: DownloadEntry; installed: boolean }): ReactNode {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const active = isActive(entry)
  const progress = progressOf(entry)
  const status = entry.retry ? { label: `Retrying ${entry.retry.attempt} of ${entry.retry.of}`, tone: 'warning' } : STATUS[entry.status]
  const resumable = canResume(entry)
  useTick(!!entry.retry)
  const canPatch = entry.status === 'finished' && !!entry.folder
  const libraryGame = useLibrary().find((game) => game.downloadId === entry.id)
  const sources = [...new Set((entry.sources ?? []).map((source) => source.resolved?.via).filter((via): via is string => !!via))]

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
  const failed = entry.status === 'failed'

  return (
    <li className={`dl-row${open ? ' expanded' : ''}${failed ? ' failed' : ''}`}>
      <div className="dl-line" onClick={() => setOpen((value) => !value)}>
        <button className="build-expand" aria-expanded={open} aria-label={`Details for ${entry.game}`}>
          <ChevronRight size={15} />
        </button>
        <Thumb entry={entry} />
        <span className="dl-name">
          <strong title={entry.game}>{entry.game}</strong>
          <span className="dl-meta">
            <span title={entry.version}>{entry.version}</span>
            {part && <span className="num">{part}</span>}
            {active && entry.stage && <span>{entry.stage}</span>}
            {emulator && <span className={emulator.tone ? `tone-${emulator.tone}` : ''} title={emulator.title}>{emulator.text}</span>}
            {failed && entry.error && <span className="tone-danger dl-reason" title={entry.error}>{entry.error}</span>}
          </span>
        </span>
        <span className="dl-status">
          <span className={`badge ${status.tone}`} title={entry.error ?? entry.notice}>{status.label}</span>
          {entry.notice && entry.status === 'finished' && !entry.folder && <span className="badge warning" title={entry.notice}>Not extracted</span>}
        </span>
        <span className="dl-size num">{sizeText(entry)}</span>
        <span className="dl-speed num">{speedText(entry, progress)}</span>
        <span className="dl-actions" onClick={(event) => event.stopPropagation()}>
          {busy && <Spinner />}
          {entry.status === 'downloading' && (
            <button className="icon-btn" title="Pause" aria-label="Pause" onClick={() => void act(() => api.downloads.pause(entry.id))}>
              <Pause size={15} />
            </button>
          )}
          {resumable && failed && (
            <button className="btn sm" title="Try the remaining parts again" onClick={() => void act(() => api.downloads.resume(entry.id))}>
              <RotateCcw size={13} />
              Retry
            </button>
          )}
          {resumable && !failed && (
            <button className="icon-btn" title="Resume" aria-label="Resume" onClick={() => void act(() => api.downloads.resume(entry.id))}>
              <Play size={15} />
            </button>
          )}
          {(active || entry.status === 'paused') && (
            <button className="icon-btn" title="Cancel and delete the partial file" aria-label="Cancel" onClick={() => void act(() => api.downloads.cancel(entry.id))}>
              <Square size={14} />
            </button>
          )}
          {entry.status === 'browser' && entry.sourceUrl && (
            <button className="icon-btn" title="Open the page again" aria-label="Open the page again" onClick={() => void api.openExternal(entry.sourceUrl!)}>
              <ExternalLink size={15} />
            </button>
          )}
          {libraryGame && (
            <Link className="icon-btn" to={`/library/${libraryGame.id}`} title="Open in library" aria-label="Open in library">
              <Library size={15} />
            </Link>
          )}
          {!active && entry.status !== 'paused' && (entry.folder || entry.files.length > 0) && (
            <button className="icon-btn" title="Show in folder" aria-label="Show in folder" onClick={() => void act(() => api.downloads.reveal(entry.id))}>
              <FolderOpen size={15} />
            </button>
          )}
          {!active && (
            <button className="icon-btn" title="Remove from list" aria-label="Remove from list" onClick={() => void act(() => api.downloads.remove(entry.id))}>
              <ListX size={16} />
            </button>
          )}
        </span>
      </div>
      {entry.status === 'browser' && entry.notice && <p className="dl-sub note">{entry.notice}</p>}
      {progress !== undefined && isUnfinished(entry) && (
        <div className={`dl-progress${entry.status === 'paused' || entry.retry ? ' idle' : ''}`} role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
          <span style={{ width: `${Math.max(1, progress * 100)}%` }} />
        </div>
      )}
      {active && progress === undefined && <div className="progress-track dl-indeterminate" />}
      {open && (
        <div className="dl-details">
          {error && <p className="dl-error">{error}</p>}
          {entry.error && <p className="dl-error">{entry.error}</p>}
          {entry.notice && <p>{entry.notice}</p>}
          <dl className="dl-facts">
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
            {entry.parts > 1 && (<><dt>Parts</dt><dd>{Math.min(entry.files.length, entry.parts)} of {entry.parts} downloaded</dd></>)}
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
