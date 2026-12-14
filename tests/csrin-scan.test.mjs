import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { TopicPageStore } from '../src/main/availability/csrin/pageCache.ts'
import { withoutUploaders } from '../src/shared/availability.ts'
import { parseTopic } from '../src/main/availability/csrin/parser.ts'
import { AdaptiveScheduler, assembleBuilds, planOffsets, selectTargetOffsets } from '../src/main/availability/csrin/scheduler.ts'

test('planOffsets expands page 1 links into complete descending offsets', () => {
  assert.deepEqual(planOffsets([], 15), { step: 15, maxOffset: 0, offsetsDescending: [] })
  assert.deepEqual(planOffsets([15, 75], 15), {
    step: 15,
    maxOffset: 75,
    offsetsDescending: [75, 60, 45, 30, 15]
  })
  const rimworld = planOffsets([15, 30, 45, 60, 3480], 15)
  assert.equal(rimworld.step, 15)
  assert.equal(rimworld.maxOffset, 3480)
  assert.equal(rimworld.offsetsDescending.length, 232)
  assert.equal(rimworld.offsetsDescending[0], 3480)
  assert.equal(rimworld.offsetsDescending[231], 15)
})

test('selectTargetOffsets caps descending offsets to maxPages (including page 1) or keeps all for full scan', () => {
  const offsets = planOffsets([15, 3480], 15).offsetsDescending
  assert.equal(selectTargetOffsets(offsets, 25).length, 24)
  assert.equal(selectTargetOffsets(offsets, 25)[0], 3480)
  assert.equal(selectTargetOffsets(offsets, 25)[23], 3135)
  assert.equal(selectTargetOffsets(offsets, 50).length, 49)
  assert.equal(selectTargetOffsets(offsets, 100).length, 99)
  assert.equal(selectTargetOffsets(offsets, undefined).length, 232)
  assert.equal(selectTargetOffsets(offsets, 1).length, 0)
  assert.deepEqual(selectTargetOffsets([75, 60, 45, 30, 15], 25), [75, 60, 45, 30, 15])
})

test('assembleBuilds matches ascending scan order regardless of page arrival order', () => {
  const b = (id) => ({ id, label: id, links: [] })
  const newestFirst = new Map([
    [30, [b('p3-0'), b('p3-1')]],
    [0, [b('p1-0')]],
    [15, [b('p2-0'), b('p3-0')]]
  ])
  const ascending = new Map([
    [0, [b('p1-0')]],
    [15, [b('p2-0'), b('p3-0')]],
    [30, [b('p3-0'), b('p3-1')]]
  ])
  assert.deepEqual(
    assembleBuilds(newestFirst).map((x) => x.id),
    ['p3-1', 'p3-0', 'p2-0', 'p1-0']
  )
  assert.deepEqual(assembleBuilds(newestFirst), assembleBuilds(ascending))
})

test('AdaptiveScheduler bursts concurrently, drops to shaped concurrency on slow RTT, and aborts queued work', async () => {
  let clock = 10_000
  const scheduler = new AdaptiveScheduler({
    burstConcurrency: 6,
    shapedConcurrency: 2,
    burstSoftLimit: 12,
    slowRttMs: 900,
    fastRttMs: 500,
    drainRatePerMs: 0.5 / 1000,
    backoffMs: 50,
    minIntervalMs: 0,
    now: () => clock
  })

  // Fresh bucket allows full burst concurrency.
  assert.equal(scheduler.currentLimit(), 6)

  let inFlight = 0
  let maxInFlight = 0
  await Promise.all(
    Array.from({ length: 6 }, () =>
      scheduler.run(undefined, async () => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 15))
        inFlight--
        return { value: true, outcome: { fetchMs: 250 } }
      })
    )
  )
  assert.equal(maxInFlight, 6)

  // Recording a slow response immediately drops concurrency to shapedConcurrency (2).
  scheduler.record({ fetchMs: 1850 })
  assert.equal(scheduler.isShaped(), true)
  assert.equal(scheduler.currentLimit(), 2)

  // Queued tasks respect AbortSignal without starting.
  let releaseFirst
  const hold = new Promise((r) => { releaseFirst = r })
  const t1 = scheduler.run(undefined, async () => { await hold; return { value: 1 } })
  const t2 = scheduler.run(undefined, async () => { await hold; return { value: 2 } })
  const ac = new AbortController()
  let ranCancelled = false
  const t3 = scheduler.run(ac.signal, async () => {
    ranCancelled = true
    return { value: 3 }
  })
  ac.abort(new Error('stopped'))
  await assert.rejects(t3, /stopped/)
  releaseFirst()
  assert.deepEqual(await Promise.all([t1, t2]), [1, 2])
  assert.equal(ranCancelled, false)

  // After idle drain + two fast responses, burst concurrency recovers.
  clock += 60_000
  scheduler.record({ fetchMs: 250 })
  scheduler.record({ fetchMs: 250 })
  assert.equal(scheduler.isShaped(), false)
  assert.equal(scheduler.currentLimit(), 6)

  // Throttled response engages backoff and drops limit to 0 until backoff expires.
  scheduler.record({ throttled: true })
  assert.equal(scheduler.currentLimit(), 0)
  clock += 60
  assert.equal(scheduler.currentLimit(), 2)
})

test('AdaptiveScheduler defaults stay well inside the forum burst and space requests once shaped', async () => {
  const fresh = new AdaptiveScheduler()
  assert.ok(fresh.currentLimit() <= 3, 'small opening burst')
  fresh.record({ fetchMs: 5000 })
  assert.equal(fresh.currentLimit(), 1, 'one request at a time once shaped')

  const scheduler = new AdaptiveScheduler({ burstConcurrency: 3, shapedConcurrency: 1, burstSoftLimit: 2, minIntervalMs: 40 })
  const starts = []
  await Promise.all(Array.from({ length: 5 }, () =>
    scheduler.run(undefined, async () => {
      starts.push(performance.now())
      return { value: true, outcome: { fetchMs: 10 } }
    })
  ))
  assert.equal(starts.length, 5)
  // The first two fit the burst budget; every start after that waits the minimum interval.
  for (let i = 3; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 35, `gap ${i} was ${starts[i] - starts[i - 1]}ms`)
})

test('TopicPageStore never keeps uploader details in memory or on disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scout-pagecache-'))
  const file = join(dir, 'csrin-pages.json')
  try {
    const t0 = 1_000_000
    const uploader = {
      name: 'Example One', profileUrl: 'https://cs.rin.ru/forum/memberlist.php?mode=viewprofile&u=42',
      rank: 'Member', posts: 1200, joinedAt: '2020-07-12T10:45:00.000Z', trust: 'trusted', reasons: ['1,200 forum posts']
    }
    const anonymous = { id: 'p101-0', label: 'v0.9', links: [] }
    const store = new TopicPageStore(file, 1000, 2)
    store.setPage('63720', 15, 15, {
      savedAt: t0, postCount: 15, firstPostId: '16', builds: [{ id: 'p100-0', label: 'v1.0', links: [], uploader }, anonymous]
    }, t0)
    const [kept, plain] = store.getTopicPages('63720', 15, t0).get(15).builds
    assert.equal(kept.uploader, undefined)
    assert.equal(kept.uploaderCleared, true)
    assert.deepEqual(plain, anonymous)
    store.flush()
    const disk = readFileSync(file, 'utf8')
    for (const value of ['Example One', 'u=42', 'Member', '1200', '2020-07-12', 'trusted']) assert.equal(disk.includes(value), false, value)

    // Files from older versions may hold uploader details: they are deleted, not read.
    writeFileSync(file, JSON.stringify({ version: 3, topics: {} }))
    assert.equal(new TopicPageStore(file).getTopicPages('63720', 15, t0).size, 0)
    assert.equal(existsSync(file), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('withoutUploaders drops uploader details from every build and upload', () => {
  const uploader = { name: 'Example One', trust: 'flagged', reasons: [] }
  const upload = { id: 'p1-0', label: 'v1', links: [], uploader }
  const result = { status: 'found', builds: [{ ...upload, uploads: [upload, { id: 'p2-0', label: 'v1', links: [] }] }], otherTopics: [], checkedAt: 0, mock: false }
  const cleared = withoutUploaders(result)
  assert.equal(JSON.stringify(cleared).includes('Example One'), false)
  assert.equal(cleared.builds[0].uploaderCleared, true)
  assert.equal(cleared.builds[0].uploads[0].uploaderCleared, true)
  assert.equal(cleared.builds[0].uploads[1].uploaderCleared, undefined)
  assert.equal(result.builds[0].uploader, uploader)
})

test('TopicPageStore persists full historical pages, enforces anchor/TTL/LRU, and clears cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scout-pagecache-'))
  const file = join(dir, 'csrin-pages.json')
  try {
    const store = new TopicPageStore(file, 1000, 2)
    const t0 = 1_000_000
    const build = { id: 'p100-0', label: 'v1.0', links: [] }

    // Page 0 and partial pages (postCount !== step) are never persisted.
    store.setPage('63720', 15, 0, { savedAt: t0, postCount: 15, firstPostId: '1', builds: [build] }, t0)
    store.setPage('63720', 15, 3480, { savedAt: t0, postCount: 4, firstPostId: '99', builds: [build] }, t0)
    // Full historical pages are persisted.
    store.setPage('63720', 15, 15, { savedAt: t0, postCount: 15, firstPostId: '16', lastPostId: '30', builds: [build] }, t0)
    store.setPage('63720', 15, 30, { savedAt: t0, postCount: 15, firstPostId: '31', lastPostId: '45', builds: [] }, t0)
    store.flush()
    assert.equal(existsSync(file), true)

    // Reload from disk in a fresh instance.
    const reloaded = new TopicPageStore(file, 1000, 2)
    const pages = reloaded.getTopicPages('63720', 15, t0 + 500)
    assert.deepEqual([...pages.keys()].sort((a, b) => a - b), [15, 30])
    assert.equal(reloaded.anchorOffset('63720', 15, 30, t0 + 500), 30)
    assert.equal(reloaded.anchorOffset('63720', 15, 20, t0 + 500), 15)

    // TTL expiration drops old records.
    assert.equal(reloaded.getTopicPages('63720', 15, t0 + 2000).size, 0)

    // LRU eviction respects maxTopics = 2.
    reloaded.setPage('t1', 15, 15, { savedAt: t0, postCount: 15, firstPostId: '1', builds: [] }, t0)
    reloaded.setPage('t2', 15, 15, { savedAt: t0, postCount: 15, firstPostId: '2', builds: [] }, t0)
    reloaded.setPage('t3', 15, 15, { savedAt: t0, postCount: 15, firstPostId: '3', builds: [] }, t0)
    assert.equal(reloaded.getTopicPages('t1', 15, t0).size, 0)
    assert.equal(reloaded.getTopicPages('t2', 15, t0).size, 1)
    assert.equal(reloaded.getTopicPages('t3', 15, t0).size, 1)

    // Clear removes disk file.
    reloaded.flush()
    reloaded.clear()
    assert.equal(existsSync(file), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('parseTopic reports firstPostId and lastPostId for shift detection', () => {
  const html = readFileSync(new URL('fixtures/csrin/replies.html', import.meta.url), 'utf8')
  const parsed = parseTopic(html, Date.UTC(2026, 11, 3, 1))
  assert.equal(parsed.postCount, 2)
  assert.equal(parsed.firstPostId, '3373581')
  assert.equal(parsed.lastPostId, '3373864')
})

test('parseTopic reads nothing about posters when uploader badges are off', async () => {
  const { skipUploaders } = await import('../src/shared/availability.ts')
  const html = readFileSync(new URL('fixtures/csrin/uploaders.html', import.meta.url), 'utf8')
  const on = parseTopic(html, Date.UTC(2026, 11, 3, 1))
  assert.ok(on.builds.some((build) => build.uploader), 'fixture has uploader details')
  const off = parseTopic(html, Date.UTC(2026, 11, 3, 1), { uploaders: false })
  assert.equal(off.builds.length, on.builds.length)
  for (const build of off.builds) {
    assert.equal(build.uploader, undefined)
    assert.equal(build.uploaderSkipped, true)
  }
  // Builds from sample data or the disk cache get the same treatment.
  const skipped = skipUploaders([{ ...on.builds[0], uploaderCleared: true, uploads: [on.builds[0]] }])
  assert.equal(skipped[0].uploader, undefined)
  assert.equal(skipped[0].uploaderCleared, undefined)
  assert.equal(skipped[0].uploaderSkipped, true)
  assert.equal(skipped[0].uploads[0].uploader, undefined)
})
