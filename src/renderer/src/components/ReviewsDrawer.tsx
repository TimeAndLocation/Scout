import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { AlertTriangle, ExternalLink, MessageSquareOff, ThumbsDown, ThumbsUp, X } from 'lucide-react'
import type { ReviewFilter, ReviewSort, ReviewSummary, SteamReview } from '@shared/types'
import { api, errorInfo } from '@renderer/lib/api'
import { formatDay, formatNumber, reviewBand } from '@renderer/lib/format'
import { SteamHtml } from './SteamHtml'
import { Segmented, Spinner, StatePanel } from './ui'

/** Steam gives "June 1" for this year and "November 5, 2020" before; show both the app's way. */
function postedDate(text: string): string {
  const withYear = /\b(19|20)\d{2}\b/.test(text) ? text : `${text}, ${new Date().getFullYear()}`
  return formatDay(withYear) ?? text
}

function ReviewItem({ review }: { review: SteamReview }): ReactNode {
  const bodyRef = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)

  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const measure = (): void => setOverflows(el.scrollHeight > el.clientHeight + 4)
    measure()
    const ro = new ResizeObserver(measure)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    return () => ro.disconnect()
  }, [review.html])

  const Verdict = review.recommended ? ThumbsUp : ThumbsDown

  return (
    <article className="review">
      <header className="review-head">
        <span className={`verdict ${review.recommended ? 'positive' : 'negative'}`}>
          <Verdict size={15} />
          {review.recommended ? 'Recommended' : 'Not recommended'}
        </span>
        {review.hoursOnRecord !== undefined && (
          <span className="review-hours num">
            {formatNumber(review.hoursOnRecord)} {review.hoursOnRecord === 1 ? 'hour' : 'hours'} played
          </span>
        )}
      </header>
      <div className="review-byline">
        {review.authorUrl ? (
          <a
            href={review.authorUrl}
            onClick={(e) => {
              e.preventDefault()
              void api.openExternal(review.authorUrl!)
            }}
          >
            {review.author}
          </a>
        ) : (
          <span>{review.author}</span>
        )}
        {review.postedAt && <time>{postedDate(review.postedAt)}</time>}
      </div>
      <div ref={bodyRef} className={`review-body${expanded ? '' : ' clamped'}${overflows && !expanded ? ' faded' : ''}`}>
        <SteamHtml html={review.html} />
      </div>
      {(overflows || expanded) && (
        <button className="btn ghost sm review-more" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Show less' : 'Read more'}
        </button>
      )}
      <footer className="review-foot">
        {review.helpful ? (
          <span className="num">
            {formatNumber(review.helpful)} {review.helpful === 1 ? 'person' : 'people'} found this helpful
          </span>
        ) : null}
        {review.url && (
          <button className="btn ghost sm review-link" onClick={() => void api.openExternal(review.url!)}>
            View on Steam
            <ExternalLink size={13} />
          </button>
        )}
      </footer>
    </article>
  )
}

/**
 * Steam gives a total and a whole-number share, so the split is only known to
 * about half a percent of the total. Round to that: "about 280,000 positive, 9,000 negative".
 */
function breakdown(count: number, percent: number): string {
  const total = `${formatNumber(count)} ${count === 1 ? 'review' : 'reviews'}`
  if (count < 20) return total
  const step = 10 ** Math.max(0, Math.floor(Math.log10(count * 0.005)))
  const positive = Math.round((count * percent) / 100 / step) * step
  const negative = Math.round((count * (100 - percent)) / 100 / step) * step
  return `${total}, about ${formatNumber(positive)} positive and ${formatNumber(negative)} negative`
}

interface ReviewsDrawerProps {
  appId: number
  name: string
  summary?: ReviewSummary
  onClose(): void
}

export function ReviewsDrawer({ appId, name, summary, onClose }: ReviewsDrawerProps): ReactNode {
  const [sort, setSort] = useState<ReviewSort>('helpful')
  const [filter, setFilter] = useState<ReviewFilter>('all')
  const bodyRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const drawerRef = useRef<HTMLElement>(null)

  const reviews = useInfiniteQuery({
    queryKey: ['reviews', appId, sort, filter],
    queryFn: ({ pageParam }) => api.steam.reviews(appId, sort, pageParam, filter),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 10 * 60_000
  })

  useEffect(() => {
    drawerRef.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 })
  }, [sort, filter])

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = reviews
  const items = reviews.data?.pages.flatMap((p) => p.reviews) ?? []

  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasNextPage && !isFetchingNextPage) void fetchNextPage()
      },
      { root: bodyRef.current, rootMargin: '600px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, items.length])

  let list: ReactNode
  if (reviews.isPending) {
    list = (
      <div className="state compact">
        <Spinner />
      </div>
    )
  } else if (reviews.isError && !items.length) {
    list = (
      <StatePanel
        compact
        icon={<AlertTriangle size={26} />}
        title="Couldn't load reviews"
        actions={
          <button className="btn" onClick={() => void reviews.refetch()}>
            Try again
          </button>
        }
      >
        {errorInfo(reviews.error).message}
      </StatePanel>
    )
  } else if (!items.length) {
    list = (
      <StatePanel
        compact
        icon={<MessageSquareOff size={26} />}
        title={filter === 'positive' ? 'No positive reviews' : filter === 'negative' ? 'No negative reviews' : 'No reviews yet'}
      />
    )
  } else {
    list = (
      <>
        {items.map((r) => (
          <ReviewItem key={r.id} review={r} />
        ))}
        <div ref={sentinelRef} className="load-more">
          {isFetchingNextPage ? <Spinner /> : !hasNextPage ? <span>That's all of them</span> : null}
        </div>
      </>
    )
  }

  return (
    <>
      <div className="drawer-scrim" onClick={onClose} />
      <aside
        ref={drawerRef}
        tabIndex={-1}
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`Reviews for ${name}`}
      >
        <header className="drawer-head">
          <div className="drawer-title">
            <h2>Reviews</h2>
            <p>{name}</p>
          </div>
          <button className="icon-btn framed tip-below" onClick={onClose} aria-label="Close reviews" data-tip="Close">
            <X size={18} />
          </button>
        </header>

        <div className="drawer-summary">
          {summary?.percent !== undefined && (
            <div className="score">
              <span className={`score-value num ${reviewBand(summary.percent, summary.tone)}`}>{summary.percent}%</span>
              <span className="score-label">
                <strong>{summary.label}</strong>
                {summary.count !== undefined && <span className="num">{breakdown(summary.count, summary.percent)}</span>}
              </span>
            </div>
          )}
          <div className="drawer-controls">
            <Segmented<ReviewFilter>
              label="Show reviews"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: 'All' },
                { value: 'positive', label: 'Positive', icon: <ThumbsUp size={13} /> },
                { value: 'negative', label: 'Negative', icon: <ThumbsDown size={13} /> }
              ]}
            />
            <Segmented<ReviewSort>
              label="Sort reviews"
              value={sort}
              onChange={setSort}
              options={[
                { value: 'helpful', label: 'Most helpful' },
                { value: 'recent', label: 'Most recent' }
              ]}
            />
          </div>
        </div>

        <div className="drawer-body" ref={bodyRef}>
          {list}
        </div>
      </aside>
    </>
  )
}
