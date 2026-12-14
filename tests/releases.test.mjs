import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseTopic } from '../src/main/availability/csrin/parser.ts'
import { groupBuilds } from '../src/main/availability/csrin/releases.ts'
import { annotateBuilds } from '../src/main/availability/versionMatch.ts'

const now = new Date(2026, 11, 13, 12).getTime()
const fixture = readFileSync(new URL('fixtures/csrin/uploaders.html', import.meta.url), 'utf8')

test('edit dates come from outside the message and nothing about posters is read', () => {
  const builds = parseTopic(fixture, now).builds
  const [original, recent] = builds
  assert.equal(original.postedAt, new Date(2026, 11, 11, 10, 54).toISOString())
  assert.equal(recent.postedAt, new Date(2026, 11, 12, 15, 5).toISOString())
  // The fixture's posts carry a name, profile link, rank, post count and join date.
  const json = JSON.stringify(builds)
  for (const value of ['Example One', 'u=42', 'memberlist', '1200', '2020-07-12', 'uploader']) assert.equal(json.includes(value), false, value)
})

test('merge aliases before Steam matching and retain all uploads, links and separate patches', () => {
  const uploads = parseTopic(fixture, now).builds
  const groups = groupBuilds(uploads)
  assert.equal(groups.length, 2)
  const [release] = annotateBuilds(groups.filter(group => !group.patchReason), {
    publicBuildId: '12345678', patchNotes: [], branches: []
  })
  assert.equal(release.match.status, 'latest')
  assert.equal(release.label, 'v1.2.34567')
  // Full builds first, newest first; the post without a release type comes last.
  assert.deepEqual(release.uploads.map(upload => upload.id), ['p102-0', 'p101-0', 'p103-0'])
  assert.equal(release.links.length, 1)
  const patches = groups.find(group => group.patchReason)
  assert.deepEqual(patches.uploads.map(upload => upload.patchReason), ['File under 10 MB', 'Crack only'])
  assert.equal(groups.flatMap(group => group.uploads.flatMap(upload => upload.links)).length, 6)
})

test('different build IDs sharing a version never absorb one another or ambiguous posts', () => {
  const [base] = parseTopic(fixture, now).builds
  const make = (id, version, buildId) => ({ ...base, id, version, buildId, label: version || 'Unversioned' })
  const groups = groupBuilds([
    make('a', '1.2', '12345678'), make('b', '1.2', '23456789'), make('c', '1.2'),
    make('d', '12345678'), make('e'), make('f')
  ])
  assert.equal(groups.length, 5)
  assert.equal(groups[0].label, 'Build 12345678')
  assert.deepEqual(groups[0].uploads.map(upload => upload.id), ['a', 'd'])
  assert.equal(groups[1].label, 'Build 23456789')
  assert.equal(groups[2].buildId, undefined)
})

test('prefer unmarked mirrors, then the newest upload', () => {
  const [base] = parseTopic(fixture, now).builds
  const make = (year, warned = false) => ({
    ...base, id: String(year), postedAt: String(year),
    links: [{ ...base.links[0], hostWarning: warned }]
  })
  const uploads = [make(2026, true), make(2021), make(2023), make(2022)]
  assert.equal(groupBuilds(uploads)[0].id, 'release:build:12345678')
  assert.equal(groupBuilds(uploads)[0].uploads[0].id, '2023')
})

test('patch keywords, decimal comma sizes and unversioned files are handled without discarding links', () => {
  const topic = readFileSync(new URL('fixtures/csrin/topic.html', import.meta.url), 'utf8')
  const parse = text => parseTopic(topic.replace('RAM: 2 GB', `${text}<br>https://example.invalid/archive.zip`)).builds[0]
  for (const keyword of ['fix', 'Patch', 'Update only', 'Crack-only', '9,12 MiB', 'Online Fix', 'Crack & Fix', 'Fix only', 'Patch for Clean Steam Files']) {
    assert.ok(parse(keyword).patchReason, `expected patchReason for "${keyword}"`)
  }
  for (const full of [
    'Repack 2 GB with patch notes',
    'Game v1.6.0 (incl Multiplayer Fix) /// Repack',
    'Game v1.5.0 | Build 24938864 | Patched with Online-Fix',
    'Game v1.5.0 + Online-Fix',
    'Game v1.5.0 (Online-Fix) /// Repack',
    'Crack: Online-Fix'
  ]) {
    assert.equal(parse(full).patchReason, undefined, `did not expect patchReason for "${full}"`)
  }
  assert.equal(parse('Full game').label, 'Unversioned')
  assert.equal(parse('Game (1.2.34567/dlc)').version, '1.2.34567')
  assert.equal(parse('Version 04.09.2025 Build 12345678').label, 'Build 12345678')
  // A full release followed by a separate fix heading still splits cleanly.
  const multi = parseTopic(topic.replace('RAM: 2 GB', `Game v1.6.0 Repack (2.28 GB)<br>
    https://pixeldrain.com/u/FullGame1<br>
    Multiplayer Fix:<br>
    https://pixeldrain.com/u/FixOnly01`)).builds
  assert.equal(multi.length, 2)
  assert.equal(multi[0].patchReason, undefined)
  assert.equal(multi[0].flavor, 'Repack')
  assert.equal(multi[1].patchReason, 'Patch or fix')
})

test('prefer mirrors Scout can download directly over browser-only hosts', () => {
  const [base] = parseTopic(fixture, now).builds
  const make = (id, url, postedAt) => ({
    ...base, id, postedAt,
    links: [{ url, host: new URL(url).hostname, kind: 'filehost', label: 'mirror', hostWarning: false }]
  })
  const browser = make('browser', 'https://filesyard.com/f/abc12345', '2026')
  const direct = make('pixeldrain', 'https://pixeldrain.com/u/AbCd1234', '2024')
  assert.equal(groupBuilds([browser, direct])[0].uploads[0].id, 'pixeldrain')
})

test('tiny torrent metadata is not the game size and a note after mirrors is not a patch heading', () => {
  const topic = readFileSync(new URL('fixtures/csrin/topic.html', import.meta.url), 'utf8')
  const [upload] = parseTopic(topic.replace('RAM: 2 GB', `Repack (2,31 GB)<br>
    <a href="./download/file.php?id=10">example.torrent</a> [94.57 KiB]<br>
    Notes: The next patch will be announced separately.`)).builds
  assert.equal(upload.links[0].size, '2,31 GB')
  assert.equal(upload.links[0].note, 'Torrent file: 94.57 KiB')
  assert.equal(upload.patchReason, undefined)
})
