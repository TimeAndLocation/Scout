import { app } from 'electron'
import { join } from 'node:path'
import { AppError } from '@shared/ipc'
import type { BuildUpload, ForumTopic } from '@shared/types'
import { createCache, onClearCaches, type TtlCache } from '../../services/cache'
import { getSettings } from '../../services/settings'
import { emptyResult, type AvailabilityProvider, type ProviderContext, type ProviderResult, type TopicRef } from '../provider'
import { currentSession, fetchHtml, onSessionChange, signedOut } from './client'
import { RECENT_TAIL_PAGES, TopicPageStore } from './pageCache'
import { CSRIN_FORUM, parseSearch, parseTopic, searchTitle, titleScore, topicUrl } from './parser'
import { groupBuilds } from './releases'
import { AdaptiveScheduler, assembleBuilds, planOffsets, selectTargetOffsets } from './scheduler'

type TopicPage = ReturnType<typeof parseTopic>

// Kept small on purpose: the scheduler paces requests, these only bound how
// many pages are queued ahead (see scheduler.ts for the forum's limits).
const INITIAL_BURST_PAGES = 10
const WORKER_LIMIT = 3
const PARTIAL_EVERY_PAGES = 10
const FLUSH_EVERY_PAGES = 15
const MAX_THROTTLE_RETRIES = 2

// Topic pages are never cached in memory: they carry uploader details, which
// only live for the check that read them (see clearUploader).
const searches = createCache<ForumTopic[]>(4 * 60_000, 60)
const scheduler = new AdaptiveScheduler()

let pageStore: TopicPageStore | null = null

function getPageStore(): TopicPageStore {
  if (!pageStore) {
    let filePath: string | undefined
    try {
      filePath = join(app.getPath('userData'), 'csrin-pages.json')
    } catch {
      filePath = undefined
    }
    pageStore = new TopicPageStore(filePath)
  }
  return pageStore
}

onClearCaches(() => {
  getPageStore().clear()
})

onSessionChange(() => {
  getPageStore().clear()
  scheduler.reset()
})

export function clearCsrinDiskCache(): void {
  getPageStore().clear()
}

function requireLogin(): never {
  signedOut()
  throw new AppError('LOGIN_REQUIRED', 'Sign in to cs.rin.ru to search topics and see download links.')
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  if (err instanceof AppError && err.code === 'CANCELLED') return true
  return err instanceof Error && err.name === 'AbortError'
}

async function readPage<Value>(
  url: string,
  signal: AbortSignal,
  cache: TtlCache<Value> | undefined,
  parse: (html: string) => Value
): Promise<Value> {
  const session = currentSession()
  const key = `${session}:${url}`
  const ensureCurrent = (): void => {
    if (signal.aborted) throw new AppError('CANCELLED', 'Cancelled')
    if (session !== currentSession()) throw new AppError('CANCELLED', 'Session changed')
  }

  ensureCurrent()
  const fastHit = cache?.get(key)
  if (fastHit) return fastHit

  for (let attempt = 0; attempt <= MAX_THROTTLE_RETRIES; attempt++) {
    try {
      const result = await scheduler.run<{ retry: true } | { retry: false; value: Value }>(signal, async () => {
        ensureCurrent()
        const hit = cache?.get(key)
        if (hit) return { value: { retry: false, value: hit } }
        const page = await fetchHtml(url, signal)
        ensureCurrent()
        if (page.status === 429 || page.status === 503) {
          if (attempt < MAX_THROTTLE_RETRIES) {
            return { value: { retry: true }, outcome: { throttled: true } }
          }
          scheduler.record({ throttled: true })
          throw new AppError('HTTP', 'Too many requests. Wait a few minutes before trying again.')
        }
        if (page.status === 401 || /ucp\.php\?.*mode=login/i.test(page.url)) requireLogin()
        if (page.status >= 400) throw new AppError('HTTP', `cs.rin.ru returned HTTP ${page.status}.`)
        const parsed = parse(page.html)
        cache?.set(key, parsed)
        return { value: { retry: false, value: parsed }, outcome: { fetchMs: page.fetchMs } }
      })
      if (!result.retry) return result.value
    } catch (err) {
      if (isAbortError(err, signal)) throw new AppError('CANCELLED', 'Cancelled')
      throw err
    }
  }
  throw new AppError('HTTP', 'Too many requests. Wait a few minutes before trying again.')
}

async function searchForums(query: string, ctx: ProviderContext): Promise<ForumTopic[]> {
  const keywords = query.trim()
  if (!keywords) return []
  ctx.report('Searching cs.rin.ru', keywords)
  const params = new URLSearchParams({ keywords, sf: 'titleonly', sr: 'topics' })
  return readPage(`${CSRIN_FORUM}/search.php?${params}`, ctx.signal, searches, (html) => {
    const result = parseSearch(html)
    if (result.loginRequired || (result.guest && !result.topics.length && !result.empty)) requireLogin()
    if (result.error) throw new AppError('HTTP', result.error)
    if (!result.topics.length && !result.empty) throw new AppError('PARSE', 'Could not read the forum search results. Try fewer words.')
    return result.topics
  })
}

function readTopic(url: string, signal: AbortSignal): Promise<TopicPage> {
  return readPage(url, signal, undefined, (html) => {
    const page = parseTopic(html, Date.now(), { uploaders: getSettings().uploaderBadges })
    if (page.loginRequired || page.guest) requireLogin()
    if (page.error) throw new AppError('HTTP', page.error)
    if (!page.signedIn || !page.topic || !page.postCount) {
      throw new AppError('PARSE', 'Could not read this topic. Check that it is available to your account.')
    }
    return page
  })
}

function buildResult(
  topic: ForumTopic,
  appIdFallback: number | undefined,
  pageBuilds: Map<number, BuildUpload[]>,
  otherTopics: ForumTopic[],
  scannedPages: number,
  totalPages: number
): ProviderResult {
  const assembled = assembleBuilds(pageBuilds)
  return emptyResult({
    topic: { ...topic, appId: topic.appId ?? appIdFallback },
    status: assembled.length ? 'found' : 'not-found',
    message: assembled.length ? undefined : 'This topic has no recognized download links.',
    builds: groupBuilds(assembled),
    scannedPages,
    totalPages,
    otherTopics
  })
}

async function checkTopic(
  ref: TopicRef,
  ctx: ProviderContext,
  first?: TopicPage,
  otherTopics: ForumTopic[] = []
): Promise<ProviderResult> {
  const url = topicUrl(ref.url)
  if (!url) throw new AppError('PARSE', 'Enter a cs.rin.ru forum topic or post URL.')
  ctx.report('Reading topic', ref.title)
  let page = first ?? await readTopic(url, ctx.signal)
  if (url.includes('?p=') && page.topic) {
    ctx.report('Reading first page', page.topic.title)
    page = await readTopic(page.topic.url, ctx.signal)
  }
  const topic = page.topic!
  const pageBuilds = new Map<number, BuildUpload[]>([[0, page.builds]])
  const plan = planOffsets(page.offsets, page.postCount)
  let topicTotalPages = 1 + plan.offsetsDescending.length
  const targetOffsets = selectTargetOffsets(plan.offsetsDescending, ref.maxPages)
  if (!targetOffsets.length) {
    return buildResult(topic, ref.appId, pageBuilds, otherTopics, 1, topicTotalPages)
  }

  const step = plan.step
  let maxOffset = plan.maxOffset
  const tailStart = Math.max(step, maxOffset - (RECENT_TAIL_PAGES - 1) * step)
  const maxHistoricalOffset = tailStart - step
  const minTargetOffset = targetOffsets[targetOffsets.length - 1]
  const store = getPageStore()
  const cachedHistorical = maxHistoricalOffset >= step ? store.getTopicPages(topic.id, step) : new Map()
  const candidateAnchor = maxHistoricalOffset >= step ? store.anchorOffset(topic.id, step, maxHistoricalOffset) : undefined
  const anchor = candidateAnchor !== undefined && candidateAnchor > minTargetOffset ? candidateAnchor : undefined

  const allTarget = new Set<number>([0, ...targetOffsets])
  const fetched = new Set<number>([0])
  let completed = 1
  let savedSinceFlush = 0
  let anchorPage: TopicPage | undefined

  const recordHistorical = (offset: number, p: TopicPage): void => {
    if (offset > 0 && offset <= maxHistoricalOffset && p.postCount === step) {
      store.setPage(topic.id, step, offset, {
        savedAt: Date.now(),
        postCount: p.postCount,
        firstPostId: p.firstPostId,
        lastPostId: p.lastPostId,
        builds: p.builds
      })
      if (++savedSinceFlush >= FLUSH_EVERY_PAGES) {
        savedSinceFlush = 0
        store.flush()
      }
    }
  }

  const runBatch = async (
    initialOffsets: number[],
    stage: string,
    emitPartials: boolean,
    onPage?: (offset: number, p: TopicPage) => void
  ): Promise<void> => {
    if (!initialOffsets.length) return
    const queue = [...initialOffsets]
    const queued = new Set<number>(initialOffsets)
    const batchController = new AbortController()
    const onParentAbort = (): void => batchController.abort(ctx.signal.reason)
    if (ctx.signal.aborted) throw new AppError('CANCELLED', 'Cancelled')
    ctx.signal.addEventListener('abort', onParentAbort, { once: true })

    let firstError: unknown
    let pagesSinceEmit = 0
    let buildsAtLastEmit = 0
    for (const list of pageBuilds.values()) buildsAtLastEmit += list.length

    const worker = async (): Promise<void> => {
      while (!batchController.signal.aborted) {
        const offset = queue.shift()
        if (offset === undefined) break
        const p = await readTopic(`${topic.url}&start=${offset}`, batchController.signal)
        if (p.topic?.id !== topic.id) throw new AppError('PARSE', 'Forum pagination changed topics.')
        pageBuilds.set(offset, p.builds)
        fetched.add(offset)
        if (offset === anchor) anchorPage = p
        if (onPage) onPage(offset, p)
        else recordHistorical(offset, p)

        // If new posts appeared past maxOffset mid-scan, pick them up too.
        for (const discovered of p.offsets) {
          if (discovered > maxOffset && Number.isSafeInteger(discovered)) {
            for (let next = maxOffset + step; next <= discovered; next += step) {
              topicTotalPages++
              allTarget.add(next)
              if (!fetched.has(next) && !queued.has(next)) {
                queued.add(next)
                queue.unshift(next)
              }
            }
            maxOffset = discovered
          }
        }

        completed++
        const total = allTarget.size
        const ratio = Math.min(1, completed / total)
        const detail = `${completed} of ${total} pages`

        if (emitPartials && ctx.emitPartial) {
          pagesSinceEmit++
          let currentBuilds = 0
          for (const list of pageBuilds.values()) currentBuilds += list.length
          if (pagesSinceEmit >= PARTIAL_EVERY_PAGES && (currentBuilds > buildsAtLastEmit || pagesSinceEmit >= PARTIAL_EVERY_PAGES * 2)) {
            pagesSinceEmit = 0
            buildsAtLastEmit = currentBuilds
            ctx.emitPartial(buildResult(topic, ref.appId, pageBuilds, otherTopics, fetched.size, topicTotalPages), stage, detail, ratio)
            continue
          }
        }
        ctx.report(stage, detail, ratio)
      }
    }

    const workers = Array.from({ length: Math.min(WORKER_LIMIT, queue.length) }, () =>
      worker().catch((err) => {
        if (!firstError) {
          firstError = err
          batchController.abort(err)
        }
      })
    )

    try {
      await Promise.all(workers)
    } finally {
      ctx.signal.removeEventListener('abort', onParentAbort)
    }
    if (firstError) throw firstError
    if (ctx.signal.aborted) throw new AppError('CANCELLED', 'Cancelled')
  }

  try {
    // Phase 1: burst the newest pages (plus anchor page if we have cached history inside the target window).
    const phase1: number[] = []
    if (anchor !== undefined) {
      const aboveAnchor = targetOffsets.filter((o) => o > anchor)
      phase1.push(...aboveAnchor.slice(0, INITIAL_BURST_PAGES))
      phase1.push(anchor)
    } else {
      phase1.push(...targetOffsets.slice(0, INITIAL_BURST_PAGES))
    }

    const phase1Historical: Array<[number, TopicPage]> = []
    const phase1Stage = allTarget.size > INITIAL_BURST_PAGES + 1 ? 'Scanning latest pages' : 'Collecting download links'
    ctx.report(phase1Stage, `1 of ${allTarget.size} pages`, 1 / allTarget.size)
    await runBatch(phase1, phase1Stage, false, (offset, p) => {
      if (offset > 0 && offset <= maxHistoricalOffset && p.postCount === step) phase1Historical.push([offset, p])
    })

    // Verify cached history against the freshly fetched anchor page before writing new historical entries.
    if (anchor !== undefined && anchorPage) {
      const expected = cachedHistorical.get(anchor)
      if (expected?.firstPostId && anchorPage.firstPostId === expected.firstPostId) {
        for (const [offset, cached] of cachedHistorical) {
          if (offset < anchor && allTarget.has(offset) && !fetched.has(offset)) {
            pageBuilds.set(offset, cached.builds)
            fetched.add(offset)
            completed++
          }
        }
      } else {
        store.invalidateTopic(topic.id)
      }
    }
    for (const [offset, p] of phase1Historical) recordHistorical(offset, p)

    // Phase 2: scan any remaining uncached older pages in the target window newest-first, streaming live results.
    const phase2 = [...allTarget].filter((offset) => !fetched.has(offset)).sort((a, b) => b - a)
    if (phase2.length > 0) {
      const detail = `${completed} of ${allTarget.size} pages`
      ctx.emitPartial?.(
        buildResult(topic, ref.appId, pageBuilds, otherTopics, fetched.size, topicTotalPages),
        'Scanning older pages',
        detail,
        Math.min(1, completed / allTarget.size)
      )
      await runBatch(phase2, 'Scanning older pages', true)
    }
  } finally {
    store.flush()
  }

  return buildResult(topic, ref.appId, pageBuilds, otherTopics, fetched.size, topicTotalPages)
}

export const csrinProvider: AvailabilityProvider = {
  id: 'csrin',
  label: 'cs.rin.ru',
  mock: false,
  searchForums,
  checkTopic,

  async checkGame(game, ctx) {
    const query = searchTitle(game.name)
    const results = await searchForums(query, ctx)
    const candidates = results.map((topic) => ({ topic, score: titleScore(topic.title, query) }))
      .sort((left, right) => right.score - left.score)
      .slice(0, 4)

    let fallback: TopicPage | undefined
    let match: TopicPage | undefined

    if (candidates.length > 0) {
      // Check top-ranked candidate first (usually matches immediately, avoiding extra requests).
      const top = candidates[0]
      ctx.report('Checking Steam app ID', top.topic.title)
      const topPage = await readTopic(top.topic.url, ctx.signal)
      if (topPage.topic?.appId === game.appId) {
        match = topPage
      } else {
        if (!topPage.topic?.appId && top.score === 3) fallback = topPage
        // Top candidate missed: check remaining candidates concurrently.
        const rest = candidates.slice(1)
        if (rest.length > 0) {
          ctx.report('Checking Steam app ID', `${rest.length} more topics`)
          const settled = await Promise.allSettled(rest.map(({ topic }) => readTopic(topic.url, ctx.signal)))
          for (let i = 0; i < rest.length; i++) {
            const outcome = settled[i]
            if (outcome.status === 'rejected') throw outcome.reason
            const page = outcome.value
            if (page.topic?.appId === game.appId) {
              match = page
              break
            }
            if (!page.topic?.appId && rest[i].score === 3) fallback ??= page
          }
        }
      }
    }

    const first = match ?? fallback
    if (!first?.topic) {
      return emptyResult({ status: 'not-found', message: `No topic on cs.rin.ru matched "${game.name}".`, otherTopics: results })
    }
    const otherTopics = results.filter((topic) => topic.id !== first.topic?.id)
    return checkTopic({ ...first.topic, appId: game.appId, maxPages: game.maxPages }, ctx, first, otherTopics)
  }
}
