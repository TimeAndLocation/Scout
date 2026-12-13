import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ExternalLink, Link2, LogIn, MessagesSquare, PackageSearch, Search, SearchX } from 'lucide-react'
import { DEFAULT_SCAN_DEPTH, type ForumTopic, type ScanDepth } from '@shared/types'
import { api, errorInfo } from '@renderer/lib/api'
import { formatCompact, formatRelative } from '@renderer/lib/format'
import { useAuthActions, useAvailabilityCheck } from '@renderer/lib/useAvailability'
import { AvailabilityPanel, CheckAvailabilityButton, scanDepthToMaxPages } from '@renderer/components/AvailabilityPanel'
import { Spinner, StatePanel } from '@renderer/components/ui'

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
  const selected = topics.find((t) => t.id === selectedId) ?? (isUrl ? topics[0] : undefined)

  const submit = (): void => {
    const value = input.trim()
    if (!value) return
    setParams(new URLSearchParams({ q: value }))
  }

  const select = (t: ForumTopic): void => {
    const next = new URLSearchParams(params)
    next.set('t', t.id)
    setParams(next, { replace: true })
  }

  let list: ReactNode
  if (!q.trim()) {
    list = (
      <StatePanel compact icon={<MessagesSquare size={26} />} title="Search cs.rin.ru directly">
        Use this when the store check picks the wrong topic. You can also paste a topic link.
      </StatePanel>
    )
  } else if (search.isFetching && !search.data) {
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
    list = topics.map((t) => (
      <button key={t.id} className="topic-row" aria-current={t.id === selected?.id} onClick={() => select(t)}>
        <span className="t">{t.title}</span>
        <span className="m">
          {t.forumName && <span>{t.forumName}</span>}
          {t.replies !== undefined && <span className="num">{formatCompact(t.replies)} replies</span>}
          {t.lastPostAt && <span>{formatRelative(t.lastPostAt)}</span>}
        </span>
      </button>
    ))
  }

  return (
    <div className="forums">
      <div className="forums-list">
        <div className="forums-list-head">
          <h1 className="page-title">Forum search</h1>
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
              onChange={(e) => setInput(e.target.value)}
            />
          </form>
        </div>
        <div className="forums-results">{list}</div>
      </div>

      <div className="forums-detail">
        {selected ? (
          <TopicDetail key={selected.url} topic={selected} />
        ) : (
          <StatePanel icon={<PackageSearch size={30} />} title="Pick a topic">
            Select a topic on the left to check which builds and download links it has.
          </StatePanel>
        )}
      </div>
    </div>
  )
}
