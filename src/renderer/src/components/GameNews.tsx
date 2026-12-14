import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { ExternalLink, Newspaper, RefreshCw } from 'lucide-react'
import { isUpdateKind, NEWS_LABEL } from '@shared/library'
import type { GameNewsItem } from '@shared/types'
import { api, errorInfo } from '@renderer/lib/api'
import { decodeEntities, formatDay } from '@renderer/lib/format'
import { Dialog } from './Dialog'
import { SteamHtml } from './SteamHtml'
import { Segmented, Spinner, StatePanel } from './ui'

type Tab = 'all' | 'updates' | 'news'

const shortDate = (date: number): string => formatDay(date) ?? ''

/** Steam summaries often end in their own "..." after a full stop. Keep one clean ellipsis. */
const tidySummary = (text: string): string => {
  const clean = decodeEntities(text).trim().replace(/\.{3,}/g, '…')
  return /(\.{3,}|…)$/.test(clean) ? `${clean.replace(/[.…\s]+$/, '')}…` : clean
}

function NewsCard({
  item,
  fallback,
  onOpen,
  eager = false
}: {
  item: GameNewsItem
  /** The game's header art, shown dimmed when a post has no image, so every row keeps the same text edge. */
  fallback?: string
  onOpen(): void
  eager?: boolean
}): ReactNode {
  const [broken, setBroken] = useState(false)
  const [fallbackBroken, setFallbackBroken] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const own = item.image && !broken ? item.image : undefined
  const src = own ?? (fallback && !fallbackBroken ? fallback : undefined)
  return (
    <button className={`news-card${src ? '' : ' no-image'}`} onClick={onOpen}>
      {src && (
        <img
          key={src}
          src={src}
          alt=""
          className={own ? undefined : 'news-fallback'}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          onError={() => (own ? setBroken(true) : setFallbackBroken(true))}
          data-loaded={loaded}
          onLoad={(event) =>
            event.currentTarget.naturalWidth < 16 ? (own ? setBroken(true) : setFallbackBroken(true)) : setLoaded(true)
          }
        />
      )}
      <span className="news-text">
        <span className={`news-kind ${item.kind}`}>{NEWS_LABEL[item.kind]}</span>
        <strong>{decodeEntities(item.title)}</strong>
        {item.summary && <span className="news-summary">{tidySummary(item.summary)}</span>}
        <time className="news-date">{shortDate(item.date)}</time>
      </span>
    </button>
  )
}

function NewsReader({ item, onClose }: { item: GameNewsItem; onClose(): void }): ReactNode {
  return (
    <Dialog
      size="lg"
      onClose={onClose}
      cover={item.image ? <img className="dialog-cover" src={item.image} alt="" /> : undefined}
      title={decodeEntities(item.title)}
      sub={
        <>
          <span className={`news-kind ${item.kind}`}>{NEWS_LABEL[item.kind]}</span> {shortDate(item.date)}
        </>
      }
      footer={
        <button className="btn" onClick={() => void api.openExternal(item.url)}>
          <ExternalLink size={15} /> View on Steam
        </button>
      }
    >
      <SteamHtml html={item.bodyHtml} className="news-body" />
    </Dialog>
  )
}

/** The game's announcements and updates from Steam, newest first. Each card carries its full date. */
export function GameNews({ appId }: { appId: number }): ReactNode {
  const [tab, setTab] = useState<Tab>('all')
  const [open, setOpen] = useState<GameNewsItem>()
  const query = useInfiniteQuery({
    queryKey: ['game-news', appId],
    queryFn: ({ pageParam }) => api.steam.news(appId, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 10 * 60_000
  })

  const items = useMemo(() => {
    const seen = new Set<string>()
    return (query.data?.pages ?? [])
      .flatMap((page) => page.items)
      .filter((item) => !seen.has(item.id) && !!seen.add(item.id))
      .filter((item) => tab === 'all' || (tab === 'updates') === isUpdateKind(item.kind))
  }, [query.data, tab])

  // The heading and its filter pin under the Play bar; a hairline shows once posts scroll beneath.
  const sentinelRef = useRef<HTMLDivElement>(null)
  const [stuck, setStuck] = useState(false)
  useEffect(() => {
    const el = sentinelRef.current
    const root = el?.closest('.lib-view')
    if (!el || !root) return
    const bar = getComputedStyle(document.documentElement).getPropertyValue('--compact-h').trim() || '56px'
    const io = new IntersectionObserver(([entry]) => setStuck(!entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0)), {
      root,
      rootMargin: `-${bar} 0px 0px 0px`
    })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  return (
    <section className="lib-news" aria-labelledby="lib-news-title">
      <div ref={sentinelRef} className="sticky-sentinel" aria-hidden />
      <div className={`lib-section-head${stuck ? ' stuck' : ''}`}>
        <h2 id="lib-news-title">News and updates</h2>
        <Segmented<Tab>
          label="Show"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'all', label: 'All' },
            { value: 'updates', label: 'Updates' },
            { value: 'news', label: 'News' }
          ]}
        />
      </div>

      {query.isPending ? (
        <div className="lib-news-loading">
          <Spinner label="Loading news" />
        </div>
      ) : query.isError ? (
        <StatePanel
          compact
          title="Could not load news"
          actions={
            <button className="btn" onClick={() => void query.refetch()}>
              <RefreshCw size={15} /> Try again
            </button>
          }
        >
          {errorInfo(query.error).message}
        </StatePanel>
      ) : !items.length ? (
        <StatePanel compact icon={<Newspaper size={22} />} title={tab === 'updates' ? 'No updates posted' : tab === 'news' ? 'No news posted' : 'Nothing posted yet'}>
          The developer has not posted any on Steam.
        </StatePanel>
      ) : (
        <>
          <div className="news-list">
            {items.map((item, index) => (
              <NewsCard
                key={item.id}
                item={item}
                fallback={`https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`}
                eager={index < 3}
                onOpen={() => setOpen(item)}
              />
            ))}
          </div>
          {query.hasNextPage && (
            <button className="btn lib-more" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
              {query.isFetchingNextPage ? <Spinner /> : null}
              Show older posts
            </button>
          )}
        </>
      )}

      {open && <NewsReader item={open} onClose={() => setOpen(undefined)} />}
    </section>
  )
}
