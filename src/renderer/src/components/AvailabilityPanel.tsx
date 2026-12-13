import { useCallback, useState, type ReactNode } from 'react'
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
  Link2,
  LogIn,
  Magnet,
  RotateCw,
  SearchX
} from 'lucide-react'
import type { BuildCandidate, BuildMatchStatus, BuildUpload, ForumTopic, LinkKind, Uploader } from '@shared/types'
import { api } from '@renderer/lib/api'
import { formatDate, formatRelative, hostOf } from '@renderer/lib/format'
import { useAuthActions, type CheckState } from '@renderer/lib/useAvailability'
import { useDismiss } from '@renderer/lib/useDismiss'
import { Spinner, StatePanel } from './ui'

const MATCH: Record<BuildMatchStatus, { label: string; tone: string }> = {
  latest: { label: 'Latest', tone: 'success' },
  'likely-latest': { label: 'Likely latest', tone: 'success' },
  newer: { label: 'Newer than Steam', tone: 'info' },
  branch: { label: 'Steam branch', tone: 'info' },
  older: { label: 'Older build', tone: 'warning' },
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
      title={copied ? 'Copied' : 'Copy link'}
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

function TrustBadge({ uploader }: { uploader: Uploader }): ReactNode {
  const { label, tone } = TRUST[uploader.trust]
  return <span className={`badge ${tone}`} title={uploader.reasons.join('\n')}>{label}</span>
}

function UploadInfo({ upload }: { upload: BuildUpload }): ReactNode {
  const { uploader, postedAt, flavor, patchReason } = upload
  return (
    <div className="upload-info">
      <div className="upload-meta">
        <strong>{uploader?.name ?? 'Unknown uploader'}</strong>
        {uploader && <TrustBadge uploader={uploader} />}
        {postedAt && <time>{formatDate(postedAt)}</time>}
      </div>
      <div className="upload-meta">
        <span>{flavor ?? 'Type unknown'}</span>
        <span>{upload.links.find((link) => link.size)?.size ?? 'Size unknown'}</span>
        {patchReason && patchReason !== flavor && <span>{patchReason}</span>}
      </div>
      {uploader && <p>{uploader.reasons.join(', ')}</p>}
    </div>
  )
}

function DownloadMenu({ build, primary }: { build: BuildCandidate; primary: boolean }): ReactNode {
  const [menu, setMenu] = useState<{ above: boolean; height: number }>()
  const close = useCallback(() => setMenu(undefined), [])
  const ref = useDismiss(!!menu, close)
  const uploads = build.uploads ?? [build]
  const direct = build.uploader?.trust !== 'flagged' && build.links.find((link) => !link.hostWarning)
  const cls = `btn sm${primary && direct ? ' primary' : ''}`

  function toggle(): void {
    if (menu || !ref.current) return close()
    const rect = ref.current.getBoundingClientRect()
    const below = window.innerHeight - rect.bottom - 18
    const above = rect.top - 62
    setMenu({ above: below < 420 && above > below, height: Math.min(420, Math.max(above, below)) })
  }

  if (!build.links.length) return <span className="build-muted">No links</span>

  return (
    <div className="popover-anchor download-split" ref={ref}>
      <button
        className={`${cls} download-btn`}
        onClick={direct ? openExternal(direct.url) : toggle}
        title={direct ? [build.uploader?.name, direct.label, direct.note].filter(Boolean).join(', ') : 'Review warnings before opening a link'}
      >
        {direct ? <Download size={14} /> : <AlertTriangle size={14} />}
        {direct ? 'Download' : 'Review links'}
      </button>
      <button className={`${cls} download-options`} aria-expanded={!!menu} onClick={toggle}
        aria-label={`Uploads and mirrors for ${build.label}`} title="Uploads and mirrors">
        {uploads.length > 1 && uploads.length}
        <ChevronDown size={13} />
      </button>
      {menu && (
        <div className={`popover menu${menu.above ? ' above' : ''}`} style={{ maxHeight: menu.height }}>
          {uploads.map((upload, index) => (
            <div className="upload-group" key={upload.id}>
              {index === 0 && direct && uploads.length > 1 && <div className="upload-pick">Recommended</div>}
              <UploadInfo upload={upload} />
              {upload.links.map((link) => (
                <div key={link.url} className="menu-item">
                  <button className="menu-main" title={link.url} onClick={(event) => {
                    openExternal(link.url)(event)
                    close()
                  }}>
                    <span className="kind">{KIND_ICON[link.kind]}</span>
                    <span className="menu-label">
                      {link.label}
                      {link.kind === 'torrent' && <small>{link.host ?? hostOf(link.url)}</small>}
                      {link.note && <small className={link.hostWarning ? 'host-warning' : ''}>{link.note}</small>}
                    </span>
                    {link.size && <span className="menu-size num">{link.size}</span>}
                  </button>
                  <CopyButton text={link.url} />
                </div>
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
  const hasDetails = !!(detail || build.notes || build.sourcePostUrl || build.uploader)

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
        <span className="build-trust">{build.uploader && <TrustBadge uploader={build.uploader} />}</span>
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
          {build.uploader && <UploadInfo upload={build} />}
          {detail && <p>{detail}.</p>}
          {build.notes && <p>{build.notes}</p>}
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
    <div className="build-table">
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

interface AvailabilityPanelProps {
  state: CheckState
  onRun(): void
  onCancel(): void
  /** Lets the user switch to one of the runner-up topics. */
  onCheckTopic?(topic: ForumTopic): void
  /** Game name, used for the "search forums manually" fallback. */
  searchHint?: string
}

export function AvailabilityPanel({ state, onRun, onCancel, onCheckTopic, searchHint }: AvailabilityPanelProps): ReactNode {
  const navigate = useNavigate()
  const { login } = useAuthActions()

  if (state.status === 'idle') return null

  const result = state.status === 'done' ? state.result : undefined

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
            <span>Checked {formatRelative(result.checkedAt)}</span>
            {result.topic && (
              <button className="btn ghost sm" onClick={openExternal(result.topic.url)} title={result.topic.title}>
                Open topic
                <ExternalLink size={12} />
              </button>
            )}
            <button className="icon-btn" onClick={onRun} aria-label="Check again" title="Check again">
              <RotateCw size={14} />
            </button>
          </span>
        )}
      </header>

      {state.status === 'running' && (
        <>
          <div className="progress-track" />
          <div className="avail-progress">
            <Spinner />
            <span>
              <span className="stage">{state.stage}</span>
              {state.detail && <span className="detail">{state.detail}</span>}
            </span>
            <button className="btn sm ghost" onClick={onCancel}>
              Cancel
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

      {result?.status === 'not-found' && (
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
        <BuildTable builds={result.builds} compared={!!result.buildInfo} />
      )}

      {result && result.otherTopics.length > 0 && onCheckTopic && (
        <div className="avail-other">
          <h4>Wrong topic? Try another</h4>
          <ul>
            {result.otherTopics.map((t) => (
              <li key={t.id}>
                <button onClick={() => onCheckTopic(t)}>
                  <span>{t.title}</span>
                  {t.forumName && <span className="forum">{t.forumName}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
