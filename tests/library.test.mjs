import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bbcodeText, bbcodeToHtml, firstImage, newsKind, rankExecutables, sameTitle } from '../src/shared/library.ts'

const pick = (files, name, steam) => rankExecutables(files, name, steam).find((file) => file.recommended)?.path

test('Steam launch option wins, also inside a wrapper folder', () => {
  const files = [
    { path: 'Hades\\x64\\Hades.exe', size: 9_000_000 },
    { path: 'Hades\\x64Vk\\Hades.exe', size: 9_000_000 },
    { path: 'Hades\\Launcher.exe', size: 50_000_000 }
  ]
  assert.equal(pick(files, 'Hades', ['x64\\Hades.exe']), 'Hades\\x64\\Hades.exe')
  assert.equal(rankExecutables(files, 'Hades', ['x64\\Hades.exe'])[0].steam, true)
})

test('installers, redistributables and crash reporters are never picked', () => {
  const files = [
    { path: 'unins000.exe', size: 3_000_000 },
    { path: '_CommonRedist\\vcredist\\2019\\VC_redist.x64.exe', size: 25_000_000 },
    { path: 'UnityCrashHandler64.exe', size: 1_500_000 },
    { path: 'Stardew Valley.exe', size: 400_000 }
  ]
  assert.equal(pick(files, 'Stardew Valley'), 'Stardew Valley.exe')
  assert.equal(pick([{ path: 'setup.exe', size: 1 }], 'Anything'), undefined)
})

test('the Unreal bootstrap at the root beats the shipping binary deep inside', () => {
  const files = [
    { path: 'Palworld.exe', size: 300_000 },
    { path: 'Pal\\Binaries\\Win64\\Palworld-Win64-Shipping.exe', size: 150_000_000 },
    { path: 'Engine\\Binaries\\Win64\\CrashReportClient.exe', size: 30_000_000 }
  ]
  assert.equal(pick(files, 'Palworld'), 'Palworld.exe')
})

test('a name like the game beats an unrelated tool', () => {
  const files = [
    { path: 'DXSETUP.exe', size: 500_000 },
    { path: 'ModTool.exe', size: 9_000_000 },
    { path: 'HollowKnight.exe', size: 600_000 }
  ]
  assert.equal(pick(files, 'Hollow Knight'), 'HollowKnight.exe')
})

test('BBCode becomes safe HTML', () => {
  const html = bbcodeToHtml('[h1]Patch 1.2[/h1][p]Fixed [b]crash[/b] & stuff[/p][list][*]One[*]Two[/list][img src="{STEAM_CLAN_IMAGE}/1/a.png"][/img][url=javascript:alert(1)]bad[/url][url=https://example.com]ok[/url][p][Fixed] tag text <script>[/p]')
  assert.match(html, /<h2>Patch 1\.2<\/h2>/)
  assert.match(html, /<strong>crash<\/strong> &amp; stuff/)
  assert.match(html, /<ul><li>One<li>Two<\/ul>/)
  assert.match(html, /<img src="https:\/\/clan\.fastly\.steamstatic\.com\/images\/1\/a\.png"/)
  assert.doesNotMatch(html, /javascript/)
  assert.match(html, /bad<a href="https:\/\/example\.com\/">ok<\/a>/)
  assert.match(html, /\[Fixed\] tag text &lt;script&gt;/)
})

test('old-style news keeps line breaks and YouTube becomes a thumbnail link', () => {
  const html = bbcodeToHtml('Line one\nLine two\n[previewyoutube=dQw4w9WgXcQ;full][/previewyoutube]')
  assert.match(html, /Line one<br>Line two/)
  assert.match(html, /href="https:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ"/)
})

test('summary text, first image, event kinds, titles', () => {
  assert.equal(bbcodeText('[p]Hello [b]there[/b][/p][img]https://x.invalid/a.png[/img]'), 'Hello there')
  assert.equal(firstImage('[p]x[/p][img src="{STEAM_CLAN_IMAGE}/5/b.jpg"][/img]'), 'https://clan.fastly.steamstatic.com/images/5/b.jpg')
  assert.equal(newsKind(12), 'patch')
  assert.equal(newsKind(14), 'major')
  assert.equal(newsKind(28), 'news')
  assert.ok(sameTitle('DOOM Eternal™', 'Doom: Eternal'))
  assert.ok(!sameTitle('Hades', 'Hades II'))
})
