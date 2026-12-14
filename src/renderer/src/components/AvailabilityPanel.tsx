import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileDown,
  Globe,
  Link2,
  LogIn,
  Magnet,
  PackageSearch,
  RotateCw,
  SearchX
} from 'lucide-react'
import { linkAction, mirrorParts } from '@shared/downloads'
import { mirrorRank } from '@shared/hosts'
import type { BuildCandidate, BuildMatchStatus, BuildUpload, DownloadLink, ForumTopic, LinkKind, ScanDepth, TorrentClient, Uploader } from '@shared/types'
import { api, errorInfo } from '@renderer/lib/api'
import { isActive, useDownloads, useTorrentClients } from '@renderer/lib/downloads'
import { useSettings } from '@renderer/lib/settings'
import { formatDate, formatRelative, hostOf } from '@renderer/lib/format'
import { useAuthActions, type CheckState } from '@renderer/lib/useAvailability'
import { useDismiss } from '@renderer/lib/useDismiss'
import { Spinner, StatePanel } from './ui'
import { Dialog } from './Dialog'

const MATCH: Record<BuildMatchStatus, { label: string; tone: string }> = {
  latest: { label: 'Latest', tone: 'success' },
  'likely-latest': { label: 'Likely latest', tone: 'success' },
  newer: { label: 'Newer than Steam', tone: 'info' },
  branch: { label: 'Steam branch', tone: 'info' },
  older: { label: 'Older build', tone: '' },
  unknown: { label: 'Version unknown', tone: '' }
}

const KIND_ICON: Record<LinkKind, ReactNode> = {
  filehost: <Link2 size={15} />,
  torrent: <FileDown size={15} />,
  magnet: <Magnet size={15} />,
  direct: <Download size={15} />,
  other: <ExternalLink size={15} />
}

function openExternal(url: string): (e: React.MouseEvent) => void {
  return (e) => {
    e.preventDefault()
    void api.openExternal(url)
  }
}

function CopyButton({ text }: { text: string }): ReactNode {
  const [copied, setCopied] = useState(false)
  return (
    <button
      className="icon-btn"
      aria-label={copied ? 'Copied' : 'Copy link'}
      data-tip={copied ? 'Copied' : 'Copy link'}
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        setCopied(true)
        setTimeout(() => setCopied(false), 1400)
      }}
    >
      {copied ? <Check size={15} /> : <Copy size={15} />}
    </button>
  )
}

const TRUST: Record<Uploader['trust'], { label: string; tone: string }> = {
  trusted: { label: 'Trusted uploader', tone: 'success' },
  established: { label: 'Established', tone: 'info' },
  unknown: { label: 'Unrated', tone: '' },
  new: { label: 'New account', tone: 'warning' },
  flagged: { label: 'Flagged', tone: 'danger' }
}

const CLEARED_NOTE = 'Scout does not keep uploader details after a check. Check again to see them.'
const SKIPPED_NOTE = 'Uploader badges are off, so links need a look before opening. You can turn them on in Settings.'

function TrustBadge({ upload }: { upload: BuildUpload }): ReactNode {
  const { uploader } = upload
  if (!uploader) return upload.uploaderCleared ? <span className="badge" title={CLEARED_NOTE}>Not kept</span> : null
  const { label, tone } = TRUST[uploader.trust]
  return <span className={`badge ${tone}`} title={uploader.reasons.join('\n')}>{label}</span>
}

function UploadInfo({ upload, showPasswords = false }: { upload: BuildUpload; showPasswords?: boolean }): ReactNode {
  const { uploader, postedAt, flavor, patchReason } = upload
  return (
    <div className="upload-info">
      <div className="upload-meta">
        <strong>{uploader?.name ?? (upload.uploaderSkipped ? 'Upload' : upload.uploaderCleared ? 'Uploader' : 'Unknown uploader')}</strong>
        <TrustBadge upload={upload} />
        {postedAt && <time>{formatDate(postedAt)}</time>}
      </div>
      <div className="upload-meta">
        <span>{flavor ?? 'Type unknown'}</span>
        <span>{upload.links.find((link) => link.size)?.size ?? 'Size unknown'}</span>
        {patchReason && patchReason !== flavor && <span>{patchReason}</span>}
      </div>
      {uploader && <p>{uploader.reasons.join(', ')}</p>}
      {!uploader && upload.uploaderCleared && <p>{CLEARED_NOTE}</p>}
      {showPasswords && upload.passwords?.length ? (
        <p className="build-password">
          <span>Password</span>
          {upload.passwords.map((password) => (
            <span key={password} className="build-password-value">
              <code>{password}</code>
              <CopyButton text={password} />
            </span>
          ))}
        </p>
      ) : null}
    </div>
  )
}

interface GameRef {
  name: string
  appId?: number
}

const GameContext = createContext<GameRef>({ name: 'Unknown game' })

type RowState = { kind: 'error'; text: string } | { kind: 'done'; text: string } | { kind: 'choose' } | undefined

/** Runs the right action for a link: Scout's downloader, a torrent client, or the browser. */
function useLinkActions(build: BuildCandidate) {
  const game = useContext(GameContext)
  const { settings } = useSettings()
  const clients = useTorrentClients()
  const downloads = useDownloads()
  const chosen = clients.find((client) => client.id === settings.torrentClient)
  const torrentTarget = settings.torrentClient === 'system' ? 'system' : chosen?.id
  const torrentLabel = settings.torrentClient === 'system' ? 'Open in torrent app' : chosen ? `Open in ${chosen.name}` : 'Open in…'

  function inDownloads(link: DownloadLink) {
    return downloads.find((entry) => entry.sourceUrl === link.url && (isActive(entry) || entry.status === 'finished'))
  }

  async function run(upload: BuildUpload, index: number, client?: string): Promise<RowState> {
    const link = upload.links[index]
    const action = linkAction(link)
    try {
      if (action === 'download') {
        await api.downloads.start({
          game: game.name, version: build.label, appId: game.appId, flavor: upload.flavor ?? build.flavor,
          links: upload.links, selected: index, notes: upload.notes, passwords: upload.passwords
        })
        return { kind: 'done', text: 'Added to Downloads' }
      }
      if (action === 'torrent') {
        const target = client ?? torrentTarget
        if (!target) return { kind: 'choose' }
        const result = await api.torrent.open(link.url, target)
        return { kind: 'done', text: result === 'browser' ? 'Opened in browser' : 'Sent to torrent client' }
      }
      await api.downloads.openBrowser({
        game: game.name, version: build.label, appId: game.appId, flavor: upload.flavor ?? build.flavor,
        links: upload.links, selected: index, notes: upload.notes, passwords: upload.passwords
      })
      return undefined
    } catch (error) {
      return { kind: 'error', text: errorInfo(error).message }
    }
  }

  function label(upload: BuildUpload, index: number): string {
    const link = upload.links[index]
    const action = linkAction(link)
    if (action === 'torrent') return torrentLabel
    if (action === 'browser') return 'Open in Scout'
    try {
      const parts = mirrorParts(upload.links, index).length
      return parts > 1 ? `Download ${parts} parts` : 'Download'
    } catch {
      return 'Download'
    }
  }

  return { run, label, inDownloads, clients }
}

function TorrentChooser({ clients, onPick }: { clients: TorrentClient[]; onPick(client: string): void }): ReactNode {
  return (
    <div className="link-choice">
      {clients.map((client) => (
        <button key={client.id} className="chip" onClick={() => onPick(client.id)}>{client.name}</button>
      ))}
      <button className="chip" onClick={() => onPick('system')}>System default</button>
    </div>
  )
}

function LinkRow({ build, upload, index, onDone }: { build: BuildCandidate; upload: BuildUpload; index: number; onDone(): void }): ReactNode {
  const navigate = useNavigate()
  const { run, label, inDownloads, clients } = useLinkActions(build)
  const [state, setState] = useState<RowState>()
  const [busy, setBusy] = useState(false)
  const link = upload.links[index]
  const action = linkAction(link)
  const existing = action !== 'torrent' ? inDownloads(link) : undefined

  async function go(client?: string): Promise<void> {
    if (existing) return navigate('/downloads')
    setBusy(true)
    const next = await run(upload, index, client)
    setBusy(false)
    setState(next)
    if (!next) onDone()
  }

  return (
    <>
      <div className="menu-item">
        <button className="menu-main" title={link.url} disabled={busy} onClick={() => void go()}>
          <span className="kind">{KIND_ICON[link.kind]}</span>
          <span className="menu-label">
            {link.label}
            {link.kind === 'torrent' && <small>{link.host ?? hostOf(link.url)}</small>}
            {link.note && <small className={link.hostWarning ? 'host-warning' : ''}>{link.note}</small>}
          </span>
          {link.size && <span className="menu-size num">{link.size}</span>}
          <span className={`menu-action${action === 'download' ? ' strong' : ''}`}>
            {busy ? <Spinner /> : existing ? 'In Downloads' : label(upload, index)}
          </span>
        </button>
        <CopyButton text={link.url} />
      </div>
      {state?.kind === 'choose' && <TorrentChooser clients={clients} onPick={(client) => void go(client)} />}
      {state?.kind === 'error' && <p className="menu-note error">{state.text}</p>}
      {state?.kind === 'done' && (
        <p className="menu-note done">
          <Check size={13} />
          {state.text}
          {action === 'download' && <Link to="/downloads">View</Link>}
        </p>
      )}
    </>
  )
}

/** The main button's link: the best unwarned mirror Scout can act on, else the first unwarned one. */
function mainLink(links: DownloadLink[]): number {
  let bestHost = -1
  let bestRank = Number.POSITIVE_INFINITY
  let firstUsable = -1
  let firstUnwarned = -1
  for (let i = 0; i < links.length; i++) {
    const link = links[i]
    if (link.hostWarning) continue
    if (firstUnwarned < 0) firstUnwarned = i
    const action = linkAction(link)
    if (action === 'browser') continue
    if (firstUsable < 0) firstUsable = i
    if (action === 'download') {
      const rank = mirrorRank(link.url)
      if (rank < bestRank) {
        bestRank = rank
        bestHost = i
      }
    }
  }
  return bestHost >= 0 ? bestHost : firstUsable >= 0 ? firstUsable : firstUnwarned
}

function DownloadMenu({ build, primary }: { build: BuildCandidate; primary: boolean }): ReactNode {
  const navigate = useNavigate()
  const [menu, setMenu] = useState<{ above: boolean; height: number }>()
  const [mainState, setMainState] = useState<RowState>()
  const [busy, setBusy] = useState(false)
  const close = useCallback(() => setMenu(undefined), [])
  const ref = useDismiss(!!menu, close)
  const { run, label, inDownloads } = useLinkActions(build)
  const uploads = build.uploads ?? [build]
  const preferred = uploads[0]
  // Without a fresh uploader check, links need a look before opening.
  const checked = preferred.uploader?.trust !== 'flagged' && !preferred.uploaderCleared && !preferred.uploaderSkipped
  const index = checked ? mainLink(preferred.links) : -1
  const direct = index >= 0 ? preferred.links[index] : undefined
  const action = direct && linkAction(direct)
  const existing = direct && action !== 'torrent' ? inDownloads(direct) : undefined
  const cls = `btn sm${primary && direct ? ' primary' : ''}`

  function toggle(): void {
    if (menu || !ref.current) return close()
    const rect = ref.current.getBoundingClientRect()
    const below = window.innerHeight - rect.bottom - 18
    const above = rect.top - 62
    setMenu({ above: below < 420 && above > below, height: Math.min(420, Math.max(above, below)) })
  }

  async function main(): Promise<void> {
    if (!direct) return toggle()
    if (existing) return void navigate('/downloads')
    setBusy(true)
    const next = await run(preferred, index)
    setBusy(false)
    setMainState(next)
    if (next?.kind === 'error' || next?.kind === 'choose') {
      if (!menu) toggle()
    } else if (next?.kind === 'done') {
      setTimeout(() => setMainState(undefined), 2500)
    }
  }

  if (!build.links.length) return <span className="build-muted">No links</span>

  const mainLabel = !direct ? 'Review links' : existing ? 'In Downloads' : mainState?.kind === 'done' ? 'Added' :
    action === 'download' ? 'Download' : action === 'torrent' ? 'Torrent' : 'Open'
  const mainIcon = !direct ? <AlertTriangle size={14} /> : busy ? <Spinner /> : mainState?.kind === 'done' || existing ? <Check size={14} /> :
    action === 'torrent' ? <Magnet size={14} /> : action === 'browser' ? <Globe size={14} /> : <Download size={14} />

  return (
    <div className="popover-anchor download-split" ref={ref}>
      <button
        className={`${cls} download-btn`}
        disabled={busy}
        onClick={() => void main()}
        title={direct ? [label(preferred, index), build.uploader?.name, direct.label, direct.note].filter(Boolean).join(', ') :
          preferred.uploaderSkipped ? 'Uploader badges are off. Look over the links before opening one.' : 'Review warnings before opening a link'}
      >
        {mainIcon}
        {mainLabel}
      </button>
      <button className={`${cls} download-options`} aria-expanded={!!menu} onClick={toggle}
        aria-label={`Uploads and mirrors for ${build.label}`} title="Uploads and mirrors">
        {uploads.length > 1 && uploads.length}
        <ChevronDown size={13} />
      </button>
      {menu && (
        <div className={`popover menu${menu.above ? ' above' : ''}`} style={{ maxHeight: menu.height }}>
          {mainState?.kind === 'error' && <p className="menu-note error top">{mainState.text}</p>}
          {uploads.map((upload, uploadIndex) => (
            <div className="upload-group" key={upload.id}>
              {uploadIndex === 0 && direct && uploads.length > 1 && <div className="upload-pick">Recommended</div>}
              <UploadInfo upload={upload} showPasswords />
              {upload.links.map((link, linkIndex) => (
                <LinkRow key={link.url} build={build} upload={upload} index={linkIndex} onDone={close} />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function BuildRow({ build, compared, primary }: { build: BuildCandidate; compared: boolean; primary: boolean }): ReactNode {
  const [expanded, setExpanded] = useState(false)
  const match = MATCH[build.match?.status ?? 'unknown']
  const matchLabel = build.match?.status === 'branch' ? 'Steam branch' : match.label
  const detail = compared && build.match && build.match.status !== 'unknown' ? build.match.detail : undefined
  const size = build.links.find((l) => l.size)?.size
  const hasDetails = !!(detail || build.notes || build.sourcePostUrl || build.uploader || build.uploaderCleared)

  return (
    <li className={`build-row${expanded ? ' expanded' : ''}`}>
      <div className={`build-line${hasDetails ? ' clickable' : ''}`} onClick={() => hasDetails && setExpanded((v) => !v)}>
        <button className="build-expand" disabled={!hasDetails} aria-expanded={expanded} aria-label={`Details for ${build.label}`}>
          {hasDetails && <ChevronRight size={15} />}
        </button>
        <span className="build-name" title={build.label}>
          {build.label}
          {build.version && build.label.startsWith('Build ') && <small className="build-alias">v{build.version}</small>}
          {!build.version && !build.buildId && build.postedAt && <small>{formatDate(build.postedAt)}</small>}
        </span>
        <span className="build-status">{compared && <span className={`badge ${match.tone}`} title={detail}>{matchLabel}</span>}</span>
        <span className="build-muted build-type">{build.flavor}</span>
        <span className="build-trust"><TrustBadge upload={build} /></span>
        <span className="build-muted num build-size">{size}</span>
        <span className="build-muted build-date">
          {build.postedAt && <time title={formatDate(build.postedAt)}>{formatRelative(build.postedAt)}</time>}
        </span>
        <span className="build-action" onClick={(e) => e.stopPropagation()}>
          <DownloadMenu build={build} primary={primary} />
        </span>
      </div>
      {expanded && (
        <div className="build-details">
          {(build.uploader || build.uploaderCleared) && <UploadInfo upload={build} />}
          {detail && <p>{detail}.</p>}
          {build.notes && <p>{build.notes}</p>}
          {build.passwords?.length ? (
            <p className="build-password">
              <span>Archive password</span>
              {build.passwords.map((password) => (
                <span key={password} className="build-password-value">
                  <code>{password}</code>
                  <CopyButton text={password} />
                </span>
              ))}
            </p>
          ) : null}
          {build.uploader && <p>Forum history does not verify file safety.</p>}
          {build.uploader?.profileUrl && (
            <button className="btn ghost sm" onClick={openExternal(build.uploader.profileUrl)}>
              View profile <ExternalLink size={12} />
            </button>
          )}
          {build.sourcePostUrl && (
            <button className="btn ghost sm" onClick={openExternal(build.sourcePostUrl)}>
              View post
              <ExternalLink size={12} />
            </button>
          )}
        </div>
      )}
    </li>
  )
}

const VISIBLE_VERSIONS = 4

function BuildTable({ builds, compared }: { builds: BuildCandidate[]; compared: boolean }): ReactNode {
  const releases = builds.filter((build) => !build.patchReason && (build.version || build.buildId))
  const unversioned = builds.filter((build) => !build.patchReason && !build.version && !build.buildId)
  const patches = builds.filter((build) => build.patchReason)
  const older = releases.slice(VISIBLE_VERSIONS)
  const anyUploader = builds.some((build) => !!(build.uploader || build.uploaderCleared))
  const skipped = builds.length > 0 && builds.every((build) => build.uploaderSkipped)
  const rows = (items: BuildCandidate[]) => (
    <ul className="build-list">
      {items.map((build) => <BuildRow key={build.id} build={build} compared={compared && !!(build.version || build.buildId)} primary={build === releases[0]} />)}
    </ul>
  )
  function section(items: BuildCandidate[], label: string, expanded = false): ReactNode {
    if (!items.length) return null
    return (
      <details className="build-section" open={expanded}>
        <summary><ChevronRight size={14} /><span className="when-closed">Show</span><span className="when-open">Hide</span>{items.length} {label}</summary>
        {rows(items)}
      </details>
    )
  }
  return (
    <div className={`build-table${anyUploader ? '' : ' no-trust'}`}>
      {skipped && (
        <p className="avail-note">
          {SKIPPED_NOTE}
          <Link to="/settings">Open Settings</Link>
        </p>
      )}
      <div className="build-line build-header" aria-hidden>
        <span />
        <span>Version</span>
        <span className="build-status">{compared ? 'Status' : ''}</span>
        <span className="build-type">Type</span>
        <span className="build-trust">Uploader</span>
        <span className="build-size">Size</span>
        <span className="build-date">Updated</span>
        <span />
      </div>
      {rows(releases.slice(0, VISIBLE_VERSIONS))}
      {section(older, older.length === 1 ? 'older version' : 'older versions')}
      {section(unversioned, unversioned.length === 1 ? 'unversioned post' : 'unversioned posts', !releases.length)}
      {section(patches, patches.length === 1 ? 'patch or fix' : 'patches and fixes')}
    </div>
  )
}

export const SCAN_DEPTH_OPTIONS: Array<{ value: ScanDepth; label: string }> = [
  { value: 25, label: 'Last 25 pages' },
  { value: 50, label: 'Last 50 pages' },
  { value: 100, label: 'Last 100 pages' },
  { value: 'all', label: 'Full scan' }
]

export function scanDepthToMaxPages(depth: ScanDepth): number | undefined {
  return depth === 'all' ? undefined : depth
}

interface CheckAvailabilityButtonProps {
  label: string
  runningLabel?: string
  running: boolean
  disabled?: boolean
  size?: 'md' | 'lg'
  /** Secondary once builds are on screen, so Download is the one primary action. */
  quiet?: boolean
  depth: ScanDepth
  onCheck(depth: ScanDepth): void
}

/** Primary availability button with a connected scan-depth dropdown arrow. */
export function CheckAvailabilityButton({
  label,
  runningLabel = 'Checking…',
  running,
  disabled,
  size = 'md',
  quiet = false,
  depth,
  onCheck
}: CheckAvailabilityButtonProps): ReactNode {
  const [open, setOpen] = useState(false)
  const [confirmFull, setConfirmFull] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const ref = useDismiss(open, close)
  // A full scan can read hundreds of pages from a donation-funded forum, so it asks first.
  const start = (next: ScanDepth): void => {
    setOpen(false)
    if (next === 'all') setConfirmFull(true)
    else onCheck(next)
  }
  const current = SCAN_DEPTH_OPTIONS.find((option) => option.value === depth) ?? SCAN_DEPTH_OPTIONS[0]
  const cls = `btn${quiet ? ' quiet' : ' primary'}${size === 'lg' ? ' lg' : ''}`
  const isDisabled = !!(disabled || running)

  return (
    <div className="popover-anchor check-split" ref={ref}>
      <button
        type="button"
        className={`${cls} check-btn`}
        disabled={isDisabled}
        title={current.label}
        onClick={() => start(depth)}
      >
        <PackageSearch size={size === 'lg' ? 17 : 16} />
        {running ? runningLabel : label}
      </button>
      <button
        type="button"
        className={`${cls} check-options`}
        disabled={isDisabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Scan depth: ${current.label}`}
        title={`Scan depth: ${current.label}`}
        onClick={() => setOpen((v) => !v)}
      >
        <ChevronDown size={size === 'lg' ? 15 : 14} />
      </button>
      {open && (
        <div role="menu" aria-label="Scan depth" className="popover select-menu check-menu">
          {SCAN_DEPTH_OPTIONS.map((option) => {
            const selected = option.value === depth
            return (
              <button
                key={String(option.value)}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                className={`check-menu-item${selected ? ' selected' : ''}`}
                onClick={() => start(option.value)}
              >
                <span>{option.label}</span>
                {selected && <Check size={14} />}
              </button>
            )
          })}
        </div>
      )}
      {confirmFull && (
        <Dialog
          title="Scan every page?"
          sub="Big topics can have hundreds of pages."
          onClose={() => setConfirmFull(false)}
          footer={
            <>
              <span className="spacer" />
              <button className="btn" onClick={() => setConfirmFull(false)}>
                Cancel
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  setConfirmFull(false)
                  onCheck('all')
                }}
              >
                Scan every page
              </button>
            </>
          }
        >
          <p>
            Scout reads cs.rin.ru slowly, about one page every two seconds after the first few, so the forum is not
            overloaded. A full scan of a large topic can take several minutes. The newest pages usually have the
            current builds.
          </p>
        </Dialog>
      )}
    </div>
  )
}

interface AvailabilityPanelProps {
  state: CheckState
  onRun(): void
  onCancel(): void
  /** Lets the user switch to one of the runner-up topics. */
  onCheckTopic?(topic: ForumTopic): void
  /** Game name, used for the "search forums manually" fallback. */
  searchHint?: string
  /** The Steam game, used to name downloads. Falls back to the topic. */
  game?: GameRef
}

export function AvailabilityPanel({ state, onRun, onCancel, onCheckTopic, searchHint, game }: AvailabilityPanelProps): ReactNode {
  const navigate = useNavigate()
  const { login } = useAuthActions()

  if (state.status === 'idle') return null

  const done = state.status === 'done'
  const result = done ? state.result : state.status === 'running' ? state.partial : undefined
  const topicName = result?.topic?.title.replace(/^\s*(?:\[[^\]]*\]\s*)+/, '').trim()
  const gameRef: GameRef = {
    name: game?.name || topicName || 'Unknown game',
    appId: game?.appId ?? result?.topic?.appId
  }

  return (
    <section className="avail" aria-live="polite" aria-busy={state.status === 'running'}>
      <header className="avail-head">
        <h3>Availability on cs.rin.ru</h3>
        {result?.mock && (
          <Link to="/settings" className="badge warning" title="Sample data is on in Settings">
            Sample data
          </Link>
        )}
        {result && (
          <span className="meta">
            {done && result.scannedPages !== undefined && result.totalPages !== undefined && result.scannedPages < result.totalPages && (
              <span>Last {result.scannedPages} of {result.totalPages} pages</span>
            )}
            {done && <span>Checked {formatRelative(result.checkedAt)}</span>}
            {result.topic && (
              <button className="btn outline sm" onClick={openExternal(result.topic.url)} title={result.topic.title}>
                Open topic
                <ExternalLink size={12} />
              </button>
            )}
            {done && (
              <button className="icon-btn framed tip-end" onClick={onRun} aria-label="Check again" data-tip="Check again">
                <RotateCw size={14} />
              </button>
            )}
          </span>
        )}
      </header>

      {state.status === 'running' && (
        <>
          {typeof state.progress === 'number' && state.progress > 0 && state.progress < 1 ? (
            <div className="progress-track determinate">
              <span style={{ width: `${Math.round(state.progress * 100)}%` }} />
            </div>
          ) : (
            <div className="progress-track" />
          )}
          <div className={`avail-progress${state.partial ? ' compact' : ''}`}>
            <Spinner />
            <span>
              <span className="stage">{state.stage}</span>
              {state.detail && <span className="detail">{state.detail}</span>}
            </span>
            <button
              className="btn sm ghost"
              onClick={onCancel}
              title={state.partial ? 'Stop scanning older pages and keep builds found so far' : 'Cancel check'}
            >
              {state.partial ? 'Stop' : 'Cancel'}
            </button>
          </div>
        </>
      )}

      {state.status === 'failed' && (
        <StatePanel
          compact
          icon={<AlertTriangle size={28} />}
          title="The check could not run"
          actions={
            <button className="btn" onClick={onRun}>
              Try again
            </button>
          }
        >
          {state.error.message}
        </StatePanel>
      )}

      {done && result?.status === 'not-found' && (
        <StatePanel
          compact
          icon={<SearchX size={28} />}
          title="No builds found"
          actions={
            searchHint ? (
              <button className="btn" onClick={() => navigate(`/forums?q=${encodeURIComponent(searchHint)}`)}>
                Search the forum manually
              </button>
            ) : undefined
          }
        >
          {result.message ?? 'cs.rin.ru has no topic for this game yet.'}
        </StatePanel>
      )}

      {result?.status === 'login-required' && (
        <StatePanel
          compact
          icon={<LogIn size={28} />}
          title="Sign in to see download links"
          actions={
            <button
              className="btn primary"
              disabled={login.isPending}
              onClick={() =>
                login.mutate(undefined, {
                  onSuccess: (s) => {
                    if (s.state === 'signed-in') onRun()
                  }
                })
              }
            >
              {login.isPending ? 'Waiting for sign-in…' : 'Sign in to cs.rin.ru'}
            </button>
          }
        >
          {result.message ?? 'cs.rin.ru only shows links to signed-in members. A browser window opens for you to log in.'}
        </StatePanel>
      )}

      {result?.status === 'error' && (
        <StatePanel
          compact
          icon={<AlertTriangle size={28} />}
          title="Check failed"
          actions={
            <>
              <button className="btn" onClick={onRun}>
                Try again
              </button>
              <Link className="btn ghost" to="/settings">
                Settings
              </Link>
            </>
          }
        >
          {result.message}
        </StatePanel>
      )}

      {result?.status === 'found' && (
        <GameContext.Provider value={gameRef}>
          <BuildTable builds={result.builds} compared={!!result.buildInfo} />
        </GameContext.Provider>
      )}

      {result && result.otherTopics.length > 0 && onCheckTopic && (
        <div className="avail-other">
          <h4>Wrong topic? Check another</h4>
          <ul>
            {result.otherTopics.map((t) => (
              <li key={t.id}>
                <button onClick={() => onCheckTopic(t)}>
                  <span className="topic">{t.title}</span>
                  {t.forumName && <span className="forum">{t.forumName}</span>}
                  <ChevronRight size={14} />
                </button>
              </li>
            ))}
            {searchHint && (
              <li>
                <button onClick={() => navigate(`/forums?q=${encodeURIComponent(searchHint)}`)}>
                  <span className="topic">Search the forum yourself</span>
                  <ChevronRight size={14} />
                </button>
              </li>
            )}
          </ul>
        </div>
      )}
    </section>
  )
}
