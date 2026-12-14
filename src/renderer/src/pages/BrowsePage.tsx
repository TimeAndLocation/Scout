import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { MessagesSquare, Search, SearchX, X } from 'lucide-react'
import type { BrowseQuery, GameSummary } from '@shared/types'
import { api, errorInfo } from '@renderer/lib/api'
import { hasFilters, parseBrowse, toParams } from '@renderer/lib/browseParams'
import { formatNumber } from '@renderer/lib/format'
import { useSettings } from '@renderer/lib/settings'
import { useLibrary } from '@renderer/lib/library'
import { SavedFilters, SortSelect, TagRow, useTags } from '@renderer/components/FilterBar'
import { GameCard, GameCardSkeleton } from '@renderer/components/GameCard'
import { Spinner, StatePanel, SteamErrorState } from '@renderer/components/ui'

const SKELETONS = Array.from({ length: 12 }, (_, i) => i)

function defaultSort(term: string): BrowseQuery['sort'] {
  return term ? 'relevance' : 'top-sellers'
}

export function BrowsePage(): ReactNode {
  const [params, setParams] = useSearchParams()
  const query = useMemo(() => parseBrowse(params), [params])
  const { settings, update: updateSettings } = useSettings()
  const [term, setTerm] = useState(query.term)
  const inputRef = useRef<HTMLInputElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef<HTMLDivElement>(null)
  const [stuck, setStuck] = useState(false)

  // The search and tag row stay pinned; a hairline appears once content scrolls under it.
  useEffect(() => {
    const el = stickRef.current
    const root = document.getElementById('content')
    if (!el || !root) return
    const io = new IntersectionObserver(([entry]) => setStuck(!entry.isIntersecting), { root })
    io.observe(el)
    return () => io.disconnect()
  }, [])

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
    queryKey: ['browse', query, settings.region, settings.showAdultContent],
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

  // With "Hide games in your library" on, owned games drop out of the grid.
  const library = useLibrary()
  const shown = useMemo(() => {
    if (!settings.hideOwned) return games
    const owned = new Set(library.map((entry) => entry.appId))
    return games.filter((game) => !owned.has(game.appId))
  }, [games, library, settings.hideOwned])
  const hiddenOwned = games.length - shown.length

  const total = results.data?.pages[0]?.total
  // The count names what narrows it: "104 results for "Hades" in Action".
  const tags = useTags()
  const tagNames = query.tagIds.map((id) => tags.find((tag) => tag.id === id)?.name).filter((name): name is string => !!name)
  const tagScope =
    tagNames.length === 0 ? '' : tagNames.length <= 2 ? ` in ${tagNames.join(' and ')}` : ` in ${tagNames.length} tags`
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
      <SteamErrorState error={errorInfo(results.error)} onRetry={() => void results.refetch()} retrying={results.isFetching} notFoundTitle="Steam found nothing here" />
    )
  } else if (!games.length) {
    body = (
      <StatePanel
        icon={<SearchX size={32} />}
        title="No games match"
        actions={
          hasFilters(query) || query.term ? (
            <>
              {query.term && (
                <button
                  className="btn"
                  onClick={() => {
                    setTerm('')
                    update({ term: '' })
                    inputRef.current?.focus()
                  }}
                >
                  <X size={14} />
                  Clear search
                </button>
              )}
              {hasFilters(query) && (
                <button className="btn" onClick={() => update({ tagIds: [] })}>
                  <X size={14} />
                  Clear filters
                </button>
              )}
              {/* Steam may not list it, but cs.rin.ru might. Forum search opens with the term filled in. */}
              {query.term && (
                <Link className="btn" to={`/forums?${new URLSearchParams({ q: query.term })}`}>
                  <MessagesSquare size={14} />
                  Search forums
                </Link>
              )}
            </>
          ) : undefined
        }
      >
        {query.term
          ? `Nothing on Steam matches "${query.term}"${hasFilters(query) ? ' with these tags' : ''}.`
          : 'Try fewer tags.'}
      </StatePanel>
    )
  } else {
    body = (
      <>
        <div className="game-grid">
          {shown.map((g) => (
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
            <span>
              End of results
              {hiddenOwned > 0 && `. ${hiddenOwned} ${hiddenOwned === 1 ? 'game' : 'games'} in your library hidden.`}
            </span>
          ) : null}
        </div>
      </>
    )
  }

  return (
    <div className="page">
      <header className="page-header browse-header">
        <div className="page-heading">
          <h1 className="page-title">Store</h1>
          <span className="page-sub num">
          {total !== undefined
            ? query.term
              ? `${formatNumber(total)} ${total === 1 ? 'result' : 'results'} for "${query.term}"${tagScope}`
              : `${formatNumber(total)} ${total === 1 ? 'game' : 'games'}${tagScope}`
            : ' '}
          </span>
        </div>
      </header>
      <div ref={stickRef} className="sticky-sentinel" aria-hidden />
      <div className={`browse-toolbar${stuck ? ' stuck' : ''}`}>
        <div className="toolbar-top">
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
          <SavedFilters query={query} onApply={(saved) => setParams(toParams(saved))} />
          <SortSelect query={query} onChange={(patch) => update(patch)} />
        </div>
        <TagRow
          query={query}
          onChange={(patch) => update(patch)}
          adult={settings.showAdultContent}
          onAdultChange={(showAdultContent) => void updateSettings({ showAdultContent })}
        />
      </div>

      <div className="result-meta">
        {results.isFetching && !results.isPending && !isFetchingNextPage && <Spinner label="Refreshing" />}
      </div>

      {body}
    </div>
  )
}
