import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseTopic, scoreUploader } from '../src/main/availability/csrin/parser.ts'
import { groupBuilds } from '../src/main/availability/csrin/releases.ts'
import { annotateBuilds } from '../src/main/availability/versionMatch.ts'

const now = new Date(2026, 11, 13, 12).getTime()
const fixture = readFileSync(new URL('fixtures/csrin/uploaders.html', import.meta.url), 'utf8')

test('profile and edit metadata come from outside the message', () => {
  const [original, recent] = parseTopic(fixture, now).builds
  assert.equal(original.postedAt, new Date(2026, 11, 11, 10, 54).toISOString())
  assert.equal(original.uploader.profileUrl, 'https://cs.rin.ru/forum/memberlist.php?mode=viewprofile&u=42')
  assert.equal(original.uploader.name, 'Example One')
  assert.equal(original.uploader.posts, 1200)
  assert.equal(original.uploader.joinedAt, new Date(2020, 6, 12, 10, 45).toISOString())
  assert.equal(original.uploader.trust, 'trusted')
  assert.equal(recent.uploader.trust, 'new')
  assert.equal(recent.postedAt, new Date(2026, 11, 12, 15, 5).toISOString())
})

test('trust uses explicit roles or both activity and age, not colour or a donor rank', () => {
  const rate = (days, posts, rank) => scoreUploader({
    name: 'Example', rank, posts, joinedAt: days === undefined ? undefined : new Date(now - days * 86400000).toISOString()
  }, now)
  assert.equal(rate(29, 1200, 'Moderator').trust, 'new')
  assert.equal(rate(30, 12, 'Donor').trust, 'unknown')
  assert.equal(rate(180, 50).trust, 'established')
  assert.equal(rate(730, 999).trust, 'established')
  assert.equal(rate(730, 1000).trust, 'trusted')
  assert.equal(rate(800, 5000, 'Banned').trust, 'flagged')
  assert.equal(rate(undefined, 5000).trust, 'unknown')
  assert.equal(rate(undefined, undefined, 'Moderator').trust, 'trusted')
  assert.match(rate(31, 3).reasons.join(' '), /3 forum posts/)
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
  assert.equal(release.uploader.name, 'Example One')
  assert.equal(release.links.length, 2)
  assert.equal(release.uploads.length, 3)
  assert.deepEqual(release.uploads.map(upload => upload.uploader.trust), ['trusted', 'trusted', 'new'])
  const patches = groups.find(group => group.patchReason)
  assert.deepEqual(patches.uploads.map(upload => upload.patchReason), ['Crack only', 'File under 10 MB'])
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

test('prefer known history, unmarked mirrors, full builds and then recency', () => {
  const [base] = parseTopic(fixture, now).builds
  const make = (trust, year, warned = false) => ({
    ...base, id: String(year), postedAt: String(year), uploader: { ...base.uploader, trust },
    links: [{ ...base.links[0], hostWarning: warned }]
  })
  const uploads = [make('flagged', 2026), make('new', 2025), make('established', 2021),
    make('established', 2022), make('unknown', 2023), make('trusted', 2024, true)]
  assert.equal(groupBuilds(uploads)[0].id, 'release:build:12345678')
  assert.equal(groupBuilds(uploads)[0].uploads[0].id, '2022')
  assert.equal(groupBuilds(uploads.slice(0, 2).concat(make('unknown', 2020)))[0].uploader.trust, 'unknown')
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

test('prefer directly downloadable mirrors among reputable accounts without letting unrated beat trusted', () => {
  const [base] = parseTopic(fixture, now).builds
  const make = (id, trust, url, kind = 'filehost') => ({
    ...base, id, uploader: { ...base.uploader, trust },
    links: [{ url, host: new URL(url).hostname, kind, label: 'mirror', hostWarning: false }]
  })
  const trustedBrowser = make('trusted-browser', 'trusted', 'https://filesyard.com/f/abc12345')
  const establishedDirect = make('est-pixeldrain', 'established', 'https://pixeldrain.com/u/AbCd1234')
  const unknownDirect = make('unk-pixeldrain', 'unknown', 'https://pixeldrain.com/u/EfGh5678')
  assert.equal(groupBuilds([trustedBrowser, establishedDirect, unknownDirect])[0].uploads[0].id, 'est-pixeldrain')
  assert.equal(groupBuilds([trustedBrowser, unknownDirect])[0].uploads[0].id, 'trusted-browser')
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
