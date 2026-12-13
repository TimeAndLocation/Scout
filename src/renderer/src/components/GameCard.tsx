import { memo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { GameSummary } from '@shared/types'
import { releaseYear } from '@renderer/lib/format'

function GameCardImpl({ game }: { game: GameSummary }): ReactNode {
  const [loaded, setLoaded] = useState(false)
  const [src, setSrc] = useState(game.headerImage)
  const year = releaseYear(game.releaseDate)
  const price = game.price

  return (
    <Link to={`/game/${game.appId}`} state={{ summary: game }} className="game-tile">
      <div className="art">
        <img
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
          }}
        />
        {price?.discountPercent ? <span className="pill success discount num">-{price.discountPercent}%</span> : null}
      </div>
      <div>
        <div className="title" title={game.name}>
          {game.name}
        </div>
        <div className="tile-meta">
          <span className="left">
            {game.review && game.review.tone !== 'none' && (
              <>
                <span className={`review-dot ${game.review.tone}`} />
                <span title={game.review.label}>
                  {game.review.percent !== undefined ? `${game.review.percent}%` : game.review.label}
                </span>
                {year && <span aria-hidden>·</span>}
              </>
            )}
            {year && <span>{year}</span>}
          </span>
          {price && (
            <span className="price num">
              {price.original && <s>{price.original}</s>}
              {price.final}
            </span>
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
