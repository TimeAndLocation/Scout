import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Link, useLocation, useParams, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, ExternalLink, MessagesSquare } from 'lucide-react'
import { DEFAULT_SCAN_DEPTH, type ArtColor, type ForumTopic, type GameDetails, type GameSummary, type ScanDepth } from '@shared/types'
import { lightAccentLightness, tintChroma } from '@shared/theme'
import { api, errorInfo } from '@renderer/lib/api'
import { decodeEntities, formatNumber, reviewBand } from '@renderer/lib/format'
import { useSettings } from '@renderer/lib/settings'
import { useAvailabilityCheck } from '@renderer/lib/useAvailability'
import { useSetCrumb } from '@renderer/lib/crumb'
import { AvailabilityPanel, CheckAvailabilityButton, scanDepthToMaxPages } from '@renderer/components/AvailabilityPanel'
import { ReviewsDrawer } from '@renderer/components/ReviewsDrawer'
import { ScreenshotGallery } from '@renderer/components/ScreenshotGallery'
import { SteamHtml } from '@renderer/components/SteamHtml'
import { SteamErrorState } from '@renderer/components/ui'

function platformList(p: GameDetails['platforms']): string {
  return [p.windows && 'Windows', p.mac && 'macOS', p.linux && 'Linux'].filter(Boolean).join(', ')
}

/**
 * The game page's accent, taken from the header art. Returns the CSS variables
 * .game-tint reads, or undefined to keep the app's own accent.
 */
function useArtTint(url: string | undefined): CSSProperties | undefined {
  const { settings } = useSettings()
  const color = useQuery({
    queryKey: ['art-color', url],
    queryFn: () => api.steam.artColor(url!),
    enabled: settings.gameTint && !!url,
    staleTime: Infinity,
    retry: false
  })
  if (!settings.gameTint || !color.data) return undefined
  return tintVars(color.data)
}

function tintVars({ h, c }: ArtColor): CSSProperties {
  const dark = tintChroma(c)
  const light = { h, c: dark + 0.01 }
  return {
    '--ah': h,
    '--ac': dark,
    '--ahl': light.h,
    '--acl': light.c,
    '--all': lightAccentLightness(light)
  } as CSSProperties
}

/**
 * Key art at full strength with the game's logo on it, like the Library. When
 * Steam has no logo, the capsule stands in for it.
 */
function Hero({ appId, image, capsule, name, pending }: { appId: number; image?: string; capsule?: string; name: string; pending: boolean }): ReactNode {
  const [failed, setFailed] = useState(false)
  const [logoFailed, setLogoFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [logoLoaded, setLogoLoaded] = useState(false)
  // Until the key art is known and painted, the hero shimmers instead of sitting empty.
  const src = pending ? undefined : !failed && image ? image : capsule
  useEffect(() => setLoaded(false), [src])
  return (
    <div className={`hero${loaded ? ' loaded' : ' loading'}`}>
      {src && (
        <img
          className={`hero-img${src === capsule ? ' blurred' : ''}`}
          src={src}
          alt=""
          data-loaded={loaded}
          ref={(el) => {
            if (el?.complete && el.naturalWidth > 0 && !loaded) setLoaded(true)
          }}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      )}
      <div className="hero-mark">
        {!logoFailed ? (
          <img
            className="hero-logo"
            src={`https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/logo.png`}
            alt={name}
            data-loaded={logoLoaded && loaded}
            onLoad={() => setLogoLoaded(true)}
            onError={() => setLogoFailed(true)}
          />
        ) : capsule ? (
          <img className="capsule" src={capsule} alt="" />
        ) : (
          <div className="capsule skeleton" />
        )}
      </div>
    </div>
  )
}

/** The first few store features, with the rest one click away. */
function FeatureList({ items }: { items: string[] }): ReactNode {
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, 5)
  return (
    <>
      <ul className="feature-list">
        {shown.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      {items.length > 5 && (
        <button className="btn ghost sm flush feature-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${items.length}`}
          <ChevronDown size={14} className="feature-more-chevron" aria-hidden />
        </button>
      )}
    </>
  )
}

/** Compact bar that slides in once the page's action bar scrolls out of view. */
function StickyHeader({
  watch,
  image,
  name,
  children
}: {
  watch: React.RefObject<HTMLElement | null>
  image?: string
  name: string
  children: ReactNode
}): ReactNode {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const el = watch.current
    const root = document.getElementById('content')
    if (!el || !root) return
    // Show the bar once the action bar has slid under where the bar would sit.
    const io = new IntersectionObserver(
      ([entry]) => setShown(!entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0)),
      { root, rootMargin: '-56px 0px 0px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [watch])
  return (
    <div className="sticky-anchor">
      <div className={`game-sticky${shown ? ' shown' : ''}`} aria-hidden={!shown} inert={!shown}>
        {image && <img src={image} alt="" />}
        <strong>{name}</strong>
        <span className="spacer" />
        {children}
      </div>
    </div>
  )
}

export function GamePage(): ReactNode {
  const { appId: rawId } = useParams()
  const appId = Number(rawId)
  const summary = (useLocation().state as { summary?: GameSummary } | null)?.summary
  const { settings } = useSettings()

  const details = useQuery({
    queryKey: ['details', appId, settings.region],
    queryFn: () => api.steam.details(appId),
    enabled: Number.isInteger(appId),
    staleTime: 30 * 60_000
  })

  const check = useAvailabilityCheck(`game:${appId}`)
  const actionBarRef = useRef<HTMLDivElement>(null)
  const [scanDepth, setScanDepth] = useState<ScanDepth>(DEFAULT_SCAN_DEPTH)
  useEffect(() => setScanDepth(DEFAULT_SCAN_DEPTH), [appId])
  // The drawer lives in the URL so Back closes it.
  const [params, setParams] = useSearchParams()
  const reviewsOpen = params.get('reviews') === '1'
  const openReviews = (): void => setParams({ reviews: '1' }, { state: { summary } })
  const closeReviews = useCallback(() => window.history.back(), [])
  const d = details.data
  const name = d?.name ?? summary?.name ?? ''
  useSetCrumb(name || (details.isError ? `App ${appId}` : ''))
  const tint = useArtTint(d?.headerImage ?? summary?.headerImage)

  const runGame = (depth: ScanDepth = scanDepth): void => {
    setScanDepth(depth)
    void check.run((id) => api.availability.checkGame(id, { appId, name, maxPages: scanDepthToMaxPages(depth) }))
  }
  const runTopic = (t: ForumTopic): void =>
    void check.run((id) => api.availability.checkTopic(id, { url: t.url, title: t.title, appId, maxPages: scanDepthToMaxPages(scanDepth) }))

  if (details.isError) {
    // Without a store page Scout can still look on cs.rin.ru, by title when the Store passed one along.
    const forumQuery = summary?.name ?? String(appId)
    return (
      <SteamErrorState
        fill
        error={errorInfo(details.error)}
        onRetry={() => void details.refetch()}
        retrying={details.isFetching}
        notFoundTitle="Steam has no store page for this game"
        detail={summary?.name ? `${summary.name}, app ID ${appId}` : `App ID ${appId}`}
        fallback={{ to: '/', label: 'Back to Store' }}
        extra={
          <Link className="btn" to={`/forums?${new URLSearchParams({ q: forumQuery })}`}>
            <MessagesSquare size={14} />
            Search forums
          </Link>
        }
      />
    )
  }

  const review = d?.review ?? summary?.review
  const running = check.state.status === 'running'
  const hasBuilds = check.state.status === 'done' && check.state.result.status === 'found' && check.state.result.builds.length > 0
  const checkLabel = check.state.status === 'done' ? 'Check again' : 'Check availability'

  return (
    <div className={tint ? 'game-tint' : undefined} style={tint}>
      <StickyHeader watch={actionBarRef} image={d?.headerImage ?? summary?.headerImage} name={name}>
        <CheckAvailabilityButton label={checkLabel} running={running} disabled={!name} quiet={hasBuilds} depth={scanDepth} onCheck={runGame} />
      </StickyHeader>
      <Hero key={appId} appId={appId} name={name} pending={!d} image={d?.heroImage} capsule={d?.headerImage ?? summary?.headerImage} />

      <div className="page" style={{ paddingTop: 0 }}>
        <div className="game-head">
          <div>
            {name ? <h1 className="game-title">{name}</h1> : <div className="skeleton" style={{ height: 36, width: 320 }} />}
            <p className="game-byline">
              {d ? (
                <>
                  {d.developers.length > 0 && <span>By {d.developers.join(', ')}</span>}
                  {d.releaseDate.date && (
                    <span>{d.releaseDate.comingSoon ? `Coming ${d.releaseDate.date}` : `Released ${d.releaseDate.date}`}</span>
                  )}
                </>
              ) : (
                summary?.releaseDate ? (
                  <span>{summary.releaseDate}</span>
                ) : (
                  <span className="skeleton" style={{ display: 'inline-block', height: 14, width: 260 }} aria-hidden />
                )
              )}
            </p>
          </div>
        </div>

        <div className="action-bar" ref={actionBarRef}>
          <CheckAvailabilityButton
            size="lg"
            label={checkLabel}
            running={running}
            disabled={!name}
            quiet={hasBuilds}
            depth={scanDepth}
            onCheck={runGame}
          />
          <button className="btn lg outline" onClick={() => void api.openExternal(`https://store.steampowered.com/app/${appId}/`)}>
            Steam page
            <ExternalLink size={14} />
          </button>

          <div className="facts">
            {review && review.tone !== 'none' && (
              <button className="fact fact-link" onClick={openReviews}>
                <span className="k num">{review.count ? `${formatNumber(review.count)} reviews` : 'Reviews'}</span>
                <span className="v">
                  {review.percent !== undefined && <span className={`num ${reviewBand(review.percent, review.tone)}`}>{review.percent}%</span>}
                  {review.label}
                  <ChevronRight size={14} />
                </span>
              </button>
            )}
            {d?.metacritic && (
              <div className="fact">
                <span className="k">Metacritic</span>
                <span className="v num">{d.metacritic.score}</span>
              </div>
            )}
          </div>
        </div>

        <AvailabilityPanel
          state={check.state}
          onRun={() => runGame()}
          onCancel={check.cancel}
          onCheckTopic={runTopic}
          searchHint={name}
          game={{ name, appId }}
        />

        {d ? (
          <div className="game-body">
            <div>
              {d.shortDescription && <p className="lede">{decodeEntities(d.shortDescription)}</p>}
              {d.screenshots.length > 0 && (
                <section className="section">
                  <ScreenshotGallery shots={d.screenshots} />
                </section>
              )}
              {d.aboutHtml && (
                <section className="section">
                  <h2 className="section-title">About this game</h2>
                  <SteamHtml html={d.aboutHtml} prose />
                </section>
              )}
              {(d.requirements.minimum || d.requirements.recommended) && (
                <section className="section">
                  <h2 className="section-title">System requirements</h2>
                  <div className="requirements">
                    {d.requirements.minimum && <SteamHtml className="reqs" html={d.requirements.minimum} />}
                    {d.requirements.recommended && <SteamHtml className="reqs" html={d.requirements.recommended} />}
                  </div>
                </section>
              )}
            </div>

            <aside className="game-aside">
              <div className="aside-block">
                <h2 className="section-title">Details</h2>
                <dl className="kv">
                  {d.publishers.length > 0 && (
                    <>
                      <dt>Publisher</dt>
                      <dd>{d.publishers.join(', ')}</dd>
                    </>
                  )}
                  <dt>Platforms</dt>
                  <dd>{platformList(d.platforms) || 'Unknown'}</dd>
                  <dt>App ID</dt>
                  <dd className="num">{d.appId}</dd>
                </dl>
              </div>

              {d.genres.length > 0 && (
                <div className="aside-block">
                  <h2 className="section-title">Genres</h2>
                  <div className="tag-list">
                    {d.genres.map((g) => (
                      <span key={g} className="badge">
                        {g}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {d.categories.length > 0 && (
                <div className="aside-block">
                  <h2 className="section-title">Features</h2>
                  <FeatureList items={d.categories} />
                </div>
              )}

              {d.website && (
                <div className="aside-block">
                  <button className="btn ghost sm flush" onClick={() => void api.openExternal(d.website!)}>
                    Official website
                    <ExternalLink size={12} />
                  </button>
                </div>
              )}
            </aside>
          </div>
        ) : (
          <div className="game-body" aria-busy="true" aria-label="Loading game details">
            <div>
              <div className="skeleton" style={{ height: 18, width: '82%' }} />
              <div className="skeleton" style={{ height: 18, width: '58%', marginTop: 10 }} />
              <div className="skeleton gallery-skeleton" />
              <div className="gallery-strip-skeleton">
                {[0, 1, 2, 3, 4].map((i) => (
                  <div key={i} className="skeleton" />
                ))}
              </div>
            </div>
            <div className="aside-skeleton">
              <div className="skeleton" style={{ height: 16, width: 72 }} />
              {[0, 1, 2].map((i) => (
                <div key={i} className="aside-skeleton-row">
                  <div className="skeleton" style={{ height: 12, width: 64 }} />
                  <div className="skeleton" style={{ height: 12, width: 96 }} />
                </div>
              ))}
              <div className="skeleton" style={{ height: 16, width: 64, marginTop: 20 }} />
              <div className="aside-skeleton-row">
                <div className="skeleton" style={{ height: 22, width: 56 }} />
                <div className="skeleton" style={{ height: 22, width: 76 }} />
              </div>
            </div>
          </div>
        )}
      </div>
      {reviewsOpen && name && (
        <ReviewsDrawer appId={appId} name={name} summary={review} onClose={closeReviews} />
      )}
    </div>
  )
}
