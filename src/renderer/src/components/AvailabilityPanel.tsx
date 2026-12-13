import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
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
import type { BuildCandidate, BuildMatchStatus, DownloadLink, ForumTopic, LinkKind } from '@shared/types'
import { api } from '@renderer/lib/api'
import { formatDate, formatRelative, hostOf } from '@renderer/lib/format'
import { useAuthActions, type CheckState } from '@renderer/lib/useAvailability'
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

function useDismiss(open: boolean, close: () => void): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, close])
  return ref
}

/** One click when there is a single link, a mirror picker when there are several. */
function DownloadMenu({ links, primary }: { links: DownloadLink[]; primary: boolean }): ReactNode {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const ref = useDismiss(open, close)
  const cls = `btn sm download-btn${primary ? ' primary' : ''}`

  if (!links.length) return <span className="build-muted">No links</span>

  if (links.length === 1) {
    return (
      <button className={cls} onClick={openExternal(links[0].url)} title={links[0].url}>
        <Download size={14} />
        Download
      </button>
    )
  }

  return (
    <div className="popover-anchor" ref={ref}>
      <button className={cls} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Download size={14} />
        Download
        <ChevronDown size={13} />
      </button>
      {open && (
        <div className="popover menu" role="menu">
          {links.map((l) => (
            <div key={l.url} className="menu-item">
              <button
                role="menuitem"
                className="menu-main"
                title={l.url}
                onClick={(e) => {
                  openExternal(l.url)(e)
                  close()
                }}
              >
                <span className="kind">{KIND_ICON[l.kind]}</span>
                <span className="menu-label">
                  {l.label}
                  <small>{[l.host ?? (l.kind === 'magnet' ? '' : hostOf(l.url)), l.note].filter(Boolean).join(', ')}</small>
                </span>
                {l.size && <span className="menu-size num">{l.size}</span>}
              </button>
              <CopyButton text={l.url} />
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
  const hasDetails = !!(detail || build.notes || build.sourcePostUrl)

  return (
    <li className={`build-row${expanded ? ' expanded' : ''}`}>
      <div className={`build-line${hasDetails ? ' clickable' : ''}`} onClick={() => hasDetails && setExpanded((v) => !v)}>
        <span className="build-expand" aria-hidden>
          {hasDetails && <ChevronRight size={15} />}
        </span>
        <span className="build-name" title={build.label}>
          {build.label}
        </span>
        <span>{compared && <span className={`badge ${match.tone}`} title={detail}>{matchLabel}</span>}</span>
        <span className="build-muted build-type">{build.flavor}</span>
        <span className="build-muted num build-size">{size}</span>
        <span className="build-muted build-date">
          {build.postedAt && <time title={formatDate(build.postedAt)}>{formatRelative(build.postedAt)}</time>}
        </span>
        <span className="build-action" onClick={(e) => e.stopPropagation()}>
          <DownloadMenu links={build.links} primary={primary} />
        </span>
      </div>
      {expanded && (
        <div className="build-details">
          {detail && <p>{detail}.</p>}
          {build.notes && <p>{build.notes}</p>}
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
        <div className="build-table">
          <div className="build-line build-header" aria-hidden>
            <span />
            <span>Version</span>
            <span>{result.buildInfo ? 'Status' : ''}</span>
            <span className="build-type">Type</span>
            <span className="build-size">Size</span>
            <span className="build-date">Posted</span>
            <span />
          </div>
          <ul className="build-list">
            {result.builds.map((b, i) => (
              <BuildRow key={b.id} build={b} compared={!!result.buildInfo} primary={i === 0} />
            ))}
          </ul>
        </div>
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
