import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  domainRank, filecryptContainer, isPixeldrainMirror, gofileCode, hostIdForDomain, mirrorRank, mochaToken, multiupTarget, origridId,
  PIXELDRAIN_MIRROR, pixeldrainTarget, privatebinTarget, supportedHost, vikingfileId
} from '../src/shared/hosts.ts'
import { linkAction, mirrorParts } from '../src/shared/downloads.ts'
import {
  chooseFilecryptLinks, choosePrivatebinLinks, extractPrivatebinUrls, orderMirrors, parseFilecryptRows, parseGofileResponse, parseMochaShare, parseMultiupCsrf,
  parseMultiupMirrors, parseMultiupName, parseMultiupProject, parseOrigridPage, parsePixeldrainInfo, parsePixeldrainList,
  mochaFileUrl, parseSize, parseVikingPage, pixeldrainMirrorUrl, pixeldrainNodeUrl, vikingDownloadLink
} from '../src/main/downloads/hosts/parse.ts'
import { verifyFile } from '../src/main/downloads/verify.ts'

const fixture = (name) => readFileSync(new URL(`./fixtures/hosts/${name}`, import.meta.url), 'utf8')
const link = (url, extra = {}) => ({ label: 'x', url, kind: 'filehost', ...extra })

test('host links are recognised by host and path', () => {
  assert.deepEqual(pixeldrainTarget('https://pixeldrain.com/u/AbCd1234'), { kind: 'file', id: 'AbCd1234' })
  assert.deepEqual(pixeldrainTarget('https://pixeldrain.com/api/file/AbCd1234/info'), { kind: 'file', id: 'AbCd1234' })
  assert.deepEqual(pixeldrainTarget(`https://${PIXELDRAIN_MIRROR}/u/AbCd1234`), { kind: 'file', id: 'AbCd1234' })
  assert.deepEqual(pixeldrainTarget('https://pixeldrain.com/l/List5678'), { kind: 'list', id: 'List5678' })
  assert.equal(pixeldrainTarget('https://pixeldrain.com/'), undefined)
  assert.equal(pixeldrainTarget('https://evil.example/u/AbCd1234'), undefined)
  assert.equal(pixeldrainTarget('https://user:pw@pixeldrain.com/u/AbCd1234'), undefined)

  assert.equal(gofileCode('https://gofile.io/d/AbC123'), 'AbC123')
  assert.equal(gofileCode('https://gofile.io/'), undefined)
  assert.deepEqual(multiupTarget('https://multiup.io/0123456789abcdef0123456789abcdef'), { kind: 'file', hash: '0123456789abcdef0123456789abcdef' })
  assert.deepEqual(multiupTarget('https://multiup.io/en/download/0123456789ABCDEF0123456789abcdef/Game.rar'), { kind: 'file', hash: '0123456789abcdef0123456789abcdef' })
  assert.deepEqual(multiupTarget('https://multiup.io/project/fedcba9876543210fedcba9876543210'), { kind: 'project', hash: 'fedcba9876543210fedcba9876543210' })
  assert.equal(multiupTarget('https://multiup.io/en/upload'), undefined)
  assert.equal(filecryptContainer('https://filecrypt.cc/Container/823A26EDE0.html'), '823A26EDE0')
  assert.equal(filecryptContainer('https://filecrypt.cc/Link/abc.html'), undefined)
  assert.deepEqual(privatebinTarget('https://privatebin.rinuploads.org/?b5f9be56b84403a6#3pmxKSpapwe8uTBjqS2zeFrDHMGkoJCDCieXB6KJMz3y'), {
    host: 'privatebin.rinuploads.org', id: 'b5f9be56b84403a6'
  })
  assert.equal(privatebinTarget('https://privatebin.rinuploads.org/?b5f9be56b84403a6'), undefined)
  assert.equal(supportedHost('https://privatebin.rinuploads.org/?b5f9be56b84403a6#3pmxKSpapwe8uTBjqS2zeFrDHMGkoJCDCieXB6KJMz3y'), 'privatebin')
  assert.equal(vikingfileId('https://vikingfile.com/f/AbCdEf1234#Game.zip'), 'AbCdEf1234')
  assert.equal(vikingfileId('https://vik1ngf1le.online/f/AbCdEf1234'), 'AbCdEf1234')
  assert.equal(mochaToken('https://mocha.my/share/AbCdEfGhIjKlMnOpQrStUvWxYz012345'), 'AbCdEfGhIjKlMnOpQrStUvWxYz012345')
  assert.equal(origridId('https://origrid.io/d/AbCd123'), 'AbCd123')

  assert.equal(supportedHost('https://multiup.io/project/fedcba9876543210fedcba9876543210'), 'multiup')
  assert.equal(supportedHost('https://1fichier.com/?abcdef'), undefined)
  assert.equal(supportedHost('not a url'), undefined)
})

test('supported hosts download, other file hosts stay in the browser', () => {
  assert.equal(linkAction(link('https://pixeldrain.com/u/AbCd1234')), 'download')
  assert.equal(linkAction(link('https://filecrypt.cc/Container/823A26EDE0.html')), 'download')
  assert.equal(linkAction(link('https://mocha.my/share/AbCdEfGhIjKlMnOpQrStUvWxYz012345')), 'download')
  assert.equal(linkAction(link('https://1fichier.com/?abcdef')), 'browser')
  assert.equal(linkAction(link('https://pixeldrain.com/')), 'browser')
  // Numbered host links still form a multi-part set through their notes.
  const parts = [2, 1].map((n) => link(`https://pixeldrain.com/u/Part000${n}`, { note: `Part ${n}/2` }))
  assert.deepEqual(mirrorParts(parts, 0).map((part) => part.url.slice(-1)), ['1', '2'])
})

test('mirror preference ranks supported hosts and drops the rest', () => {
  assert.ok(mirrorRank('https://pixeldrain.com/u/AbCd1234') < mirrorRank('https://gofile.io/d/AbC123'))
  assert.ok(mirrorRank('https://gofile.io/d/AbC123') < mirrorRank('https://vikingfile.com/f/AbCdEf1234'))
  assert.equal(mirrorRank('https://1fichier.com/?abc'), Number.POSITIVE_INFINITY)
  // Filecrypt and multiup are never picked as a mirror of something else.
  assert.equal(mirrorRank('https://multiup.io/0123456789abcdef0123456789abcdef'), Number.POSITIVE_INFINITY)
  assert.equal(hostIdForDomain('Pixel​drain.com'), 'pixeldrain')
  assert.equal(hostIdForDomain('www.gofile.io'), 'gofile')
  assert.equal(domainRank('rapidgator.net'), Number.POSITIVE_INFINITY)
})

test('pixeldrain info, lists and the mirror URL', () => {
  const hash = 'a'.repeat(64)
  const info = parsePixeldrainInfo({ success: true, id: 'AbCd1234', name: 'Game (Build 1).7z', size: 59172089, hash_sha256: hash.toUpperCase(), can_download: true })
  assert.deepEqual(info, { id: 'AbCd1234', name: 'Game (Build 1).7z', size: 59172089, sha256: hash })
  assert.equal(parsePixeldrainInfo({ success: true, id: 'AbCd1234', name: 'x', hash_sha256: 'short' }).sha256, undefined)
  assert.throws(() => parsePixeldrainInfo({ success: false, value: 'not_found', message: 'gone' }), /does not exist/)
  assert.throws(() => parsePixeldrainInfo({ success: true, id: 'AbCd1234', name: 'x', can_download: false, availability_message: 'Rate limited' }), /Rate limited/)
  assert.throws(() => parsePixeldrainInfo({ success: true }), /unexpected/)
  const list = parsePixeldrainList({ success: true, files: [{ id: 'File0001', name: 'a.rar', size: 1 }, { id: 'File0002', name: 'b.rar', size: 2 }] })
  assert.deepEqual(list.map((file) => file.id), ['File0001', 'File0002'])
  assert.throws(() => parsePixeldrainList({ success: true, files: [] }), /empty/)
  assert.equal(pixeldrainMirrorUrl('AbCd1234', PIXELDRAIN_MIRROR), 'https://cdn.pixeldrain.eu.cc/u/AbCd1234')
  assert.throws(() => pixeldrainMirrorUrl('../x', PIXELDRAIN_MIRROR), /Invalid/)
  const entry = pixeldrainMirrorUrl('AbCd1234', PIXELDRAIN_MIRROR)
  // The mirror's redirect to its broken filesystem path is swapped for the node's file API.
  assert.equal(pixeldrainNodeUrl('AbCd1234', entry, 'https://cdn04.pixeldrain.eu.cc/api/filesystem/u/AbCd1234?attach', isPixeldrainMirror),
    'https://cdn04.pixeldrain.eu.cc/api/file/AbCd1234?download')
  assert.equal(pixeldrainNodeUrl('AbCd1234', entry, 'https://cdn04.pixeldrain.eu.cc/files/AbCd1234.bin', isPixeldrainMirror), 'https://cdn04.pixeldrain.eu.cc/files/AbCd1234.bin')
  assert.equal(pixeldrainNodeUrl('AbCd1234', entry, undefined, isPixeldrainMirror), entry)
  assert.throws(() => pixeldrainNodeUrl('AbCd1234', entry, 'https://evil.example/x', isPixeldrainMirror), /unexpected/)
  assert.ok(isPixeldrainMirror('cdn.pixeldrain.eu.cc') && isPixeldrainMirror('cdn48.pixeldrain.eu.cc') && isPixeldrainMirror('pixeldrain.eu.cc'))
  assert.ok(!isPixeldrainMirror('pixeldrain.com') && !isPixeldrainMirror('pixeldrain.eu.cc.evil.example'))
})

test('gofile contents: folders, single files, passwords and errors', () => {
  const folder = {
    status: 'ok',
    data: {
      type: 'folder', canAccess: true, children: {
        b: { id: 'b', type: 'file', name: 'Game.part2.rar', size: 20, md5: 'B'.repeat(32), link: 'https://store3.gofile.io/download/web/b/Game.part2.rar' },
        a: { id: 'a', type: 'file', name: 'Game.part1.rar', size: 10, md5: 'a'.repeat(32), link: 'https://store3.gofile.io/download/web/a/Game.part1.rar' },
        sub: { id: 'sub', type: 'folder', name: 'Extras' },
        bad: { id: 'bad', type: 'file', name: 'x.exe', link: 'https://evil.example/x.exe' }
      }
    }
  }
  const result = parseGofileResponse(folder)
  assert.equal(result.kind, 'files')
  assert.deepEqual(result.files.map((file) => [file.name, file.size, file.md5]), [['Game.part1.rar', 10, 'a'.repeat(32)], ['Game.part2.rar', 20, 'b'.repeat(32)]])
  const single = parseGofileResponse({ status: 'ok', data: { id: 'f', type: 'file', name: 'One.zip', link: 'https://store1.gofile.io/download/web/f/One.zip' } })
  assert.equal(single.files[0].name, 'One.zip')
  assert.deepEqual(parseGofileResponse({ status: 'ok', data: { type: 'folder', password: true, passwordStatus: 'passwordRequired' } }), { kind: 'password', wrong: false })
  assert.deepEqual(parseGofileResponse({ status: 'ok', data: { type: 'folder', password: true, passwordStatus: 'passwordWrong' } }), { kind: 'password', wrong: true })
  assert.throws(() => parseGofileResponse({ status: 'error-notFound', data: {} }), /does not exist/)
  assert.throws(() => parseGofileResponse({ status: 'error-rateLimit' }), /limiting/)
  assert.throws(() => parseGofileResponse({ status: 'ok', data: { type: 'folder', children: {} } }), /no files/)
})

test('multiup: CSRF token, mirror list, order and file name', () => {
  assert.equal(parseMultiupCsrf(fixture('multiup-download.html')), 'tok.EXAMPLE.csrf')
  const html = fixture('multiup-mirrors.html')
  const mirrors = parseMultiupMirrors(html)
  assert.deepEqual(mirrors.map((mirror) => mirror.host), ['vikingfile.com', 'gofile.io', '1fichier.com', 'pixeldrain.com'])
  assert.equal(mirrors[2].url, 'https://1fichier.com/?abcdefghij&af=1')
  // Working first, then unchecked, then invalid. Unsupported hosts are dropped.
  assert.deepEqual(orderMirrors(mirrors, mirrorRank).map((mirror) => mirror.host), ['pixeldrain.com', 'gofile.io', 'vikingfile.com'])
  assert.equal(parseMultiupName(html), 'Example.Game.v1.2-Group.rar')
  assert.equal(parseMultiupName(fixture('multiup-download.html')), 'Example.Game.v1.2-Group.rar')
})

test('multiup projects: password form and file list', () => {
  const locked = parseMultiupProject(fixture('multiup-project-locked.html'))
  assert.deepEqual(locked, { needsPassword: true, csrf: 'project.EXAMPLE.csrf', files: [] })
  const open = parseMultiupProject(fixture('multiup-project.html'))
  assert.equal(open.needsPassword, false)
  assert.deepEqual(open.files.map((file) => file.name), ['Example Game Setup-2.bin', 'Example Game Setup.exe', 'Example Game Setup-1.bin'])
  assert.equal(open.files[1].url, 'https://multiup.io/download/00000000000000000000000000000000/Example%20Game%20Setup.exe')
})

test('filecrypt rows group by file and keep the best supported mirrors', () => {
  const rows = parseFilecryptRows(fixture('filecrypt-container.html'))
  assert.deepEqual(rows.map((row) => [row.host, row.fileName, row.status, row.href.split('/').pop()]), [
    ['gofile.io', 'Example.Game.part1.rar', 'online', 'aaaa1111.html'],
    ['pixeldrain.com', 'Example.Game.part1.rar', 'online', 'bbbb2222.html'],
    ['pixeldrain.com', 'Example.Game.part2.rar', 'offline', 'cccc3333.html'],
    ['rapidgator.net', 'Example.Game.part2.rar', 'online', 'dddd4444.html'],
    ['origrid.io', 'Example.Game.part2.rar', 'online', 'eeee5555.html']
  ])
  assert.equal(rows[0].size, 2 * 1024 ** 3)
  const files = chooseFilecryptLinks(rows, domainRank)
  assert.deepEqual(files.map((file) => [file.fileName, file.links.map((href) => href.slice(-13, -5))]), [
    ['Example.Game.part1.rar', ['bbbb2222', 'aaaa1111']],
    // Online origrid before offline pixeldrain. Rapidgator is not supported.
    ['Example.Game.part2.rar', ['eeee5555', 'cccc3333']]
  ])
  assert.deepEqual(parseFilecryptRows('<table><tr><td>Security Check</td></tr></table>'), [])
})

test('privatebin pastes extract supported mirrors, prefer direct hosts and pair multi-part alternatives', () => {
  const urls = extractPrivatebinUrls(
    'MultiUp: https://multiup.io/download/0123456789abcdef0123456789abcdef/Game.rar\n1Fichier: https://1fichier.com/?abc',
    ['https://pixeldrain.com/u/AbCd1234']
  )
  assert.deepEqual(choosePrivatebinLinks(urls, (link) => supportedHost(link)), [{
    url: 'https://pixeldrain.com/u/AbCd1234',
    alternatives: ['https://multiup.io/download/0123456789abcdef0123456789abcdef/Game.rar']
  }])

  const multi = choosePrivatebinLinks([
    'https://gofile.io/d/Part1aa',
    'https://gofile.io/d/Part2bb',
    'https://pixeldrain.com/u/PdPart01',
    'https://pixeldrain.com/u/PdPart02',
    'https://privatebin.rinuploads.org/?b5f9be56b84403a6#3pmxKSpapwe8uTBjqS2zeFrDHMGkoJCDCieXB6KJMz3y'
  ], (link) => supportedHost(link))
  assert.deepEqual(multi, [
    { url: 'https://pixeldrain.com/u/PdPart01', alternatives: ['https://gofile.io/d/Part1aa'] },
    { url: 'https://pixeldrain.com/u/PdPart02', alternatives: ['https://gofile.io/d/Part2bb'] }
  ])
})

test('vikingfile, mocha and origrid pages', () => {
  assert.deepEqual(parseVikingPage('<title>Game.v1.zip</title>', 200), { name: 'Game.v1.zip' })
  assert.throws(() => parseVikingPage('<title>File not found</title>', 404), /does not exist/)
  assert.equal(vikingDownloadLink('https://vikingfile.com/d/AbCd/Game.zip'), 'https://vikingfile.com/d/AbCd/Game.zip')
  assert.equal(vikingDownloadLink('https://vikingfile.com/f/AbCd#'), undefined)
  assert.equal(vikingDownloadLink('https://ads.example/d/x'), undefined)
  assert.equal(vikingDownloadLink(null), undefined)

  const share = parseMochaShare({ share: { originalName: 'Game.zip', fileSize: 62636163, isActive: true, passwordProtected: false, dmcaLocked: false, status: 'ready' } })
  assert.deepEqual(share, { name: 'Game.zip', size: 62636163, passwordProtected: false })
  assert.throws(() => parseMochaShare({ error: 'Share not found' }), /Share not found/)
  assert.throws(() => parseMochaShare({ share: { originalName: 'x', dmcaLocked: true } }), /no longer available/)
  assert.throws(() => parseMochaShare({ share: { originalName: 'x', status: 'finalizing' } }), /still processing/)
  assert.equal(mochaFileUrl('https://stor9.zeppla.online/MTK2m-8/Game.zip?token=abc&expires=1797263418', 'Game.zip'), true)
  assert.equal(mochaFileUrl('https://stor9.zeppla.online/MTK2m-8/Game%20v1.zip?token=abc', 'Game v1.zip'), true)
  assert.equal(mochaFileUrl('https://ads.example/landing?token=abc', 'Game.zip'), false)
  assert.equal(mochaFileUrl('https://stor9.zeppla.online/MTK2m-8/Game.zip', 'Game.zip'), false)
  assert.equal(mochaFileUrl('http://stor9.zeppla.online/MTK2m-8/Game.zip?token=abc', 'Game.zip'), false)

  const page = parseOrigridPage(fixture('origrid.html'), 'https://origrid.io/')
  assert.deepEqual(page, {
    url: 'https://origrid.io/dl/eyJmaWxlSWQiOiJBYkNkMTIzIn0.c2lnbmF0dXJl', name: 'Example.Game.v1.2.zip', size: 62636163, waitSeconds: 15
  })
  assert.throws(() => parseOrigridPage('<a data-origrid="download" href="https://evil.example/x">x</a>', 'https://origrid.io/'), /download button/)
  assert.equal(parseSize('1.84 MB'), Math.round(1.84 * 1024 ** 2))
  assert.equal(parseSize('2,5 GiB'), Math.round(2.5 * 1024 ** 3))
  assert.equal(parseSize('n/a'), undefined)
})

test('finished files are checked against published size and checksums', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'scout-verify-'))
  try {
    const path = join(folder, 'file.bin')
    writeFileSync(path, 'hello')
    const sha256 = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
    const md5 = '5d41402abc4b2a76b9719d911017c592'
    assert.deepEqual(await verifyFile(path, { size: 5, sha256: sha256.toUpperCase(), md5 }), { checked: ['size', 'SHA-256', 'MD5'] })
    assert.deepEqual(await verifyFile(path, {}), { checked: [] })
    assert.match((await verifyFile(path, { size: 6 })).mismatch, /size is 5 bytes, expected 6/)
    assert.equal((await verifyFile(path, { sha256: '0'.repeat(64) })).mismatch, 'SHA-256 differs')
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
