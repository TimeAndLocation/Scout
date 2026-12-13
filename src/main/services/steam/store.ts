import * as cheerio from 'cheerio'
import { AppError } from '@shared/ipc'
import type {
  BrowsePage,
  BrowseQuery,
  GameDetails,
  GameSummary,
  PriceInfo,
  ReviewSummary,
  ReviewTone,
  SteamTag
} from '@shared/types'
import { getSettings } from '../settings'
import { createCache } from '../cache'
import { getJson } from '../http'

const STORE = 'https://store.steampowered.com'
const ASSET_BASE = 'https://shared.fastly.steamstatic.com/store_item_assets/'
export const PAGE_SIZE = 48

const browseCache = createCache<BrowsePage>(5 * 60_000, 200)
const detailsCache = createCache<GameDetails>(30 * 60_000, 200)
const assetsCache = createCache<StoreItemAssets | null>(6 * 60 * 60_000, 2000)
const tagsCache = createCache<SteamTag[]>(24 * 60 * 60_000, 2)

function region(): string {
  return getSettings().region || 'us'
}

export function fallbackHeader(appId: number): string {
  return `${ASSET_BASE}steam/apps/${appId}/header.jpg`
}

// ---------------------------------------------------------------------------
// Browse / search (store search results endpoint, HTML fragment)
// ---------------------------------------------------------------------------

const SORT_PARAMS: Record<BrowseQuery['sort'], Record<string, string>> = {
  relevance: { sort_by: '_ASC' },
  'top-sellers': { filter: 'topsellers' },
  reviews: { sort_by: 'Reviews_DESC' },
  'release-new': { sort_by: 'Released_DESC' },
  name: { sort_by: 'Name_ASC' },
  'price-asc': { sort_by: 'Price_ASC' },
  'price-desc': { sort_by: 'Price_DESC' }
}

const PRICE_PARAMS: Record<BrowseQuery['price'], string | undefined> = {
  any: undefined,
  free: 'free',
  'under-5': '5',
  'under-10': '10',
  'under-20': '20',
  'under-40': '40'
}

interface SearchResultsResponse {
  success: number
  results_html: string
  total_count: number
  start: number
}

export async function browse(query: BrowseQuery, start: number): Promise<BrowsePage> {
  const params = new URLSearchParams({
    start: String(start),
    count: String(PAGE_SIZE),
    infinite: '1',
    category1: '998', // games only
    ndl: '1',
    cc: region(),
    l: 'english'
  })
  const term = query.term.trim()
  if (term) params.set('term', term)
  // "Relevance" without a search term is meaningless; fall back to top sellers.
  const sort = !term && query.sort === 'relevance' ? 'top-sellers' : query.sort
  for (const [k, v] of Object.entries(SORT_PARAMS[sort])) params.set(k, v)
  if (query.tagIds.length) params.set('tags', query.tagIds.join(','))
  const maxPrice = PRICE_PARAMS[query.price]
  if (maxPrice) params.set('maxprice', maxPrice)
  if (query.onSale) params.set('specials', '1')

  const url = `${STORE}/search/results/?${params}`
  return browseCache.wrap(url, async () => {
    const res = await getJson<SearchResultsResponse>(url)
    if (!res.success) throw new AppError('HTTP', 'Steam search failed')
    const items = parseSearchResults(res.results_html)
    await attachAssets(items)
    const nextStart = start + PAGE_SIZE
    return {
      items,
      total: res.total_count,
      start,
      nextStart: items.length > 0 && nextStart < res.total_count ? nextStart : null
    }
  })
}

function parseSearchResults(html: string): GameSummary[] {
  const $ = cheerio.load(html)
  const items: GameSummary[] = []
  const seen = new Set<number>()
  $('a.search_result_row').each((_, el) => {
    const row = $(el)
    const rawId = row.attr('data-ds-appid') ?? ''
    // Bundles and packages carry several ids; the grid only shows single apps.
    if (!/^\d+$/.test(rawId)) return
    const appId = Number(rawId)
    if (seen.has(appId)) return
    seen.add(appId)

    const platforms = row.find('.search_platforms .platform_img')
    let tagIds: number[] = []
    try {
      tagIds = JSON.parse(row.attr('data-ds-tagids') ?? '[]')
    } catch {
      /* ignore malformed attribute */
    }

    items.push({
      appId,
      name: row.find('.title').first().text().trim(),
      headerImage: fallbackHeader(appId),
      releaseDate: row.find('.search_released').text().trim() || undefined,
      price: parseSearchPrice(row),
      review: parseSearchReview(row.find('.search_review_summary')),
      platforms: {
        windows: platforms.filter('.win').length > 0,
        mac: platforms.filter('.mac').length > 0,
        linux: platforms.filter('.linux').length > 0
      },
      tagIds
    })
  })
  return items
}

function parseSearchPrice(row: ReturnType<cheerio.CheerioAPI>): PriceInfo | undefined {
  const block = row.find('.search_price_discount_combined')
  const final = block.find('.discount_final_price').first().text().trim()
  if (!final) return undefined
  const original = block.find('.discount_original_price').first().text().trim() || undefined
  const pct = block.find('.discount_pct').first().text().replace(/[^\d]/g, '')
  return {
    final,
    original,
    discountPercent: pct ? Number(pct) : undefined,
    isFree: /free/i.test(final)
  }
}

function reviewTone(label: string): ReviewTone {
  if (/positive/i.test(label)) return 'positive'
  if (/mixed/i.test(label)) return 'mixed'
  if (/negative/i.test(label)) return 'negative'
  return 'none'
}

function toneFromClass(cls: string): ReviewTone {
  if (/positive/.test(cls)) return 'positive'
  if (/mixed/.test(cls)) return 'mixed'
  if (/negative/.test(cls)) return 'negative'
  return 'none'
}

function parseSearchReview(el: ReturnType<cheerio.CheerioAPI>): ReviewSummary | undefined {
  const tooltip = el.attr('data-tooltip-html')
  if (!tooltip) return undefined
  const [label] = tooltip.split('<br>')
  const pct = tooltip.match(/(\d+)% of the ([\d,]+)/)
  return {
    label: label.trim(),
    percent: pct ? Number(pct[1]) : undefined,
    count: pct ? Number(pct[2].replace(/,/g, '')) : undefined,
    tone: toneFromClass(el.attr('class') ?? '')
  }
}

// ---------------------------------------------------------------------------
// Assets (IStoreBrowseService/GetItems gives hashed image paths)
// ---------------------------------------------------------------------------

interface StoreItemAssets {
  header?: string
  libraryHero?: string
  pageBackground?: string
  review?: ReviewSummary
}

interface GetItemsResponse {
  response?: {
    store_items?: Array<{
      appid?: number
      id: number
      success: number
      assets?: Record<string, string> & { asset_url_format?: string }
      reviews?: {
        summary_filtered?: { review_count: number; percent_positive: number; review_score_label?: string }
      }
    }>
  }
}

function assetUrl(format: string | undefined, file: string | undefined): string | undefined {
  if (!format || !file) return undefined
  return ASSET_BASE + format.replace('${FILENAME}', file)
}

async function fetchAssets(appIds: number[]): Promise<Map<number, StoreItemAssets | null>> {
  const out = new Map<number, StoreItemAssets | null>()
  const missing = appIds.filter((id) => {
    const hit = assetsCache.get(String(id))
    if (hit !== undefined) out.set(id, hit)
    return hit === undefined
  })
  if (!missing.length) return out

  const input = {
    ids: missing.map((appid) => ({ appid })),
    context: { language: 'english', country_code: region().toUpperCase() },
    data_request: { include_assets: true, include_reviews: true }
  }
  const url = `https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(JSON.stringify(input))}`
  try {
    const res = await getJson<GetItemsResponse>(url)
    for (const item of res.response?.store_items ?? []) {
      const id = item.appid ?? item.id
      const a = item.assets
      const r = item.reviews?.summary_filtered
      const assets: StoreItemAssets | null = a
        ? {
            header: assetUrl(a.asset_url_format, a.header),
            libraryHero: assetUrl(a.asset_url_format, a.library_hero),
            pageBackground: assetUrl(a.asset_url_format, a.raw_page_background),
            review:
              r && r.review_count && r.review_score_label
                ? {
                    label: r.review_score_label,
                    percent: r.percent_positive,
                    count: r.review_count,
                    tone: reviewTone(r.review_score_label)
                  }
                : undefined
          }
        : null
      assetsCache.set(String(id), assets)
      out.set(id, assets)
    }
  } catch (err) {
    // Images fall back to the unhashed header path, which works for most apps.
    console.warn('[steam] GetItems failed', (err as Error).message)
  }
  return out
}

async function attachAssets(items: GameSummary[]): Promise<void> {
  if (!items.length) return
  const assets = await fetchAssets(items.map((i) => i.appId))
  for (const item of items) {
    const header = assets.get(item.appId)?.header
    if (header) item.headerImage = header
  }
}

// ---------------------------------------------------------------------------
// App details
// ---------------------------------------------------------------------------

interface AppDetailsData {
  type: string
  name: string
  steam_appid: number
  is_free: boolean
  detailed_description?: string
  about_the_game?: string
  short_description?: string
  supported_languages?: string
  header_image: string
  background_raw?: string
  website?: string | null
  pc_requirements?: { minimum?: string; recommended?: string } | []
  developers?: string[]
  publishers?: string[]
  price_overview?: {
    final_formatted: string
    initial_formatted: string
    discount_percent: number
  }
  platforms: { windows: boolean; mac: boolean; linux: boolean }
  metacritic?: { score: number; url?: string }
  categories?: Array<{ id: number; description: string }>
  genres?: Array<{ id: string; description: string }>
  screenshots?: Array<{ path_thumbnail: string; path_full: string }>
  recommendations?: { total: number }
  release_date?: { coming_soon: boolean; date: string }
}

export async function details(appId: number): Promise<GameDetails> {
  const cc = region()
  return detailsCache.wrap(`${appId}:${cc}`, async () => {
    const [res, assets] = await Promise.all([
      getJson<Record<string, { success: boolean; data?: AppDetailsData }>>(
        `${STORE}/api/appdetails?appids=${appId}&cc=${cc}&l=english`
      ),
      fetchAssets([appId])
    ])
    const entry = res[String(appId)]
    if (!entry?.success || !entry.data) {
      throw new AppError('NOT_FOUND', 'Steam has no store page for this app in your region.')
    }
    const d = entry.data
    const a = assets.get(appId)
    const reqs = Array.isArray(d.pc_requirements) ? {} : (d.pc_requirements ?? {})
    const price: PriceInfo | undefined = d.is_free
      ? { final: 'Free', isFree: true }
      : d.price_overview
        ? {
            final: d.price_overview.final_formatted,
            original: d.price_overview.discount_percent ? d.price_overview.initial_formatted : undefined,
            discountPercent: d.price_overview.discount_percent || undefined
          }
        : undefined

    return {
      appId,
      name: d.name,
      type: d.type,
      shortDescription: d.short_description ?? '',
      aboutHtml: d.detailed_description || d.about_the_game || '',
      headerImage: a?.header ?? d.header_image,
      heroImage: a?.libraryHero ?? d.background_raw ?? a?.pageBackground,
      developers: d.developers ?? [],
      publishers: d.publishers ?? [],
      releaseDate: {
        comingSoon: d.release_date?.coming_soon ?? false,
        date: d.release_date?.date ?? ''
      },
      genres: (d.genres ?? []).map((g) => g.description),
      categories: (d.categories ?? []).map((c) => c.description),
      price,
      isFree: d.is_free,
      metacritic: d.metacritic,
      recommendations: d.recommendations?.total,
      platforms: d.platforms,
      screenshots: (d.screenshots ?? []).map((s) => ({ thumb: s.path_thumbnail, full: s.path_full })),
      website: d.website ?? undefined,
      requirements: { minimum: reqs.minimum, recommended: reqs.recommended },
      supportedLanguagesHtml: d.supported_languages,
      review: a?.review,
      storeUrl: `${STORE}/app/${appId}/`
    }
  })
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

export async function tags(): Promise<SteamTag[]> {
  return tagsCache.wrap('popular', async () => {
    const list = await getJson<Array<{ tagid: number; name: string }>>(`${STORE}/tagdata/populartags/english`)
    return list.map((t) => ({ id: t.tagid, name: t.name }))
  })
}
