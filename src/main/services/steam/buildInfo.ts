import type { PatchNote, SteamBranch, SteamBuildInfo } from '@shared/types'
import { createCache } from '../cache'
import { getJson } from '../http'

/**
 * Reference data for "which version is this forum build?".
 *
 *  - api.steamcmd.net: current public build id, last update time, and every
 *    named branch (older patches are often kept as branches, e.g. "patch_7_hf3").
 *  - ISteamNews: recent announcements tagged as patch notes, which usually
 *    carry the human version string ("Hotfix #36", "v1.4.2").
 *
 * Either source can fail independently; callers get whatever was available.
 */

const cache = createCache<SteamBuildInfo>(15 * 60_000, 200)

interface SteamCmdResponse {
  status: string
  data?: Record<
    string,
    {
      depots?: {
        branches?: Record<
          string,
          { buildid: string; timeupdated?: string; description?: string; pwdrequired?: string }
        >
      }
    }
  >
}

interface NewsResponse {
  appnews?: {
    newsitems?: Array<{ title: string; url: string; date: number; tags?: string[] }>
  }
}

const PATCH_TITLE = /\b(patch|hotfix|hot-fix|update|v?\d+\.\d+|build|version|release notes)\b/i

export async function getBuildInfo(appId: number): Promise<SteamBuildInfo> {
  return cache.wrap(String(appId), async () => {
    const info: SteamBuildInfo = { appId, branches: [], patchNotes: [], sources: [] }

    const [cmd, news] = await Promise.allSettled([
      getJson<SteamCmdResponse>(`https://api.steamcmd.net/v1/info/${appId}`, { timeoutMs: 12_000 }),
      getJson<NewsResponse>(
        `https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=${appId}&count=40&maxlength=1&feeds=steam_community_announcements`
      )
    ])

    if (cmd.status === 'fulfilled') {
      const branches = cmd.value.data?.[String(appId)]?.depots?.branches ?? {}
      const list: SteamBranch[] = Object.entries(branches).map(([name, b]) => ({
        name,
        buildId: String(b.buildid),
        updatedAt: b.timeupdated ? Number(b.timeupdated) * 1000 : undefined,
        description: b.description,
        passwordRequired: b.pwdrequired === '1'
      }))
      const pub = list.find((b) => b.name === 'public')
      info.publicBuildId = pub?.buildId
      info.publicUpdatedAt = pub?.updatedAt
      info.branches = list.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      info.sources.push('api.steamcmd.net')
    } else {
      console.warn('[buildInfo] steamcmd.net failed', cmd.reason)
    }

    if (news.status === 'fulfilled') {
      const items = news.value.appnews?.newsitems ?? []
      info.patchNotes = items
        .filter((n) => n.tags?.includes('patchnotes') || PATCH_TITLE.test(n.title))
        .map<PatchNote>((n) => ({ title: n.title, url: n.url, date: n.date * 1000 }))
      info.sources.push('Steam news')
    } else {
      console.warn('[buildInfo] Steam news failed', news.reason)
    }

    return info
  })
}
