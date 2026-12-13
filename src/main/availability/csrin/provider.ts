import { setTimeout as delay } from 'node:timers/promises'
import { AppError } from '@shared/ipc'
import type { ForumTopic } from '@shared/types'
import { createCache, type TtlCache } from '../../services/cache'
import { emptyResult, type AvailabilityProvider, type ProviderContext, type ProviderResult, type TopicRef } from '../provider'
import { currentSession, fetchHtml, signedOut } from './client'
import { CSRIN_FORUM, parseSearch, parseTopic, searchTitle, titleScore, topicUrl } from './parser'

type TopicPage = ReturnType<typeof parseTopic>
const topics = createCache<TopicPage>(4 * 60_000, 500)
const searches = createCache<ForumTopic[]>(4 * 60_000, 60)
let pending = Promise.resolve()
let lastRequest = 0

function requireLogin(): never {
  signedOut()
  throw new AppError('LOGIN_REQUIRED', 'Sign in to cs.rin.ru to search topics and see download links.')
}

function readPage<Value>(
  url: string, ctx: ProviderContext, cache: TtlCache<Value>, parse: (html: string) => Value
): Promise<Value> {
  const session = currentSession()
  const key = `${session}:${url}`
  const { signal } = ctx
  const ensureCurrent = (): void => {
    signal.throwIfAborted()
    if (session !== currentSession()) throw new AppError('CANCELLED', 'Session changed')
  }
  const request = pending.then(async () => {
    ensureCurrent()
    const hit = cache.get(key)
    if (hit) return hit
    const wait = lastRequest + 650 - Date.now()
    if (wait > 0) await delay(wait, undefined, { signal })
    ensureCurrent()
    lastRequest = Date.now()
    const page = await fetchHtml(url, signal)
    ensureCurrent()
    if (page.status === 401 || /ucp\.php\?.*mode=login/i.test(page.url)) requireLogin()
    if (page.status === 429) throw new AppError('HTTP', 'Too many requests. Wait a few minutes before trying again.')
    if (page.status >= 400) throw new AppError('HTTP', `cs.rin.ru returned HTTP ${page.status}.`)
    const parsed = parse(page.html)
    cache.set(key, parsed)
    return parsed
  })
  pending = request.then(() => undefined, () => undefined)
  return request
}

async function searchForums(query: string, ctx: ProviderContext): Promise<ForumTopic[]> {
  const keywords = query.trim()
  if (!keywords) return []
  ctx.report('Searching cs.rin.ru', keywords)
  const params = new URLSearchParams({ keywords, sf: 'titleonly', sr: 'topics' })
  return readPage(`${CSRIN_FORUM}/search.php?${params}`, ctx, searches, (html) => {
    const result = parseSearch(html)
    if (result.loginRequired || (result.guest && !result.topics.length && !result.empty)) requireLogin()
    if (result.error) throw new AppError('HTTP', result.error)
    if (!result.topics.length && !result.empty) throw new AppError('PARSE', 'Could not read the forum search results. Try fewer words.')
    return result.topics
  })
}

function readTopic(url: string, ctx: ProviderContext): Promise<TopicPage> {
  return readPage(url, ctx, topics, (html) => {
    const page = parseTopic(html)
    if (page.loginRequired || page.guest) requireLogin()
    if (page.error) throw new AppError('HTTP', page.error)
    if (!page.signedIn || !page.topic || !page.postCount) {
      throw new AppError('PARSE', 'Could not read this topic. Check that it is available to your account.')
    }
    return page
  })
}

async function checkTopic(ref: TopicRef, ctx: ProviderContext, first?: TopicPage): Promise<ProviderResult> {
  const url = topicUrl(ref.url)
  if (!url) throw new AppError('PARSE', 'Enter a cs.rin.ru forum topic or post URL.')
  ctx.report('Reading topic', ref.title)
  let page = first ?? await readTopic(url, ctx)
  if (url.includes('?p=') && page.topic) {
    ctx.report('Reading first page', page.topic.title)
    page = await readTopic(page.topic.url, ctx)
  }
  const topic = page.topic!
  const builds = [...page.builds]
  let offset = 0
  let pageNumber = 1
  while (true) {
    const next = page.offsets.find((value) => value > offset)
    if (!next) break
    offset = next
    ctx.report('Collecting download links', `Page ${++pageNumber}`)
    page = await readTopic(`${topic.url}&start=${offset}`, ctx)
    if (page.topic?.id !== topic.id) throw new AppError('PARSE', 'Forum pagination changed topics.')
    builds.push(...page.builds)
  }
  const unique = new Map(builds.map((build) => [build.id, build]))
  return emptyResult({
    topic: { ...topic, appId: topic.appId ?? ref.appId },
    status: builds.length ? 'found' : 'not-found',
    message: builds.length ? undefined : 'This topic has no recognized download links.',
    builds: [...unique.values()].reverse().sort((left, right) => (right.postedAt ?? '').localeCompare(left.postedAt ?? ''))
  })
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
    let fallback: TopicPage | undefined
    let match: TopicPage | undefined
    for (const { topic, score } of candidates.slice(0, 4)) {
      ctx.report('Checking Steam app ID', topic.title)
      const page = await readTopic(topic.url, ctx)
      if (page.topic?.appId === game.appId) {
        match = page
        break
      }
      if (!page.topic?.appId && score === 3) fallback ??= page
    }
    const first = match ?? fallback
    if (!first?.topic) {
      return emptyResult({ status: 'not-found', message: `No topic on cs.rin.ru matched "${game.name}".`, otherTopics: results })
    }
    const result = await checkTopic({ ...first.topic, appId: game.appId }, ctx, first)
    result.otherTopics = results.filter((topic) => topic.id !== first.topic?.id)
    return result
  }
}
