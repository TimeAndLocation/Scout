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
  MessageSquareText,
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
  filehost: <Link2 size={16} />,
  torrent: <FileDown size={16} />,
  magnet: <Magnet size={16} />,
  direct: <Download size={16} />,
  other: <ExternalLink size={16} />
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
  const host = link.host ?? (link.kind === 'magnet' ? 'Magnet link' : hostOf(link.url))
  const sub = [host, link.size, link.note].filter(Boolean).join(' · ')
  return (
    <li className="link-row">
      <span className="kind">{KIND_ICON[link.kind]}</span>
      <span className="name">
        <strong>{link.label}</strong>
        <small title={link.url}>{sub}</small>
      </span>
      <span className="actions">
        <CopyButton text={link.url} />
        <button className="btn sm" onClick={() => void api.openExternal(link.url)}>
          Open
          <ExternalLink size={12} />
        </button>
      </span>
    </li>
  )
}

function BuildRow({ build, compared }: { build: BuildCandidate; compared: boolean }): ReactNode {
  const match = MATCH[build.match?.status ?? 'unknown']
  const matchLabel = build.match?.status === 'branch' && build.match.branch ? `Branch: ${build.match.branch}` : match.label
  return (
    <li className="build">
      <div className="build-top">
        <span className="build-label">{build.label}</span>
        {compared && <span className={`pill ${match.tone}`}>{matchLabel}</span>}
        {build.flavor && <span className="tag">{build.flavor}</span>}
      </div>
      <div className="build-meta">
        {build.buildId && !build.label.includes(build.buildId) && <span className="num">Build {build.buildId}</span>}
        {build.version && !build.label.includes(build.version) && <span>Version {build.version}</span>}
        {build.postedAt && <span title={formatDate(build.postedAt)}>Posted {formatRelative(build.postedAt)}</span>}
        {build.sourcePostUrl && (
          <a href={build.sourcePostUrl} onClick={(e) => (e.preventDefault(), void api.openExternal(build.sourcePostUrl!))}>
            Source post
          </a>
        )}
      </div>
      {build.match && build.match.status !== 'unknown' && <p className="build-match">{build.match.detail}</p>}
      {build.notes && <p className="build-notes">{build.notes}</p>}
      {build.links.length > 0 ? (
        <ul className="link-list">
          {build.links.map((l) => (
            <LinkRow key={l.url} link={l} />
          ))}
        </ul>
      ) : (
        <p className="build-notes">No download links in this post.</p>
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
          <Link to="/settings" className="pill warning" title="Sample data is on in Settings">
            Sample data
          </Link>
        )}
        {result && (
          <span className="meta">
            <span>Checked {formatRelative(result.checkedAt)}</span>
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
            <>
              {searchHint && (
                <button className="btn" onClick={() => navigate(`/forums?q=${encodeURIComponent(searchHint)}`)}>
                  Search the forum manually
                </button>
              )}
            </>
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
        <>
          <div className="avail-summary">
            {result.topic && (
              <span>
                Topic{' '}
                <a
                  href={result.topic.url}
                  onClick={(e) => (e.preventDefault(), void api.openExternal(result.topic!.url))}
                >
                  {result.topic.title}
                  <ExternalLink size={12} />
                </a>
              </span>
            )}
            {result.buildInfo?.publicBuildId && (
              <span>
                Steam build <strong className="num">{result.buildInfo.publicBuildId}</strong>
                {result.buildInfo.publicUpdatedAt && <>, updated {formatDate(result.buildInfo.publicUpdatedAt)}</>}
              </span>
            )}
            {!result.buildInfo && <span>Not linked to a Steam game, so versions can't be compared</span>}
            <span>
              {result.builds.length} build{result.builds.length === 1 ? '' : 's'}
            </span>
          </div>
          <ul className="build-list">
            {result.builds.map((b) => (
              <BuildRow key={b.id} build={b} compared={!!result.buildInfo} />
            ))}
          </ul>
        </>
      )}

      {result && result.otherTopics.length > 0 && onCheckTopic && (
        <div className="avail-other">
          <span className="page-sub">Wrong topic? Check one of these instead:</span>
          <ul>
            {result.otherTopics.map((t) => (
              <li key={t.id}>
                <button onClick={() => onCheckTopic(t)}>
                  <MessageSquareText size={14} />
                  {t.title}
                  {t.forumName && <span className="page-sub">· {t.forumName}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
