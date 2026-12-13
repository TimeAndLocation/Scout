import assert from 'node:assert/strict'
import { test } from 'node:test'
import { candidatePaths, commandExe, expandEnv, identifyClient, isMagnet, parseRegQuery } from '../src/main/downloads/torrentDetect.ts'

const REG = `
HKEY_CLASSES_ROOT\\qBittorrent.File.Torrent\\shell\\open\\command
    (Default)    REG_SZ    "C:\\Program Files\\qBittorrent\\qbittorrent.exe" "%1"

HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Example
    DisplayIcon    REG_EXPAND_SZ    %LOCALAPPDATA%\\Programs\\Example App\\deluge.exe,0
    EmptyValue    REG_SZ
`

test('registry output parses into key and value rows', () => {
  const values = parseRegQuery(REG)
  assert.equal(values.length, 3)
  assert.deepEqual(values[0], {
    key: 'HKEY_CLASSES_ROOT\\qBittorrent.File.Torrent\\shell\\open\\command',
    name: '(Default)', type: 'REG_SZ', data: '"C:\\Program Files\\qBittorrent\\qbittorrent.exe" "%1"'
  })
  assert.equal(values[1].type, 'REG_EXPAND_SZ')
  assert.equal(values[2].data, '')
})

test('the executable is taken from open commands and icons, never the arguments', () => {
  const env = { LOCALAPPDATA: 'C:\\Users\\Example\\AppData\\Local' }
  assert.equal(commandExe('"C:\\Program Files\\qBittorrent\\qbittorrent.exe" "%1"'), 'C:\\Program Files\\qBittorrent\\qbittorrent.exe')
  assert.equal(commandExe('C:\\Apps\\uTorrent\\uTorrent.exe /SHELLASSOC "%1"'), 'C:\\Apps\\uTorrent\\uTorrent.exe')
  assert.equal(commandExe('%LOCALAPPDATA%\\Programs\\Example App\\deluge.exe,0', env), 'C:\\Users\\Example\\AppData\\Local\\Programs\\Example App\\deluge.exe')
  assert.equal(commandExe('rundll32.exe url.dll,FileProtocolHandler %1'), undefined)
  assert.equal(commandExe('"\\\\server\\share\\x.exe"'), undefined)
  assert.equal(expandEnv('%Missing%\\a', {}), '%Missing%\\a')
})

test('known clients are recognised by executable name', () => {
  assert.equal(identifyClient('C:\\x\\QBITTORRENT.EXE').id, 'qbittorrent')
  assert.equal(identifyClient('C:\\x\\transmission-qt.exe').name, 'Transmission')
  assert.equal(identifyClient('C:\\x\\uTorrent.exe').name, 'µTorrent')
  assert.equal(identifyClient('C:\\x\\BitTorrent.exe').id, 'bittorrent')
  assert.equal(identifyClient('C:\\x\\chrome.exe'), undefined)
  const paths = candidatePaths({ ProgramFiles: 'C:\\Program Files', APPDATA: 'C:\\Users\\Example\\AppData\\Roaming' })
  assert.ok(paths.some(({ exe }) => exe === 'C:\\Program Files\\qBittorrent\\qbittorrent.exe'))
  assert.ok(paths.some(({ exe }) => exe === 'C:\\Users\\Example\\AppData\\Roaming\\uTorrent\\utorrent.exe'))
  assert.ok(!paths.some(({ exe }) => exe.includes('undefined')))
})

test('only well-formed magnets are passed on', () => {
  assert.equal(isMagnet('magnet:?xt=urn:btih:0123456789012345678901234567890123456789&dn=Example'), true)
  assert.equal(isMagnet('magnet:?dn=no-hash'), false)
  assert.equal(isMagnet('magnet:?xt=urn:btih:abc" --evil'), false)
  assert.equal(isMagnet('https://example.invalid/?xt=urn:btih:abc'), false)
})
