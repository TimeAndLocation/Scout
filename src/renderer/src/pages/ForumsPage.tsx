import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ChevronRight, ExternalLink, History, Link2, LogIn, Search, SearchX, X } from 'lucide-react'
import { DEFAULT_SCAN_DEPTH, type ForumTopic, type ScanDepth } from '@shared/types'
import { api, errorInfo } from '@renderer/lib/api'
import { formatCompact, formatDay, formatNumber, formatRelative } from '@renderer/lib/format'
import { useAuthActions, useAvailabilityCheck } from '@renderer/lib/useAvailability'
import { useLibrary } from '@renderer/lib/library'
import { useSetCrumb } from '@renderer/lib/crumb'
import { AvailabilityPanel, CheckAvailabilityButton, scanDepthToMaxPages } from '@renderer/components/AvailabilityPanel'
import { Spinner, StatePanel } from '@renderer/components/ui'

const RECENT_KEY = 'forums.recent'

function readRecent(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string').slice(0, 6) : []
  } catch {
    return []
  }
}

function rememberSearch(q: string): void {
  try {
    const next = [q, ...readRecent().filter((item) => item.toLowerCase() !== q.toLowerCase())].slice(0, 6)
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    // Storage can be unavailable; recent searches are only a convenience.
  }
}

const TOPIC_URL = /^https?:\/\/(www\.)?cs\.rin\.ru\/forum\/viewtopic\.php\?\S+$/i

function topicFromUrl(url: string): ForumTopic {
  const u = new URL(url)
  const id = u.searchParams.get('t') ?? u.searchParams.get('p') ?? url
  return { id: `url:${id}`, title: `Topic ${id}`, url }
}

function TopicDetail({ topic }: { topic: ForumTopic }): ReactNode {
  const check = useAvailabilityCheck(`topic:${topic.url}`)
  const [scanDepth, setScanDepth] = useState<ScanDepth>(DEFAULT_SCAN_DEPTH)
  const run = (depth: ScanDepth = scanDepth): void => {
    setScanDepth(depth)
    void check.run((id) => api.availability.checkTopic(id, { url: topic.url, title: topic.title, appId: topic.appId, maxPages: scanDepthToMaxPages(depth) }))
  }
  const running = check.state.status === 'running'

  return (
    <div>
      <div className="topic-head">
        <div className="topic-title-row">
          <h2>{topic.title}</h2>
        </div>
        {(topic.forumName || topic.replies !== undefined) && (
          <p className="m">
            {topic.forumName && <span>{topic.forumName}</span>}
            {topic.replies !== undefined && <span className="num">{formatNumber(topic.replies)} replies</span>}
          </p>
        )}
        <div className="actions">
          <CheckAvailabilityButton
            label={check.state.status === 'done' ? 'Check again' : 'Check this topic'}
            running={running}
            depth={scanDepth}
            onCheck={run}
          />
          <button className="btn outline" onClick={() => void api.openExternal(topic.url)}>
            Open on cs.rin.ru
            <ExternalLink size={13} />
          </button>
        </div>
      </div>
      {check.state.status === 'idle' && (
        <section className="topic-card" aria-label="About this topic">
          <dl className="kv">
            <dt>Status</dt>
            <dd>Not checked yet</dd>
            {topic.author && (
              <>
                <dt>Started by</dt>
                <dd>{topic.author}</dd>
              </>
            )}
            {topic.views !== undefined && (
              <>
                <dt>Views</dt>
                <dd className="num">{formatNumber(topic.views)}</dd>
              </>
            )}
            {topic.lastPostAt && (
              <>
                <dt>Last post</dt>
                <dd>{formatDay(topic.lastPostAt)}</dd>
              </>
            )}
          </dl>
          <p className="topic-hint">
            A check lists the builds in this topic with their versions, sizes and download links. Scout reads the newest pages first, so recent
            uploads show up even in long topics.
          </p>
        </section>
      )}
      {check.state.status === 'idle' && (
        <section className="topic-preview" aria-label="Builds">
          <div className="topic-preview-head" aria-hidden>
            <span>Version</span>
            <span>Status</span>
            <span>Type</span>
            <span>Size</span>
            <span>Updated</span>
          </div>
          <p className="topic-preview-empty">Run a check to list the builds in this topic.</p>
        </section>
      )}
      <AvailabilityPanel state={check.state} onRun={() => run()} onCancel={check.cancel} />
    </div>
  )
}

function SearchError({ error, onRetry }: { error: unknown; onRetry(): void }): ReactNode {
  const { login } = useAuthActions()
  const info = errorInfo(error)
  if (info.code === 'LOGIN_REQUIRED') {
    return (
      <StatePanel
        compact
        icon={<LogIn size={26} />}
        title="Sign in to search"
        actions={
          <button className="btn primary" onClick={() => login.mutate(undefined, { onSuccess: onRetry })}>
            Sign in to cs.rin.ru
          </button>
        }
      >
        {info.message}
      </StatePanel>
    )
  }
  return (
    <StatePanel
      compact
      icon={<AlertTriangle size={26} />}
      title="Search failed"
      actions={
        <>
          <button className="btn" onClick={onRetry}>
            Try again
          </button>
          {info.code === 'NOT_IMPLEMENTED' && (
            <Link className="btn ghost" to="/settings">
              Settings
            </Link>
          )}
        </>
      }
    >
      {info.message}
    </StatePanel>
  )
}

export function ForumsPage(): ReactNode {
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const selectedId = params.get('t')
  const [input, setInput] = useState(q)
  useEffect(() => setInput(q), [q])
  const library = useLibrary()

  const isUrl = TOPIC_URL.test(q.trim())

  const search = useQuery({
    queryKey: ['forums', q],
    queryFn: () => api.availability.searchForums(q),
    enabled: !!q.trim() && !isUrl,
    staleTime: 5 * 60_000,
    retry: false
  })

  const topics = useMemo<ForumTopic[]>(
    () => (isUrl ? [topicFromUrl(q.trim())] : (search.data ?? [])),
    [isUrl, q, search.data]
  )
  const selected = topics.find((t) => t.id === selectedId) ?? topics[0]
  // "Forum search / Hades" in the title bar once a search is open.
  useSetCrumb(q.trim() ? (isUrl ? (selected?.title ?? 'Topic link') : q.trim()) : '')

  const searchFor = (value: string): void => {
    if (!value) return
    rememberSearch(value)
    setParams(new URLSearchParams({ q: value }))
  }
  const submit = (): void => searchFor(input.trim())

  const select = (t: ForumTopic): void => {
    const next = new URLSearchParams(params)
    next.set('t', t.id)
    setParams(next, { replace: true })
  }

  const searchForm = (
    <form
      className="search-field"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      {TOPIC_URL.test(input.trim()) ? <Link2 size={18} /> : <Search size={18} />}
      <input
        className="input"
        type="search"
        placeholder="Game title or topic link"
        aria-label="Search cs.rin.ru"
        value={input}
        autoFocus={!q}
        onChange={(e) => setInput(e.target.value)}
      />
      {input && (
        <button type="button" className="icon-btn clear" aria-label="Clear search" onClick={() => setInput('')}>
          <X size={15} />
        </button>
      )}
    </form>
  )

  if (!q.trim()) {
    const recent = readRecent()
    const seen = new Set<string>()
    // Every library game not already a recent search, most recently played first.
    const fromLibrary = [...library]
      .sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0) || a.name.localeCompare(b.name))
      .filter((game) => !seen.has(game.name) && !!seen.add(game.name))
      .filter((game) => !recent.some((item) => item.toLowerCase() === game.name.toLowerCase()))
      .slice(0, 9)
    return (
      <div className="page forums-start">
        <div className="forums-start-inner">
        <header className="page-header">
          <h1 className="page-title">Forum search</h1>
        </header>
        {searchForm}
        <p className="forums-help">
          Search cs.rin.ru when the store check picks the wrong topic, or paste a topic link to check it directly.
        </p>
        {fromLibrary.length > 0 && (
          <section className="forums-recent">
            <h2 className="section-title">
              From your library <span className="section-note">Recently played first</span>
            </h2>
            <ul>
              {fromLibrary.map((game) => (
                <li key={game.id}>
                  <button onClick={() => searchFor(game.name)}>
                    {game.art?.icon ? <img className="forums-icon" src={game.art.icon} alt="" /> : <Search size={15} />}
                    <span>{game.name}</span>
                    <ChevronRight size={14} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {recent.length > 0 && (
          <section className="forums-recent">
            <h2 className="section-title">Recent searches</h2>
            <ul>
              {recent.map((item) => (
                <li key={item}>
                  <button onClick={() => searchFor(item)}>
                    <History size={15} />
                    <span>{item}</span>
                    <ChevronRight size={14} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        </div>
      </div>
    )
  }

  let list: ReactNode
  if (search.isFetching && !search.data) {
    list = (
      <div className="state compact">
        <Spinner />
      </div>
    )
  } else if (search.isError) {
    list = <SearchError error={search.error} onRetry={() => void search.refetch()} />
  } else if (!topics.length) {
    list = (
      <StatePanel compact icon={<SearchX size={26} />} title="No topics found">
        Try the game's original title or fewer words.
      </StatePanel>
    )
  } else {
    list = (
      <>
        {!isUrl && <p className="forums-count num">{topics.length === 1 ? '1 topic' : `${topics.length} topics`}</p>}
        {topics.map((t) => (
          <button key={t.id} className="topic-row" aria-current={t.id === selected?.id} onClick={() => select(t)}>
            <span className="t">{t.title}</span>
            <span className="m">
              {t.forumName && <span>{t.forumName}</span>}
              {t.replies !== undefined && <span className="num">{formatCompact(t.replies)} replies</span>}
              {t.lastPostAt && <span title={`Last post ${formatRelative(t.lastPostAt)}`}>{formatRelative(t.lastPostAt)}</span>}
            </span>
          </button>
        ))}
      </>
    )
  }

  return (
    <div className="forums">
      <div className="forums-list">
        <div className="forums-list-head">
          <header className="page-header">
            <h1 className="page-title">Forum search</h1>
          </header>
          {searchForm}
        </div>
        <div className="forums-results">{list}</div>
      </div>

      <div className="forums-detail">
        {selected ? (
          <TopicDetail key={selected.url} topic={selected} />
        ) : (
          <StatePanel title="Select a topic to see its builds" />
        )}
      </div>
    </div>
  )
}
