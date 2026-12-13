import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ChevronRight, Download, FolderOpen, Library, Pause, Play, RotateCcw, Square, Wand2, X } from 'lucide-react'
import { isCleanSteamFiles } from '@shared/downloads'
import type { DownloadEntry } from '@shared/types'
import { api, errorInfo } from '@renderer/lib/api'
import { canResume, formatBytes, isActive, isUnfinished, progressOf, useDownloads } from '@renderer/lib/downloads'
import { formatDate, formatRelative } from '@renderer/lib/format'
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

function EmulatorBadge({ entry }: { entry: DownloadEntry }): ReactNode {
  const record = entry.emulator
  if (!record) return null
  if (record.state === 'applied') return <span className="badge success" title={`gbe_fork ${record.version ?? ''}`}>Emulator applied</span>
  if (record.state === 'failed') return <span className="badge danger" title={record.message}>Emulator failed</span>
  if (record.state === 'restored') return <span className="badge">Originals restored</span>
  return <span className="badge" title={record.message}>No Steam DLLs</span>
}

function sizeText(entry: DownloadEntry): string {
  if (entry.stage && entry.status === 'downloading' && !entry.partReceived) return entry.parts > 1 ? `Part ${entry.part} of ${entry.parts}` : ''
  if (entry.status === 'downloading' || entry.status === 'paused') {
    const done = formatBytes(entry.received)
    if (entry.parts > 1) {
      const part = entry.partTotal ? `${formatBytes(entry.partReceived)} of ${formatBytes(entry.partTotal)}` : formatBytes(entry.partReceived)
      return `Part ${entry.part} of ${entry.parts}, ${part}`
    }
    return entry.total ? `${done} of ${formatBytes(entry.total)}` : done
  }
  if (entry.status === 'extracting') return `${entry.extractPercent ?? 0}%`
  return entry.status === 'finished' && entry.received ? formatBytes(entry.received) : ''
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

function speedText(entry: DownloadEntry): string {
  if (entry.retry) return `Retry in ${Math.max(0, Math.ceil((entry.retry.at - Date.now()) / 1000))} s`
  if (entry.status === 'downloading' && entry.speed > 0) return `${formatBytes(entry.speed)}/s`
  if (entry.status === 'paused') return ''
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

  return (
    <li className={`dl-row${open ? ' expanded' : ''}`}>
      <div className="dl-line" onClick={() => setOpen((value) => !value)}>
        <button className="build-expand" aria-expanded={open} aria-label={`Details for ${entry.game}`}>
          <ChevronRight size={15} />
        </button>
        <span className="dl-name">
          <strong title={entry.game}>{entry.game}</strong>
          <small title={entry.version}>{entry.version}</small>
        </span>
        <span className="dl-status">
          <span className={`badge ${status.tone}`} title={entry.error ?? entry.notice}>{status.label}</span>
          {entry.notice && entry.status === 'finished' && !entry.folder && <span className="badge warning" title={entry.notice}>Not extracted</span>}
          <EmulatorBadge entry={entry} />
        </span>
        <span className="dl-size num">{sizeText(entry)}</span>
        <span className="dl-speed num">{speedText(entry)}</span>
        <span className="dl-actions" onClick={(event) => event.stopPropagation()}>
          {busy && <Spinner />}
          {entry.status === 'downloading' && (
            <button className="icon-btn" title="Pause" aria-label="Pause" onClick={() => void act(() => api.downloads.pause(entry.id))}>
              <Pause size={15} />
            </button>
          )}
          {resumable && (
            <button className="icon-btn" title="Resume" aria-label="Resume" onClick={() => void act(() => api.downloads.resume(entry.id))}>
              <Play size={15} />
            </button>
          )}
          {(active || entry.status === 'paused') && (
            <button className="icon-btn" title="Cancel and delete the partial file" aria-label="Cancel" onClick={() => void act(() => api.downloads.cancel(entry.id))}>
              <Square size={14} />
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
              <X size={15} />
            </button>
          )}
        </span>
      </div>
      {active && entry.stage && <p className="dl-sub">{entry.stage}</p>}
      {entry.status === 'browser' && entry.notice && <p className="dl-sub note">{entry.notice}</p>}
      {progress !== undefined && isUnfinished(entry) && (
        <div className={`dl-progress${entry.status === 'paused' || entry.retry ? ' idle' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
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
            <dd>{formatDate(entry.createdAt)}</dd>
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
  const history = entries.filter((entry) => !isUnfinished(entry))

  return (
    <div className="page downloads">
      <header className="page-header">
        <h1 className="page-title">Downloads</h1>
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
      {history.length > 0 && (
        <section className="dl-section">
          <h2>Finished</h2>
          <ul className="dl-list">{history.map((entry) => <DownloadRow key={entry.id} entry={entry} installed={installed} />)}</ul>
        </section>
      )}
    </div>
  )
}
