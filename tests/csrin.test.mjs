import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseSession, parseSearch, parseTopic, topicUrl, searchTitle, titleScore } from '../src/main/availability/csrin/parser.ts'

const fixture = (name) => readFileSync(new URL(`fixtures/csrin/${name}.html`, import.meta.url), 'utf8')

test('login status uses the menu, not copied text in posts', () => {
  assert.deepEqual(parseSession(fixture('search')), { signedIn: true, username: 'Example & Test' })
  const guest = parseTopic(fixture('guest') + '<a href="ucp.php?mode=logout">Logout</a>')
  assert.equal(guest.signedIn, false)
  assert.equal(guest.loginRequired, true)
  assert.deepEqual(guest.builds, [])
})

test('search strips tracking and distinguishes no matches from a cooldown', () => {
  assert.deepEqual(parseSearch(fixture('search')).topics, [{
    id: '95852', url: 'https://cs.rin.ru/forum/viewtopic.php?t=95852', title: '[Info] A Short Hike',
    author: 'Example', forumName: 'Main Forum', replies: 77, views: 14885,
    lastPostAt: new Date(2026, 11, 3, 4, 14).toISOString()
  }])
  assert.equal(parseSearch('<p>No suitable matches were found.</p>').empty, true)
  assert.match(parseSearch('<p class="gen">Please wait 30 seconds before searching.</p>').error, /30 seconds/)
  assert.equal(searchTitle('Hollow Knight™: Silksong® - Deluxe Edition'), 'Hollow Knight Silksong')
  assert.ok(titleScore('[Info] Hollow Knight', 'Hollow Knight') > titleScore('Hollow Knight: Silksong', 'Hollow Knight'))
  assert.equal(topicUrl('https://example.invalid/forum/viewtopic.php?t=42'), undefined)
  assert.equal(topicUrl('http://www.cs.rin.ru/forum/viewtopic.php?p=42#p42'), 'https://cs.rin.ru/forum/viewtopic.php?p=42')
})

test('topic navigation, first-post app ID and no signature uploads', () => {
  const page = parseTopic(fixture('topic'))
  assert.equal(page.topic.appId, 1055540)
  assert.deepEqual(page.offsets, [15, 75])
  assert.deepEqual(page.builds, [])
})

test('real post layouts preserve spoilers, ignore quotes and report download size', () => {
  const { builds } = parseTopic(fixture('replies'), Date.UTC(2026, 11, 3, 1))
  assert.equal(builds.length, 2)
  assert.equal(builds[0].label, 'Build 20289045')
  assert.equal(builds[0].postedAt, '2026-12-03T00:29:00.000Z')
  assert.equal(builds[0].flavor, 'Clean Steam files')
  assert.deepEqual(builds[0].links.map(link => [link.label, link.size]), [['gofile.io', '201 MB'], ['1fichier.com', '201 MB']])
  assert.equal(builds[1].version, '1.11.17')
  assert.equal(builds[1].links[0].kind, 'filehost')
  assert.equal(builds[1].sourcePostUrl, 'https://cs.rin.ru/forum/viewtopic.php?p=3373864#p3373864')
})

test('split builds, deduplicate mirrors, and allow only download schemes', () => {
  const html = fixture('topic').replace('RAM: 2 GB', `Build ID: 123456<br>
    <a href="javascript:alert(1)">Download</a><a href="https://example.invalid/file.torrent">Torrent</a>
    <br>magnet:?xt=urn:btih:0123456789012345678901234567890123456789<br>
    Build 543210<br>https://pixeldrain.com/u/example<br>https://pixeldrain.com/u/example<br>https://pixeldrain.com/u/other`)
  const { builds } = parseTopic(html)
  assert.deepEqual(builds.map(build => build.buildId), ['123456', '543210'])
  assert.deepEqual(builds[0].links.map(link => link.kind), ['torrent', 'magnet'])
  assert.deepEqual(builds[1].links.map(link => link.label), ['pixeldrain.com', 'pixeldrain.com 2'])
})

test('retain host warnings, part numbers and compact hotfix labels', () => {
  const html = fixture('topic').replace('RAM: 2 GB', `Hotfix #36<br>
    <a class="postlink link_unsafe_reveal" href="https://example.invalid/hotfix.zip">Download</a><br>
    <a href="https://example.invalid/hotfix.part1.rar">Part 1/2</a><br>
    <a href="https://example.invalid/hotfix.part2.rar">Part 2/2</a>`)
  const [build] = parseTopic(html).builds
  assert.equal(build.label, 'Hotfix #36')
  assert.match(build.notes, /unsafe/)
  assert.deepEqual(build.links.slice(1).map(link => link.note), ['Part 1/2', 'Part 2/2'])
})

test('forum attachments are direct files unless they are torrents or screenshots', () => {
  const html = fixture('topic').replace('RAM: 2 GB', `Build 7654321<br>
    <a href="./download/file.php?id=11&amp;sid=abc">Game.part1.rar</a><br>
    <a href="./download/file.php?id=12">Game.part2.rar</a><br>
    <a href="./download/file.php?id=13">Torrent</a><br>
    <a href="./download/file.php?id=14">screenshot.png</a><br>
    <a href="https://example.invalid/v1.234/readme">Mirror</a>`)
  const [build] = parseTopic(html).builds
  assert.deepEqual(build.links.map(link => [link.url, link.kind, link.note]), [
    ['https://cs.rin.ru/forum/download/file.php?id=11', 'direct', 'Part 1'],
    ['https://cs.rin.ru/forum/download/file.php?id=12', 'direct', 'Part 2'],
    ['https://cs.rin.ru/forum/download/file.php?id=13', 'torrent', undefined],
    ['https://example.invalid/v1.234/readme', 'other', undefined]
  ])
})

test('archive passwords come from anywhere in the post, own lines first', () => {
  const html = fixture('topic').replace('RAM: 2 GB', `Archive Password: GHRS<br>
    Build 111111<br>https://pixeldrain.com/u/first<br>
    Build 222222<br>Password: <code>other</code><br>https://pixeldrain.com/u/second`)
  const { builds } = parseTopic(html)
  const byId = Object.fromEntries(builds.map(build => [build.buildId, build.passwords]))
  assert.deepEqual(byId['111111'], ['GHRS', 'other'])
  assert.deepEqual(byId['222222'], ['other', 'GHRS'])
})

test('repacks mentioning included fixes stay full releases with passwords and extra hosts', () => {
  const html = fixture('topic').replace('RAM: 2 GB', `Example Game (v1.6.0, incl Multiplayer Fix) [3.53 GB -&gt; 2.28 GB] /// Example Repack<br>
    incl Multiplayer Fix (for Online Play)<br>
    GAME VERSION: v1.6.0 - Build 25723723<br>
    DOWNLOAD SIZE: 2.28 GB<br>
    Utilising Multiplayer Fix from Online-Fix<br>
    Password for the .rar archive is <b>EXAMPLEPW</b><br>
    <a href="https://pixeldrain.com/u/AbCd1234">Pixeldrain</a><br>
    <a href="https://mixdrop.top/f/abc12345">Mixdrop</a><br>
    <a href="https://filecrypt.to/Container/823A26EDE0.html">Filecrypt</a><br>
    <a href="https://vik1ngf1le.online/f/AbCdEf1234">Viking</a><br>
    <a href="https://filesyard.com/f/qtnO5OBSZ6">Direct</a>`)
  const [build] = parseTopic(html).builds
  assert.equal(build.version, '1.6.0')
  assert.equal(build.buildId, '25723723')
  assert.equal(build.patchReason, undefined)
  assert.equal(build.flavor, 'Repack')
  assert.deepEqual(build.passwords, ['EXAMPLEPW'])
  assert.deepEqual(build.links.map(link => [link.host, link.size]), [
    ['pixeldrain.com', '2.28 GB'],
    ['mixdrop.top', '2.28 GB'],
    ['filecrypt.to', '2.28 GB'],
    ['vik1ngf1le.online', '2.28 GB'],
    ['filesyard.com', '2.28 GB']
  ])
})

test('unsafe link overlays warn browser-only hosts, preserve supported containers, and decode base64 URLs', () => {
  const b64 = Buffer.from('https://pixeldrain.com/u/Decoded12').toString('base64')
  const html = fixture('topic').replace('RAM: 2 GB', `Build 999999<br>
    <span class="link_unsafe_overlay"><a class="postlink link_unsafe_reveal" onclick="return false;">rootz.so link</a><span class="link_unsafe"><a href="https://www.rootz.so/d/1naXJI">Rootz</a></span></span><br>
    <span class="link_unsafe_overlay2"><a class="postlink link_unsafe_reveal" onclick="return false;">filecrypt.cc link</a><span class="link_unsafe"><a href="https://filecrypt.cc/Container/3F87ADB99C.html">All Links</a></span></span><br>
    <span class="link_unsafe_overlay2"><a class="postlink link_unsafe_reveal" onclick="return false;">pearcrypt.lol link</a><span class="link_unsafe"><a href="https://pearcrypt.lol/container/abc">Pearcrypt</a></span></span><br>
    <div class="codebox"><div class="codeholder"><ol><li>${b64}</li></ol></div></div>`)
  const [build] = parseTopic(html).builds
  assert.deepEqual(build.links.map(link => [link.host, link.hostWarning]), [
    ['rootz.so', true],
    ['filecrypt.cc', false],
    ['pearcrypt.lol', true],
    ['pixeldrain.com', false]
  ])
})

test('privatebin links and arbitrary forum-flagged filehosts are captured', () => {
  const html = fixture('topic').replace('RAM: 2 GB', `
    <span class="link_unsafe_overlay2"><a class="postlink link_unsafe_reveal" onclick="return false;">privatebin link</a><span class="link_unsafe"><a href="https://privatebin.rinuploads.org/?b5f9be56b84403a6#3pmxKSpapwe8uTBjqS2zeFrDHMGkoJCDCieXB6KJMz3y">Knights College 2 [Win64] (Clean Steam Files)</a></span></span><br>
    <span class="link_unsafe_overlay2"><a class="postlink link_unsafe_reveal" onclick="return false;">unknownhost.xyz link</a><span class="link_unsafe"><a href="https://unknownhost.xyz/d/abc123">Mirror</a></span></span><br>
    <b>Version:</b> <i>[Build 20966590]</i>`)
  const [build] = parseTopic(html).builds
  assert.equal(build.buildId, '20966590')
  assert.equal(build.flavor, 'Clean Steam files')
  assert.deepEqual(build.links.map(link => [link.host, link.kind, link.hostWarning]), [
    ['privatebin.rinuploads.org', 'filehost', false],
    ['unknownhost.xyz', 'filehost', true]
  ])
})

test('links to sites the forum bans are never offered', () => {
  const html = fixture('topic').replace('RAM: 2 GB', `Build ID: 123456<br>
<a href="https://buzzheavier.com/abc123def">Buzzheavier</a> <a href="https://multiup.io/download/0123456789abcdef0123456789abcdef/Game.rar">MultiUp</a> <a href="https://gofile.io/d/AbC123">Gofile</a>`)
  const links = parseTopic(html).builds.flatMap((build) => build.links.map((link) => link.host))
  assert.ok(links.includes('gofile.io'))
  assert.ok(!links.some((host) => /buzzheavier|multiup/.test(host)), links.join(', '))
})
