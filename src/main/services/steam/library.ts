import type { GameNewsItem, GameNewsPage, LibraryArt, LogoPosition } from '@shared/types'
import { bbcodeText, bbcodeToHtml, firstImage, newsKind, steamImageUrl } from '@shared/library'
import { getSettings } from '../settings'
import { createCache } from '../cache'
import { getJson } from '../http'

// Steam data for the library: artwork, launch options and the news feed.
//
//  - IStoreBrowseService/GetItems: hero, cover, header and community icon, with
//    the hashed paths newer apps use. One request covers many apps.
//  - api.steamcmd.net: the library logo and where it sits on the hero, and the
//    executables Steam launches.
//  - store.steampowered.com/events: the announcements and updates the Steam
//    library shows, with their type, cover image and BBCode body.

const ASSET_BASE = 'https://shared.fastly.steamstatic.com/store_item_assets/'
const ICON_BASE = 'https://shared.fastly.steamstatic.com/community_assets/images/apps/'

const newsCache = createCache<GameNewsPage>(15 * 60_000, 100)

interface GetItemsResponse {
  response?: {
    store_items?: Array<{
      appid?: number
      id: number
      assets?: Record<string, string> & { asset_url_format?: string }
    }>
  }
}

interface SteamCmdApp {
  common?: {
    library_assets_full?: {
      library_logo?: {
        image?: Record<string, string>
        image2x?: Record<string, string>
        logo_position?: { pinned_position?: string; width_pct?: string; height_pct?: string }
      }
    }
  }
  config?: {
    launch?: Record<string, { executable?: string; type?: string; config?: { oslist?: string; osarch?: string } }>
  }
}

function assetUrl(format: string | undefined, file: string | undefined): string | undefined {
  if (!format || !file) return undefined
  return ASSET_BASE + format.replace('${FILENAME}', file)
}

/** Hero, cover, header and icon for many apps at once. */
async function storeAssets(appIds: number[]): Promise<Map<number, Partial<LibraryArt>>> {
  const out = new Map<number, Partial<LibraryArt>>()
  if (!appIds.length) return out
  const input = {
    ids: appIds.map((appid) => ({ appid })),
    context: { language: 'english', country_code: (getSettings().region || 'us').toUpperCase() },
    data_request: { include_assets: true }
  }
  const url = `https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(JSON.stringify(input))}`
  const res = await getJson<GetItemsResponse>(url)
  for (const item of res.response?.store_items ?? []) {
    const a = item.assets
    if (!a) continue
    const id = item.appid ?? item.id
    out.set(id, {
      hero: assetUrl(a.asset_url_format, a.library_hero_2x ?? a.library_hero),
      capsule: assetUrl(a.asset_url_format, a.library_capsule),
      header: assetUrl(a.asset_url_format, a.header),
      icon: a.community_icon ? `${ICON_BASE}${id}/${a.community_icon}.jpg` : undefined
    })
  }
  return out
}

/** The library logo and Steam's Windows launch targets. */
async function appInfo(appId: number): Promise<Partial<LibraryArt>> {
  const res = await getJson<{ data?: Record<string, SteamCmdApp> }>(`https://api.steamcmd.net/v1/info/${appId}`, { timeoutMs: 12_000 })
  const app = res.data?.[String(appId)]
  const logo = app?.common?.library_assets_full?.library_logo
  const file = logo?.image2x?.english ?? logo?.image?.english
  const position = logo?.logo_position
  const logoPosition: LogoPosition | undefined = position?.pinned_position
    ? { pinned: position.pinned_position, widthPct: Number(position.width_pct) || 50, heightPct: Number(position.height_pct) || 50 }
    : undefined
  const launch = Object.values(app?.config?.launch ?? {})
  const windows = launch.filter((option) => option.executable && (!option.config?.oslist || option.config.oslist.includes('windows')))
  // Default launch options first, 64-bit before 32-bit.
  windows.sort((a, b) => Number(b.type === 'default') - Number(a.type === 'default') || Number(b.config?.osarch === '64') - Number(a.config?.osarch === '64'))
  return {
    logo: file ? `${ASSET_BASE}steam/apps/${appId}/${file}` : undefined,
    logoPosition,
    steamExecutables: [...new Set(windows.map((option) => option.executable!.replace(/\//g, '\\')))].filter((path) => /\.exe$/i.test(path))
  }
}

/**
 * Artwork and launch options for the given apps. Either source can fail on its
 * own. An app that got nothing at all is left out, so it is tried again later.
 */
export async function libraryArt(appIds: number[]): Promise<Map<number, LibraryArt>> {
  const ids = [...new Set(appIds)].filter((id) => Number.isSafeInteger(id) && id > 0)
  const out = new Map<number, LibraryArt>()
  if (!ids.length) return out
  const [store, ...infos] = await Promise.allSettled([storeAssets(ids), ...ids.map((id) => appInfo(id))])
  if (store.status === 'rejected') console.warn('[library] Steam artwork failed', (store.reason as Error)?.message)
  ids.forEach((id, index) => {
    const info = infos[index]
    if (info.status === 'rejected') console.warn(`[library] steamcmd.net failed for ${id}`, (info.reason as Error)?.message)
    const fromStore = store.status === 'fulfilled' ? store.value.get(id) : undefined
    const fromInfo = info.status === 'fulfilled' ? info.value : undefined
    if (!fromStore && !fromInfo) return
    out.set(id, { ...fromStore, ...fromInfo, fetchedAt: Date.now() })
  })
  return out
}

/** Finds a Steam app id for a folder the user added, by exact title match. */
export async function findAppId(name: string, same: (a: string, b: string) => boolean): Promise<number | undefined> {
  const cc = getSettings().region || 'us'
  const res = await getJson<{ items?: Array<{ id: number; name: string; type: string }> }>(
    `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(name)}&cc=${cc}&l=english`
  )
  return res.items?.find((item) => item.type === 'app' && same(item.name, name))?.id
}

// ---------------------------------------------------------------------------
// News
// ---------------------------------------------------------------------------

interface PartnerEvent {
  gid: string
  event_name: string
  event_type: number
  appid: number
  rtime32_start_time?: number
  published?: number
  hidden?: number
  jsondata?: string
  announcement_body?: { gid: string; clanid: string; headline: string; posttime: number; body: string }
}

interface EventJson {
  localized_capsule_image?: Array<string | null>
  localized_summary?: Array<string | null>
  localized_subtitle?: Array<string | null>
}

interface NewsResponse {
  appnews?: {
    newsitems?: Array<{ gid: string; title: string; url: string; date: number; contents: string; tags?: string[]; feedname?: string }>
  }
}

const PAGE = 20

function parseJson(raw: string | undefined): EventJson {
  try {
    return raw ? (JSON.parse(raw) as EventJson) : {}
  } catch {
    return {}
  }
}

function fromEvent(event: PartnerEvent, appId: number): GameNewsItem | undefined {
  const post = event.announcement_body
  if (!post || event.hidden === 1 || event.published === 0) return
  const json = parseJson(event.jsondata)
  const capsule = json.localized_capsule_image?.[0]
  const summary = json.localized_summary?.[0] || json.localized_subtitle?.[0] || bbcodeText(post.body)
  return {
    id: event.gid,
    title: event.event_name || post.headline,
    kind: newsKind(event.event_type),
    date: (post.posttime || event.rtime32_start_time || 0) * 1000,
    summary: summary || undefined,
    image: capsule ? steamImageUrl(`{STEAM_CLAN_IMAGE}/${post.clanid}/${capsule}`) : firstImage(post.body),
    bodyHtml: bbcodeToHtml(post.body),
    url: `https://store.steampowered.com/news/app/${appId}/view/${event.gid}`
  }
}

/** Older news API, used when the events endpoint fails. Only the first page. */
async function fallbackNews(appId: number): Promise<GameNewsPage> {
  const res = await getJson<NewsResponse>(
    `https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=${appId}&count=${PAGE}&maxlength=0&feeds=steam_community_announcements`
  )
  const items = (res.appnews?.newsitems ?? []).map<GameNewsItem>((item) => ({
    id: item.gid,
    title: item.title,
    kind: item.tags?.includes('patchnotes') ? 'patch' : 'news',
    date: item.date * 1000,
    summary: bbcodeText(item.contents) || undefined,
    image: firstImage(item.contents),
    bodyHtml: bbcodeToHtml(item.contents),
    url: item.url
  }))
  return { items, next: null }
}

export async function gameNews(appId: number, offset = 0): Promise<GameNewsPage> {
  return newsCache.wrap(`${appId}:${offset}`, async () => {
    const params = new URLSearchParams({
      clan_accountid: '0',
      appid: String(appId),
      offset: String(offset),
      count: String(PAGE),
      l: 'english',
      origin: 'https://store.steampowered.com'
    })
    try {
      const res = await getJson<{ success: number; events?: PartnerEvent[] }>(
        `https://store.steampowered.com/events/ajaxgetpartnereventspageable/?${params}`
      )
      if (res.success !== 1) throw new Error(`success ${res.success}`)
      const events = res.events ?? []
      const items = events.map((event) => fromEvent(event, appId)).filter((item): item is GameNewsItem => !!item)
      return { items, next: events.length >= PAGE ? offset + events.length : null }
    } catch (error) {
      if (offset > 0) throw error
      console.warn('[library] Steam events failed, using the news API', (error as Error).message)
      return fallbackNews(appId)
    }
  })
}
