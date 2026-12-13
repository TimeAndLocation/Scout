import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import {
  AlertTriangle,
  Check,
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

function LinkRow({ link }: { link: DownloadLink }): ReactNode {
  const host = link.host ?? (link.kind === 'magnet' ? '' : hostOf(link.url))
  return (
    <li className="link-row">
      <span className="kind">{KIND_ICON[link.kind]}</span>
      <span className="name" title={link.url}>
        {link.label}
        {link.note && <small>{link.note}</small>}
      </span>
      <span className="host">{host}</span>
      <span className="size num">{link.size}</span>
      <span className="actions">
        <CopyButton text={link.url} />
        <button className="icon-btn" title="Open link" aria-label="Open link" onClick={openExternal(link.url)}>
          <ExternalLink size={15} />
        </button>
      </span>
    </li>
  )
}

function BuildRow({ build, compared }: { build: BuildCandidate; compared: boolean }): ReactNode {
  const match = MATCH[build.match?.status ?? 'unknown']
  const matchLabel = build.match?.status === 'branch' && build.match.branch ? `Branch ${build.match.branch}` : match.label
  const detail = compared && build.match && build.match.status !== 'unknown' ? build.match.detail : undefined
  const ids = [
    build.buildId && !build.label.includes(build.buildId) ? `Build ${build.buildId}` : undefined,
    build.version && !build.label.includes(build.version) ? `Version ${build.version}` : undefined
  ].filter(Boolean)

  return (
    <li className="build">
      <div className="build-head">
        <span className="build-label">{build.label}</span>
        {compared && <span className={`badge ${match.tone}`}>{matchLabel}</span>}
        {build.flavor && <span className="badge">{build.flavor}</span>}
        <span className="build-aside">
          {build.postedAt && <time title={formatDate(build.postedAt)}>{formatRelative(build.postedAt)}</time>}
          {build.sourcePostUrl && (
            <button
              className="icon-btn"
              title="Open the forum post"
              aria-label="Open the forum post"
              onClick={openExternal(build.sourcePostUrl)}
            >
              <ExternalLink size={14} />
            </button>
          )}
        </span>
      </div>

      {(detail || build.notes || ids.length > 0) && (
        <p className="build-desc">
          {ids.length > 0 && <span className="num">{ids.join(', ')}. </span>}
          {detail && <>{detail}. </>}
          {build.notes}
        </p>
      )}

      {build.links.length > 0 ? (
        <ul className="link-table">
          {build.links.map((l) => (
            <LinkRow key={l.url} link={l} />
          ))}
        </ul>
      ) : (
        <p className="build-desc">No download links in this post.</p>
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
        <ul className="build-list">
          {result.builds.map((b) => (
            <BuildRow key={b.id} build={b} compared={!!result.buildInfo} />
          ))}
        </ul>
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
