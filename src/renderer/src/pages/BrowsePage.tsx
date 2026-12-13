import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { AlertTriangle, Search, SearchX, X } from 'lucide-react'
import type { BrowseQuery, GameSummary } from '@shared/types'
import { api, errorInfo } from '@renderer/lib/api'
import { hasFilters, parseBrowse, toParams } from '@renderer/lib/browseParams'
import { formatNumber } from '@renderer/lib/format'
import { useSettings } from '@renderer/lib/settings'
import { FilterBar } from '@renderer/components/FilterBar'
import { GameCard, GameCardSkeleton } from '@renderer/components/GameCard'
import { Spinner, StatePanel } from '@renderer/components/ui'

const SKELETONS = Array.from({ length: 12 }, (_, i) => i)

function defaultSort(term: string): BrowseQuery['sort'] {
  return term ? 'relevance' : 'top-sellers'
}

export function BrowsePage(): ReactNode {
  const [params, setParams] = useSearchParams()
  const query = useMemo(() => parseBrowse(params), [params])
  const { settings } = useSettings()
  const [term, setTerm] = useState(query.term)
  const inputRef = useRef<HTMLInputElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)

  const update = useCallback(
    (patch: Partial<BrowseQuery>, replace = false) => {
      const next = { ...query, ...patch }
      // Typing a search switches the default sort to relevance and back.
      if (patch.term !== undefined && query.sort === defaultSort(query.term)) next.sort = defaultSort(next.term)
      if (!next.term && next.sort === 'relevance') next.sort = 'top-sellers'
      setParams(toParams(next), { replace })
    },
    [query, setParams]
  )

  // Keep the input in sync when the URL changes (Back/Forward).
  useEffect(() => setTerm(query.term), [query.term])

  // Debounced search-as-you-type.
  useEffect(() => {
    if (term.trim() === query.term) return
    const t = setTimeout(() => update({ term: term.trim() }, true), 380)
    return () => clearTimeout(t)
  }, [term, query.term, update])

  // "/" or Ctrl+K focuses search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const typing = (e.target as HTMLElement).closest('input, textarea, select')
      if ((e.key === '/' && !typing) || (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault()
        inputRef.current?.focus()
        inputRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const results = useInfiniteQuery({
    queryKey: ['browse', query, settings.region],
    queryFn: ({ pageParam }) => api.steam.browse(query, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextStart ?? undefined,
    staleTime: 5 * 60_000
  })

  const games = useMemo(() => {
    const seen = new Set<number>()
    const out: GameSummary[] = []
    for (const page of results.data?.pages ?? []) {
      for (const g of page.items) {
        if (!seen.has(g.appId)) {
          seen.add(g.appId)
          out.push(g)
        }
      }
    }
    return out
  }, [results.data])

  const total = results.data?.pages[0]?.total
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = results

  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasNextPage && !isFetchingNextPage) void fetchNextPage()
      },
      { rootMargin: '900px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, games.length])

  let body: ReactNode
  if (results.isPending) {
    body = (
      <div className="game-grid">
        {SKELETONS.map((i) => (
          <GameCardSkeleton key={i} />
        ))}
      </div>
    )
  } else if (results.isError && !games.length) {
    body = (
      <StatePanel
        icon={<AlertTriangle size={32} />}
        title="Couldn't load Steam"
        actions={
          <button className="btn" onClick={() => void results.refetch()}>
            Try again
          </button>
        }
      >
        {errorInfo(results.error).message}
      </StatePanel>
    )
  } else if (!games.length) {
    body = (
      <StatePanel
        icon={<SearchX size={32} />}
        title="No games match"
        actions={
          hasFilters(query) ? (
            <button className="btn" onClick={() => update({ tagIds: [], price: 'any', onSale: false })}>
              Clear filters
            </button>
          ) : undefined
        }
      >
        {query.term
          ? `Nothing on Steam matches "${query.term}"${hasFilters(query) ? ' with these filters' : ''}.`
          : 'Try fewer tags or a wider price range.'}
      </StatePanel>
    )
  } else {
    body = (
      <>
        <div className="game-grid">
          {games.map((g) => (
            <GameCard key={g.appId} game={g} />
          ))}
        </div>
        <div ref={sentinelRef} className="load-more">
          {isFetchingNextPage ? (
            <Spinner />
          ) : results.isFetchNextPageError ? (
            <button className="btn" onClick={() => void fetchNextPage()}>
              Load more
            </button>
          ) : !hasNextPage ? (
            <span>End of results</span>
          ) : null}
        </div>
      </>
    )
  }

  return (
    <div className="page">
      <div className="browse-toolbar">
        <div className="search-field">
          <Search size={18} />
          <input
            ref={inputRef}
            className="input"
            type="search"
            placeholder="Search Steam games"
            aria-label="Search Steam games"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') update({ term: term.trim() })
              if (e.key === 'Escape' && term) setTerm('')
            }}
          />
          {term ? (
            <button className="icon-btn clear" aria-label="Clear search" onClick={() => setTerm('')}>
              <X size={15} />
            </button>
          ) : (
            <span className="kbd" aria-hidden>
              /
            </span>
          )}
        </div>
        <FilterBar query={query} onChange={(patch) => update(patch)} />
      </div>

      <div className="result-meta">
        <span className="num">
          {total !== undefined
            ? query.term
              ? `${formatNumber(total)} results for "${query.term}"`
              : `${formatNumber(total)} games`
            : ' '}
        </span>
        {results.isFetching && !results.isPending && !isFetchingNextPage && <Spinner label="Refreshing" />}
      </div>

      {body}
    </div>
  )
}
