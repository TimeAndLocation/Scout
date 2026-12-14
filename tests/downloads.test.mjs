import assert from 'node:assert/strict'
import { test } from 'node:test'
import { archiveFiles, archivePassword, findPasswords, linkAction, mirrorParts, passwordsToTry, volumesToOpen } from '../src/shared/downloads.ts'
import { decidePopupAction, sanitizeBounds, shouldBlockRequest, uniqueDownloadName } from '../src/main/downloads/browserPolicy.ts'
import { fileName, htmlResponse, inside, safeName, validateListing, validateUnrarListing, webUrl } from '../src/main/downloads/safety.ts'

const link = (url, extra = {}) => ({ label: 'x', url, kind: 'other', ...extra })

test('link actions follow the link type and never trust a file host to be a file', () => {
  assert.equal(linkAction(link('magnet:?xt=urn:btih:0123456789012345678901234567890123456789', { kind: 'magnet' })), 'torrent')
  assert.equal(linkAction(link('https://example.invalid/game.torrent')), 'torrent')
  assert.equal(linkAction(link('https://cs.rin.ru/forum/download/file.php?id=42', { kind: 'torrent' })), 'torrent')
  assert.equal(linkAction(link('https://cs.rin.ru/forum/download/file.php?id=42', { kind: 'direct' })), 'download')
  assert.equal(linkAction(link('https://example.invalid/files/game.7z.001')), 'download')
  assert.equal(linkAction(link('https://1fichier.com/?abcdef', { kind: 'filehost' })), 'browser')
  assert.equal(linkAction(link('https://example.invalid/game.rar', { kind: 'filehost' })), 'browser')
  assert.equal(linkAction(link('ftp://example.invalid/game.rar', { kind: 'direct' })), 'browser')
  assert.equal(linkAction(link('not a url')), 'browser')
})

test('multi-part mirrors download every part in order and refuse gaps', () => {
  const rar = [3, 1, 2].map((n) => link(`https://example.invalid/d/Game.part${n}.rar`, { kind: 'direct' }))
  const other = link('https://example.invalid/d/Other.part1.rar', { kind: 'direct' })
  assert.deepEqual(mirrorParts([...rar, other], 0).map((item) => item.url.slice(-9)), ['part1.rar', 'part2.rar', 'part3.rar'])
  assert.deepEqual(mirrorParts([...rar, other], 3), [other])

  const split = ['002', '001'].map((n) => link(`https://example.invalid/Game.7z.${n}`))
  assert.deepEqual(mirrorParts(split, 0).map((item) => item.url.slice(-3)), ['001', '002'])

  const noted = [1, 2, 3].map((n) => link(`https://cs.rin.ru/forum/download/file.php?id=${n}`, { kind: 'direct', note: `Part ${n}/3` }))
  assert.equal(mirrorParts(noted, 1).length, 3)
  assert.throws(() => mirrorParts(noted.slice(0, 2), 0), /missing or duplicate parts/)
  assert.throws(() => mirrorParts([rar[0], rar[2]], 0), /missing or duplicate parts/)

  const warned = [link('https://example.invalid/G.part1.rar', { kind: 'direct' }), link('https://example.invalid/G.part2.rar', { kind: 'direct', hostWarning: true })]
  assert.throws(() => mirrorParts(warned, 0), /warns about/)
  assert.throws(() => mirrorParts([link('https://1fichier.com/?abcdef', { kind: 'filehost' })], 0), /direct file/)
  assert.deepEqual(mirrorParts([link('https://example.invalid/one.zip')], 0).length, 1)
})

test('archive passwords and which volumes 7-Zip opens', () => {
  assert.equal(archivePassword(undefined, 'Password: cs.rin.ru'), 'cs.rin.ru')
  assert.equal(archivePassword('pass = "s3cret!"'), 's3cret!')
  assert.equal(archivePassword('Part 1/2'), undefined)
  assert.deepEqual(findPasswords('Archive Password: GHRS'), ['GHRS'])
  assert.deepEqual(findPasswords('The password is cs.rin.ru.'), ['cs.rin.ru'])
  assert.deepEqual(findPasswords('RAR password - online-fix.me'), ['online-fix.me'])
  assert.deepEqual(findPasswords('Password for the archive: hunter2'), ['hunter2'])
  assert.deepEqual(findPasswords('Password for the .rar archive is EXAMPLEPW'), ['EXAMPLEPW'])
  assert.deepEqual(findPasswords('Password to extract is s3cret'), ['s3cret'])
  assert.deepEqual(findPasswords('Password for extraction - hunter2'), ['hunter2'])
  assert.deepEqual(findPasswords('Password (RAR): s3cret'), ['s3cret'])
  assert.deepEqual(findPasswords('Password -> s3cret'), ['s3cret'])
  assert.deepEqual(findPasswords('How would I know what password to extract the files?'), [])
  assert.deepEqual(findPasswords('Password for the .rar archive is not set'), [])
  assert.deepEqual(findPasswords('Password:\n\nGHRS'), ['GHRS'])
  assert.deepEqual(findPasswords('Password: GHRS\nMirror password: cs.rin.ru'), ['GHRS', 'cs.rin.ru'])
  assert.deepEqual(findPasswords('Archive is password protected, use the usual one'), [])
  assert.deepEqual(findPasswords('No password\nDownload: x'), [])
  assert.deepEqual(findPasswords('You need to pass the check first'), [])
  assert.deepEqual(findPasswords('passwords: none'), [])
  assert.deepEqual(passwordsToTry(['GHRS', 'other']), ['GHRS', 'other', 'cs.rin.ru', 'csrin.org'])
  assert.deepEqual(volumesToOpen(['G.part1.rar', 'G.part2.rar', 'G.part3.rar']), ['G.part1.rar'])
  assert.deepEqual(volumesToOpen(['G.7z.001', 'G.7z.002']), ['G.7z.001'])
  assert.deepEqual(volumesToOpen(['a.zip', 'b.7z', 'readme.iso']), ['a.zip', 'b.7z'])
  assert.deepEqual(volumesToOpen(['setup.exe']), [])
})

test('file names and paths stay inside the download folder', () => {
  const root = process.platform === 'win32' ? 'C:\\Downloads\\Scout' : '/downloads/scout'
  assert.equal(safeName('CON'), '_CON')
  assert.equal(safeName('com1.txt'), '_com1.txt')
  assert.equal(safeName('a<b>:c?.zip. '), 'a_b__c_.zip')
  assert.equal(safeName('\u202egnp.exe'), '_gnp.exe')
  assert.equal(fileName(new URL('https://example.invalid/x/Game%20v1.zip'), ''), 'Game v1.zip')
  assert.equal(fileName(new URL('https://example.invalid/dl'), 'attachment; filename="Game.part1.rar"'), 'Game.part1.rar')
  assert.equal(fileName(new URL('https://example.invalid/dl'), "attachment; filename*=UTF-8''Spiel%C3%9F.7z"), 'Spielß.7z')
  assert.equal(fileName(new URL('https://cs.rin.ru/forum/download/file.php?id=7'), ''), 'download-7')
  assert.throws(() => fileName(new URL('https://example.invalid/dl'), 'attachment; filename="..\\..\\evil.dll"'), /unsafe/)
  assert.throws(() => fileName(new URL('https://example.invalid/dl'), 'attachment; filename="C:evil.dll"'), /unsafe/)
  assert.throws(() => inside(root, '../evil.dll'), /Unsafe/)
  assert.throws(() => inside(root, 'a/../../evil.dll'), /Unsafe/)
  assert.throws(() => inside(root, 'a/b:stream'), /Unsafe/)
  assert.throws(() => inside('relative', 'a.zip'), /absolute/)
  assert.ok(inside(root, 'Game v1/bin/steam_api64.dll').startsWith(root))
})

test('URLs are limited to http(s) and cs.rin.ru must use https', () => {
  assert.equal(webUrl('https://example.invalid/a.zip').hostname, 'example.invalid')
  for (const bad of ['javascript:alert(1)', 'file:///C:/Windows/win.ini', 'http://cs.rin.ru/forum/download/file.php?id=1',
    'https://user:pass@example.invalid/a.zip', 'https://example.invalid/a b.zip', 42]) {
    assert.throws(() => webUrl(bad), /URL/)
  }
})

test('web pages are recognised from content type and disposition', () => {
  assert.equal(htmlResponse('text/html; charset=utf-8', ''), true)
  assert.equal(htmlResponse('application/xhtml+xml', undefined), true)
  assert.equal(htmlResponse('text/html', 'attachment; filename="Game.zip"'), false)
  assert.equal(htmlResponse('application/octet-stream', 'attachment; filename="index.html"'), true)
  assert.equal(htmlResponse('application/x-7z-compressed', ''), false)
  assert.equal(htmlResponse(undefined, undefined), false)
})

test('archive listings with traversal, links or streams are refused', () => {
  const ok = 'Path = Game\\bin\\steam_api64.dll\nSize = 3\nAttributes = A\n\nPath = Game\nAttributes = D\n'
  assert.deepEqual(validateListing(ok), ['Game\\bin\\steam_api64.dll', 'Game'])
  assert.throws(() => validateListing('Path = ..\\..\\Windows\\evil.dll\nAttributes = A\n'), /Unsafe/)
  assert.throws(() => validateListing('Path = C:\\evil.dll\n'), /Unsafe/)
  assert.throws(() => validateListing('Path = link\nAttributes = A_ lrwxrwxrwx\n'), /links/)
  assert.throws(() => validateListing('Path = a.txt\nSymbolic Link = /etc/passwd\n'), /links/)
  assert.throws(() => validateListing('Path = a.txt:hidden\n'), /Unsafe/)
  assert.throws(() => validateListing(''), /empty/)

  const unrarOk = [
    'Archive: C:\\Downloads\\Game.rar\nDetails: RAR 5',
    '        Name: Game\\bin\\steam_api64.dll\n        Type: File\n  Attributes: ..A....',
    '        Name: Game\n        Type: Directory\n  Attributes: ...D...',
    '        Name: QO\n        Type: Service\n  Attributes: .B',
    '     Service: EOF'
  ].join('\n\n')
  assert.deepEqual(validateUnrarListing(unrarOk), ['Game\\bin\\steam_api64.dll', 'Game'])
  assert.throws(() => validateUnrarListing('        Name: ..\\..\\evil.dll\n        Type: File\n'), /Unsafe/)
  assert.throws(() => validateUnrarListing('        Name: C:\\evil.dll\n        Type: File\n'), /Unsafe/)
  assert.throws(() => validateUnrarListing('        Name: link\n        Type: Hard link\n      Target: a.txt\n'), /links/)
  assert.throws(() => validateUnrarListing('        Name: link\n        Type: Symbolic link\n      Target: a.txt\n'), /links/)
  assert.throws(() => validateUnrarListing('        Name: STM\n        Type: NTFS alternate data stream\n      Target: :secret\n'), /links/)
  assert.throws(() => validateUnrarListing('        Name: Game\\reparse\n        Type: File\n  Attributes: ..A..L.\n'), /links/)
  assert.throws(() => validateUnrarListing('Archive: x.rar\n\n     Service: EOF\n'), /empty/)
})

test('archive clean-up covers every part, and passwords keep cs.rin.ru as the fallback', () => {
  assert.deepEqual(archiveFiles(['G.part1.rar', 'G.part2.rar', 'G.7z.001', 'G.7z.002', 'a.zip', 'setup.exe', 'game.iso']),
    ['G.part1.rar', 'G.part2.rar', 'G.7z.001', 'G.7z.002', 'a.zip'])
  assert.deepEqual(passwordsToTry('s3cret'), ['s3cret', 'cs.rin.ru', 'csrin.org'])
  assert.deepEqual(passwordsToTry('cs.rin.ru'), ['cs.rin.ru', 'csrin.org'])
  assert.deepEqual(passwordsToTry('csrin.org'), ['csrin.org', 'cs.rin.ru'])
  assert.deepEqual(passwordsToTry(undefined), ['cs.rin.ru', 'csrin.org'])
})

test('in-app browser popup policy keeps file hosts and same-site links while blocking ad popups', () => {
  assert.equal(decidePopupAction('https://1fichier.com/dl/abc', 'https://1fichier.com/?xyz', 'foreground-tab'), 'navigate')
  assert.equal(decidePopupAction('https://dl.example.co.uk/file', 'https://www.example.co.uk/page', 'new-window'), 'navigate')
  assert.equal(decidePopupAction('https://pixeldrain.com/u/abcd1234', 'https://filecrypt.cc/Container/ABCDEF1234.html', 'foreground-tab'), 'navigate')
  // Banned sites are never treated as known file hosts, so their popups are blocked.
  assert.equal(decidePopupAction('https://buzzheavier.com/abc123', 'https://filecrypt.cc/Container/ABCDEF1234.html', 'foreground-tab'), 'block')
  assert.equal(decidePopupAction('https://mega.nz/file/xyz#key', 'https://example.invalid/post', 'foreground-tab'), 'navigate')
  assert.equal(decidePopupAction('https://pop.evilads.invalid/offer', 'https://1fichier.com/?xyz', 'background-tab'), 'ignore')
  assert.equal(decidePopupAction('javascript:alert(1)', 'https://1fichier.com/?xyz', 'foreground-tab'), 'ignore')
  assert.equal(decidePopupAction('https://user:pass@1fichier.com/dl', 'https://1fichier.com/?xyz', 'foreground-tab'), 'ignore')
  assert.equal(decidePopupAction('https://ad-network.invalid/click?id=1', 'https://1fichier.com/?xyz', 'foreground-tab'), 'block')
})

test('in-app browser ad blocker blocks third-party ads while sparing main frames, same-site, and captchas', () => {
  const page = 'https://datanodes.to/abc123/game.rar'
  // Ad, popunder and tracker networks are blocked
  assert.equal(shouldBlockRequest('https://cdn.popads.net/pop.js', page, 'script'), true)
  assert.equal(shouldBlockRequest('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', page, 'script'), true)
  assert.equal(shouldBlockRequest('https://www.highperformanceformat.com/1234/invoke.js', page, 'script'), true)
  assert.equal(shouldBlockRequest('https://www.google-analytics.com/g/collect', page, 'xhr'), true)
  assert.equal(shouldBlockRequest('https://unknown-third-party.invalid/assets/popunder.js?v=2', page, 'script'), true)
  assert.equal(shouldBlockRequest('https://unknown-third-party.invalid/pagead/banner.png', page, 'image'), true)

  // Main-frame navigations, same-site assets, normal CDNs and captchas are never blocked
  assert.equal(shouldBlockRequest('https://popads.net/landing', page, 'mainFrame'), false)
  assert.equal(shouldBlockRequest('https://cdn.datanodes.to/pagead/app.js', page, 'script'), false)
  assert.equal(shouldBlockRequest('https://cdn.jsdelivr.net/npm/bootstrap@5/dist/js/bootstrap.min.js', page, 'script'), false)
  assert.equal(shouldBlockRequest('https://challenges.cloudflare.com/turnstile/v0/api.js', page, 'script'), false)
  assert.equal(shouldBlockRequest('https://newassets.hcaptcha.com/captcha/v1/api.js', page, 'script'), false)
  assert.equal(shouldBlockRequest('https://www.google.com/recaptcha/api.js', page, 'script'), false)
  assert.equal(shouldBlockRequest('https://www.gstatic.com/recaptcha/releases/abc/recaptcha.js', page, 'script'), false)
  assert.equal(shouldBlockRequest('https://cdn.cutcaptcha.net/cutcaptcha.js', page, 'script'), false)
})

test('in-app browser download names stay unique and bounds are sanitized', () => {
  const taken = new Set(['Game.rar', 'Game (2).rar.download', 'Set.part1.rar', 'Pack.tar.gz'])
  const exists = (name) => taken.has(name)
  assert.equal(uniqueDownloadName(exists, 'Fresh.zip'), 'Fresh.zip')
  assert.equal(uniqueDownloadName(exists, 'Game.rar'), 'Game (3).rar')
  assert.equal(uniqueDownloadName(exists, 'Set.part1.rar'), 'Set (2).part1.rar')
  assert.equal(uniqueDownloadName(exists, 'Pack.tar.gz'), 'Pack (2).tar.gz')

  assert.deepEqual(sanitizeBounds({ x: 224.4, y: 120.6, width: 900.2, height: 600.8 }), { x: 224, y: 121, width: 900, height: 601 })
  assert.deepEqual(sanitizeBounds({ x: -10, y: -5, width: 0, height: 400 }), { x: 0, y: 0, width: 0, height: 400 })
  assert.equal(sanitizeBounds({ x: NaN, y: 0, width: 100, height: 100 }), undefined)
  assert.equal(sanitizeBounds(null), undefined)
})
