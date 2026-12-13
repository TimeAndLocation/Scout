import { AppError } from '@shared/ipc'
import type { BuildCandidate, DownloadLink, ForumTopic } from '@shared/types'
import { getBuildInfo } from '../services/steam/buildInfo'
import { emptyResult, type AvailabilityProvider, type ProviderContext, type ProviderResult } from './provider'

/**
 * Sample-data provider so the UI can be built and demoed without cs.rin.ru.
 * Results are deterministic per app id. Roughly one in five games comes back
 * "not found" so that state is easy to see. Every link points at example.com.
 */

function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new AppError('CANCELLED', 'Cancelled'))
    const t = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(new AppError('CANCELLED', 'Cancelled'))
      },
      { once: true }
    )
  })
}

function topicUrl(id: number): string {
  return `https://cs.rin.ru/forum/viewtopic.php?t=${id}`
}

function slug(s: string): string {
  return s.replace(/[^\w]+/g, '_').replace(/^_|_$/g, '')
}

function links(name: string, seed: number): DownloadLink[] {
  const s = slug(name)
  const all: DownloadLink[] = [
    { label: 'Multi-up mirror', url: `https://example.com/multiup/${s}`, host: 'multiup.io', kind: 'filehost', size: `${(seed % 60) + 4}.2 GB` },
    { label: 'example.com', url: `https://example.com/files/${s}.7z`, host: 'example.com', kind: 'direct', size: `${(seed % 60) + 4}.1 GB` },
    { label: 'Torrent', url: `https://example.com/torrent/${s}.torrent`, host: 'cs.rin.ru', kind: 'torrent', size: `${(seed % 60) + 4}.2 GB` },
    { label: 'Pixeldrain', url: `https://example.com/pixeldrain/${s}`, host: 'pixeldrain.com', kind: 'filehost', note: '3 parts' },
    { label: 'Magnet', url: `magnet:?xt=urn:btih:${(seed * 7919).toString(16).padStart(40, '0')}&dn=${s}`, kind: 'magnet' }
  ]
  return all.filter((_, i) => (seed >>> i) & 1 || i === 0)
}

async function fakeBuilds(appId: number | undefined, name: string, seed: number): Promise<BuildCandidate[]> {
  const info = appId ? await getBuildInfo(appId).catch(() => undefined) : undefined
  const now = Date.now()
  const pubId = info?.publicBuildId
  const pubAt = info?.publicUpdatedAt ?? now - 5 * 86_400_000
  const olderBranch = info?.branches.find((b) => b.name !== 'public' && !b.passwordRequired && b.buildId !== pubId)

  const builds: BuildCandidate[] = [
    {
      id: 'b1',
      label: pubId ? `Build ${pubId}` : 'Latest upload',
      buildId: pubId,
      postedAt: new Date(pubAt + 9 * 3_600_000).toISOString(),
      flavor: 'Clean Steam files',
      notes: 'Steamless + Goldberg included. Drop-in replacement for the previous upload.',
      sourcePostUrl: `${topicUrl(seed % 100000)}&p=${seed % 900000}#p1`,
      links: links(name, seed)
    },
    {
      id: 'b2',
      label: olderBranch ? `Build ${olderBranch.buildId}` : 'v1.0.3',
      buildId: olderBranch?.buildId,
      version: olderBranch ? undefined : '1.0.3',
      postedAt: new Date(pubAt - 47 * 86_400_000).toISOString(),
      flavor: 'Repack',
      sourcePostUrl: `${topicUrl(seed % 100000)}&p=${(seed % 900000) - 311}#p2`,
      links: links(name, seed >>> 3)
    }
  ]
  if (seed % 3 === 0) {
    builds.push({
      id: 'b3',
      label: 'Day-one release',
      postedAt: new Date(pubAt - 190 * 86_400_000).toISOString(),
      notes: 'Original release build. Kept for old saves.',
      links: links(name, seed >>> 5).slice(0, 1)
    })
  }
  return builds
}

export const mockProvider: AvailabilityProvider = {
  id: 'mock',
  label: 'Sample data',
  mock: true,

  async searchForums(query: string, ctx: ProviderContext): Promise<ForumTopic[]> {
    await sleep(500, ctx.signal)
    const q = query.trim()
    if (!q) return []
    const seed = hash(q.toLowerCase())
    if (seed % 7 === 0) return []
    const suffixes = ['', ' [Clean Steam Files]', ' - Deluxe Edition', ' (Multiplayer fix)', ' + All DLCs', ' Demo']
    return suffixes.slice(0, 3 + (seed % 4)).map((suffix, i) => {
      const id = (seed % 90000) + 10000 + i * 37
      return {
        id: String(id),
        title: `${q}${suffix}`,
        url: topicUrl(id),
        forumName: i === 0 ? 'Main Forum' : i % 2 ? 'Steam Content Sharing' : 'Games Updates',
        author: ['vaporizer', 'hollowfang', 'sparrowhawk', 'nullbyte'][(seed + i) % 4],
        replies: (seed >>> i) % 900,
        views: ((seed >>> i) % 90000) + 1000,
        lastPostAt: new Date(Date.now() - ((seed >>> i) % 400) * 3_600_000).toISOString()
      }
    })
  },

  async checkGame(game, ctx): Promise<ProviderResult> {
    const seed = hash(String(game.appId))
    ctx.report('Searching cs.rin.ru', `"${game.name}"`)
    await sleep(700, ctx.signal)
    if (seed % 5 === 0) {
      return emptyResult({
        status: 'not-found',
        message: `No topic on cs.rin.ru matched "${game.name}".`
      })
    }
    ctx.report('Reading topic', 'Main Forum')
    await sleep(600, ctx.signal)
    ctx.report('Collecting download links')
    const builds = await fakeBuilds(game.appId, game.name, seed)
    await sleep(400, ctx.signal)
    const id = (seed % 90000) + 10000
    return emptyResult({
      status: 'found',
      topic: {
        id: String(id),
        title: `${game.name} [Clean Steam Files]`,
        url: topicUrl(id),
        forumName: 'Main Forum',
        appId: game.appId
      },
      otherTopics: [
        { id: String(id + 1), title: `${game.name} - Soundtrack`, url: topicUrl(id + 1), forumName: 'Steam Content Sharing' }
      ],
      builds
    })
  },

  async checkTopic(topic, ctx): Promise<ProviderResult> {
    const seed = hash(topic.url)
    ctx.report('Reading topic')
    await sleep(700, ctx.signal)
    ctx.report('Collecting download links')
    const name = topic.title ?? `Topic ${new URL(topic.url).searchParams.get('t') ?? ''}`.trim()
    const builds = await fakeBuilds(topic.appId, name, seed)
    return emptyResult({
      status: 'found',
      topic: { id: String(seed), title: name, url: topic.url, appId: topic.appId },
      builds
    })
  }
}
