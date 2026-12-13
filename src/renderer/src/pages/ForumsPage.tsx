import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ChevronRight, ExternalLink, History, Link2, LogIn, Search, SearchX, X } from 'lucide-react'
import { DEFAULT_SCAN_DEPTH, type ForumTopic, type ScanDepth } from '@shared/types'
import { api, errorInfo } from '@renderer/lib/api'
import { formatCompact, formatRelative } from '@renderer/lib/format'
import { useAuthActions, useAvailabilityCheck } from '@renderer/lib/useAvailability'
import { useLibrary } from '@renderer/lib/library'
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
        <h2>{topic.title}</h2>
        <div className="m">
          {topic.forumName && <span>{topic.forumName}</span>}
          {topic.author && <span>by {topic.author}</span>}
          {topic.replies !== undefined && <span className="num">{formatCompact(topic.replies)} replies</span>}
          {topic.views !== undefined && <span className="num">{formatCompact(topic.views)} views</span>}
          {topic.lastPostAt && <span>Last post {formatRelative(topic.lastPostAt)}</span>}
        </div>
        <div className="actions">
          <CheckAvailabilityButton
            label={check.state.status === 'done' ? 'Check again' : 'Check this topic'}
            running={running}
            depth={scanDepth}
            onCheck={run}
          />
          <button className="btn ghost" onClick={() => void api.openExternal(topic.url)}>
            Open on cs.rin.ru
            <ExternalLink size={13} />
          </button>
        </div>
      </div>
      {check.state.status === 'idle' && (
        <p className="topic-hint">Check this topic to list its builds, versions and download links. Scout reads the newest pages first.</p>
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
    const fromLibrary = [...new Set(library.map((game) => game.name))]
      .filter((name) => !recent.some((item) => item.toLowerCase() === name.toLowerCase()))
      .slice(0, 6)
    return (
      <div className="page forums-start">
        <header className="page-header">
          <h1 className="page-title">Forum search</h1>
        </header>
        {searchForm}
        <p className="forums-help">
          Search cs.rin.ru when the store check picks the wrong topic, or paste a topic link to check it directly.
        </p>
        {fromLibrary.length > 0 && (
          <section className="forums-recent">
            <h2 className="section-title">From your library</h2>
            <ul>
              {fromLibrary.map((item) => (
                <li key={item}>
                  <button onClick={() => searchFor(item)}>
                    <Search size={15} />
                    <span>{item}</span>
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
              {t.forumName && <span className="forum-tag">{t.forumName}</span>}
              {t.replies !== undefined && <span className="num">{formatCompact(t.replies)} replies</span>}
              {t.lastPostAt && <span>Last post {formatRelative(t.lastPostAt)}</span>}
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
