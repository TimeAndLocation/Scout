import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pruneSummaries, summarizeCheck } from '../src/shared/availability.ts'
import { FolderSizeCache, measureFolder } from '../src/main/library/folderSize.ts'

const result = (over = {}) => ({ status: 'found', provider: 'mock', mock: true, otherTopics: [], builds: [], checkedAt: 1000, ...over })

test('a found check with releases is summarised for the Store', () => {
  const summary = summarizeCheck(result({ builds: [{ match: { status: 'latest' } }, { match: { status: 'older' } }] }), 42)
  assert.deepEqual(summary, { appId: 42, status: 'found', builds: 2, hasLatest: true, mock: true, checkedAt: 1000 })
})

test('a topic without releases counts as not found, errors are not kept', () => {
  assert.equal(summarizeCheck(result({ builds: [] }), 42).status, 'not-found')
  assert.equal(summarizeCheck(result({ status: 'not-found' }), 42).builds, 0)
  assert.equal(summarizeCheck(result({ status: 'error' }), 42), undefined)
  assert.equal(summarizeCheck(result({ status: 'login-required' }), 42), undefined)
  assert.equal(summarizeCheck(result(), undefined), undefined)
})

test('the topic app id is used when the check had none', () => {
  assert.equal(summarizeCheck(result({ topic: { appId: 7, title: 't', url: 'u' } }), undefined).appId, 7)
})

test('pruning keeps the newest check per app and provider kind', () => {
  const list = pruneSummaries(
    [
      { appId: 1, status: 'found', builds: 1, hasLatest: false, mock: false, checkedAt: 1 },
      { appId: 1, status: 'not-found', builds: 0, hasLatest: false, mock: false, checkedAt: 5 },
      { appId: 1, status: 'found', builds: 3, hasLatest: true, mock: true, checkedAt: 2 },
      { appId: 2, status: 'found', builds: 1, hasLatest: false, mock: false, checkedAt: 3 }
    ],
    2
  )
  assert.deepEqual(
    list.map((entry) => [entry.appId, entry.mock, entry.checkedAt]),
    [
      [1, false, 5],
      [2, false, 3]
    ]
  )
})

test('folder size adds every file, skips nothing it can read', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scout-size-'))
  try {
    mkdirSync(join(dir, 'a', 'b'), { recursive: true })
    writeFileSync(join(dir, 'one.bin'), Buffer.alloc(1000))
    writeFileSync(join(dir, 'a', 'two.bin'), Buffer.alloc(2500))
    writeFileSync(join(dir, 'a', 'b', 'three.bin'), Buffer.alloc(10))
    const size = await measureFolder(dir)
    assert.equal(size.bytes, 3510)
    assert.equal(size.files, 3)
    assert.equal(size.partial, undefined)
    const capped = await measureFolder(dir, 1)
    assert.equal(capped.partial, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('folder sizes are cached until they are a day old, and measured once at a time', async () => {
  let calls = 0
  const cache = new FolderSizeCache(undefined, 1000, async () => {
    calls++
    return { bytes: calls, files: 1, measuredAt: 0 }
  })
  const [a, b] = await Promise.all([cache.get('X', 10), cache.get('X', 10)])
  assert.equal(a.bytes, 1)
  assert.equal(b.bytes, 1)
  assert.equal((await cache.get('X', 999)).bytes, 1)
  assert.equal((await cache.get('X', 1001)).bytes, 2)
  assert.equal(calls, 2)
})

test('headings typed in capitals become title case without losing names', async () => {
  const { titleCaseCaps } = await import('../src/shared/text.ts')
  assert.equal(titleCaseCaps('UNLEASH THE FURY OF OLYMPUS'), 'Unleash the Fury of Olympus')
  assert.equal(titleCaseCaps('BATTLE OUT OF HELL'), 'Battle Out of Hell')
  assert.equal(titleCaseCaps('THE BEST RPG OF 2020: DLC AND 4K SUPPORT'), 'The Best RPG of 2020: DLC and 4K Support')
  assert.equal(titleCaseCaps('ZAGREUS’S JOURNEY'), 'Zagreus’s Journey')
  assert.equal(titleCaseCaps('OF GODS', false), 'of Gods')
})
