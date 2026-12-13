import { useMemo, useState, type ReactNode } from 'react'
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

const monthLabel = (date: number): string => new Date(date).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })

const shortDate = (date: number): string => formatDay(date) ?? ''

function NewsCard({ item, onOpen, eager = false }: { item: GameNewsItem; onOpen(): void; eager?: boolean }): ReactNode {
  const [broken, setBroken] = useState(false)
  const [loaded, setLoaded] = useState(false)
  return (
    <button className={`news-card${item.image && !broken ? '' : ' no-image'}`} onClick={onOpen}>
      {item.image && !broken && (
        <img
          src={item.image}
          alt=""
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          onError={() => setBroken(true)}
          data-loaded={loaded}
          onLoad={(event) => (event.currentTarget.naturalWidth < 16 ? setBroken(true) : setLoaded(true))}
        />
      )}
      <span className="news-text">
        <span className={`news-kind ${item.kind}`}>{NEWS_LABEL[item.kind]}</span>
        <strong>{decodeEntities(item.title)}</strong>
        {item.summary && <span className="news-summary">{decodeEntities(item.summary)}</span>}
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

/** The game's announcements and updates from Steam, grouped by month, newest first. */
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

  const groups = useMemo(() => {
    const out: Array<{ label: string; items: GameNewsItem[] }> = []
    for (const item of items) {
      const label = monthLabel(item.date)
      if (out.at(-1)?.label === label) out.at(-1)!.items.push(item)
      else out.push({ label, items: [item] })
    }
    return out
  }, [items])

  return (
    <section className="lib-news" aria-labelledby="lib-news-title">
      <div className="lib-section-head">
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
          {groups.map((group, groupIndex) => (
            <div className="news-group" key={group.label}>
              <h3>{group.label}</h3>
              <div className="news-list">
                {group.items.map((item, itemIndex) => (
                  <NewsCard key={item.id} item={item} eager={groupIndex === 0 && itemIndex < 3} onOpen={() => setOpen(item)} />
                ))}
              </div>
            </div>
          ))}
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
