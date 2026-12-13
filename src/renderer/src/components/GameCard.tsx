import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Scale, ThumbsDown, ThumbsUp } from 'lucide-react'
import type { GameSummary } from '@shared/types'
import { releaseYear, reviewBand } from '@renderer/lib/format'
import { useLibrary } from '@renderer/lib/library'
import { useTags } from './FilterBar'

function GameCardImpl({ game }: { game: GameSummary }): ReactNode {
  const [loaded, setLoaded] = useState(false)
  const [src, setSrc] = useState(game.headerImage)
  const [failed, setFailed] = useState(false)
  const imgRef = useRef<HTMLImageElement>(null)
  // A cached image can finish before React sees its load event.
  useLayoutEffect(() => {
    const img = imgRef.current
    if (img?.complete && img.naturalWidth > 0) setLoaded(true)
  }, [src])
  const year = releaseYear(game.releaseDate)
  const review = game.review?.tone !== 'none' ? game.review : undefined
  const band = reviewBand(review?.percent, review?.tone)
  const owned = useLibrary().some((entry) => entry.appId === game.appId)
  const tags = useTags()
  const tagNames = game.tagIds
    .map((id) => tags.find((tag) => tag.id === id)?.name)
    .filter((name): name is string => !!name)
    .slice(0, 3)

  return (
    <Link to={`/game/${game.appId}`} state={{ summary: game }} className="game-tile">
      <div className="art">
        <img
          ref={imgRef}
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          data-loaded={loaded}
          onLoad={() => setLoaded(true)}
          onError={() => {
            // Hashed asset missing: fall back to the legacy unhashed path once.
            const legacy = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${game.appId}/header.jpg`
            if (src !== legacy) setSrc(legacy)
            else setFailed(true)
          }}
        />
        {failed && <span className="art-fallback">{game.name}</span>}
        {owned && <span className="tile-flag">In library</span>}
        {tagNames.length > 0 && (
          <span className="tile-tags" aria-hidden>
            {tagNames.map((name) => (
              <span key={name}>{name}</span>
            ))}
          </span>
        )}
      </div>
      <div>
        <div className="title" title={game.name}>
          {game.name}
        </div>
        <div className="tile-meta">
          <span>{year}</span>
          {review?.percent !== undefined ? (
            <span className={`tile-score ${band}`} title={`${review.label}, ${review.percent}% positive`} aria-label={`${review.percent}% positive, ${review.label}`}>
              {band === 'negative' ? <ThumbsDown size={12} /> : band === 'mixed' ? <Scale size={12} /> : <ThumbsUp size={12} />}
              <span className="num">{review.percent}%</span>
            </span>
          ) : (
            <span className="tile-score muted">No reviews</span>
          )}
        </div>
      </div>
    </Link>
  )
}

export const GameCard = memo(GameCardImpl)

export function GameCardSkeleton(): ReactNode {
  return (
    <div className="game-tile" aria-hidden>
      <div className="art skeleton" />
      <div>
        <div className="skeleton" style={{ height: 14, width: '70%' }} />
        <div className="skeleton" style={{ height: 10, width: '40%', marginTop: 8 }} />
      </div>
    </div>
  )
}
