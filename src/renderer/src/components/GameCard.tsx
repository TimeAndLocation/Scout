import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ThumbsDown, ThumbsUp } from 'lucide-react'
import type { CardField, GameSummary } from '@shared/types'
import { formatRelative, releaseYear, reviewBand } from '@renderer/lib/format'
import { useLibrary } from '@renderer/lib/library'
import { useSettings } from '@renderer/lib/settings'
import { useCachedChecks } from '@renderer/lib/useAvailability'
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
  const { settings } = useSettings()
  const shows = (field: CardField): boolean => !settings.cardHidden?.includes(field)
  const year = shows('year') ? releaseYear(game.releaseDate) : undefined
  const review = game.review?.tone !== 'none' ? game.review : undefined
  const band = reviewBand(review?.percent, review?.tone)
  const inLibrary = useLibrary().some((entry) => entry.appId === game.appId)
  const owned = shows('owned') && inLibrary
  const cachedCheck = useCachedChecks()[game.appId]
  const check = shows('check') ? cachedCheck : undefined
  const found = check?.status === 'found'
  // The check result sits in the meta row under the title, never on the art.
  const checked = check ? formatRelative(check.checkedAt)?.replace(/\bminutes?\b/, 'min') : undefined
  const checkShort = check
    ? `${found ? `${check.builds} ${check.builds === 1 ? 'build' : 'builds'}` : 'No builds'}${checked ? `, ${checked}` : ''}`
    : undefined
  const checkLong = check
    ? `${found ? `${check.builds} ${check.builds === 1 ? 'build' : 'builds'} on cs.rin.ru` : 'No builds on cs.rin.ru'}, checked ${formatRelative(check.checkedAt)}`
    : undefined
  const tags = useTags()
  const tagNames = (shows('tags') ? game.tagIds : [])
    .map((id) => tags.find((tag) => tag.id === id)?.name)
    .filter((name): name is string => !!name)
    .slice(0, 3)

  return (
    <Link
      to={`/game/${game.appId}`}
      state={{ summary: game }}
      className="game-tile"
      aria-label={[game.name, owned && 'in library', checkLong].filter(Boolean).join(', ')}
    >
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
        {/* One overlay group, bottom left: what Scout knows at rest, the genre tags on hover. Ownership stays on hover. */}
        {(owned || found || tagNames.length > 0) && (
          <span className={`tile-overlay${tagNames.length ? ' has-tags' : ''}`} aria-hidden>
            {(owned || found) && (
              <span className="tile-flags">
                {owned && <span className="tile-flag">In library</span>}
                {found && <span className="tile-flag csrin">On cs.rin.ru</span>}
              </span>
            )}
            {tagNames.length > 0 && (
              <span className="tile-tag-row">
                {owned && <span className="tile-flag">In library</span>}
                {tagNames.map((name) => (
                  <span key={name}>{name}</span>
                ))}
              </span>
            )}
          </span>
        )}
      </div>
      <div>
        <div className="title" title={game.name}>
          {game.name}
        </div>
        {(year || checkShort || shows('reviews')) && (
        <div className="tile-meta">
          <span className="tile-meta-start">
            {year && <span>{year}</span>}
            {checkShort && (
              <span className="tile-check" title={checkLong}>
                {checkShort}
              </span>
            )}
          </span>
          {!shows('reviews') ? null : review?.percent !== undefined ? (
            <span className={`tile-score ${band}`} title={`${review.label}, ${review.percent}% positive`} aria-label={`${review.percent}% positive, ${review.label}`}>
              {band === 'negative' ? (
                <ThumbsDown size={13} strokeWidth={2.25} />
              ) : band === 'mixed' ? (
                // A sideways thumb: the same glyph and weight as the other two, turned between them.
                <ThumbsUp size={13} strokeWidth={2.25} className="thumb-sideways" />
              ) : (
                <ThumbsUp size={13} strokeWidth={2.25} />
              )}
              <span className="num">{review.percent}%</span>
            </span>
          ) : (
            <span className="tile-score muted">No reviews</span>
          )}
        </div>
        )}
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
