import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  appIdFileContent,
  BACKUP_SUFFIX,
  GBE_DLLS,
  machineArch,
  peMachine,
  pickReleaseAsset,
  planPatch,
  planRestore,
  steamApiArch,
  steamInterfaces,
  interfacesFileContent
} from '../src/main/downloads/emulatorPlan.ts'

function pe(machine) {
  const bytes = new Uint8Array(0x100)
  bytes[0] = 0x4d
  bytes[1] = 0x5a
  const view = new DataView(bytes.buffer)
  view.setUint32(0x3c, 0x80, true)
  view.setUint32(0x80, 0x00004550, true)
  view.setUint16(0x84, machine, true)
  return bytes
}

test('the planner finds every Steam API DLL and picks the architecture', () => {
  const files = [
    'Game.exe',
    'Game_Data/Plugins/x86_64/steam_api64.dll',
    'Game_Data/Plugins/x86/STEAM_API.DLL',
    'bin\\win64\\steam_api64.dll',
    'bin/win64/steam_api64.dll.txt',
    'tools/steam_apix.dll'
  ]
  const plan = planPatch(files)
  assert.deepEqual(plan.map((target) => [target.dll, target.arch]), [
    ['bin/win64/steam_api64.dll', 'x64'],
    ['Game_Data/Plugins/x86_64/steam_api64.dll', 'x64'],
    ['Game_Data/Plugins/x86/STEAM_API.DLL', 'x86']
  ])
  assert.equal(plan[0].backup, `bin/win64/steam_api64.dll${BACKUP_SUFFIX}`)
  assert.equal(plan[0].appIdFile, 'bin/win64/steam_settings/steam_appid.txt')
  assert.equal(plan[0].existingBackup, undefined)
  assert.equal(plan[0].settingsExists, false)
  assert.equal(planPatch(['steam_api.dll'])[0].appIdFile, 'steam_settings/steam_appid.txt')
  assert.deepEqual(planPatch(['readme.txt', 'Game.exe']), [])
})

test('existing backups and settings are kept, never overwritten', () => {
  const [target] = planPatch([
    'steam_api64.dll',
    `steam_api64.dll${BACKUP_SUFFIX}`,
    `STEAM_API64.DLL${BACKUP_SUFFIX}-2`,
    'steam_settings/steam_appid.txt',
    'steam_settings/configs.user.ini'
  ])
  assert.equal(target.existingBackup, `steam_api64.dll${BACKUP_SUFFIX}`)
  assert.equal(target.backup, `steam_api64.dll${BACKUP_SUFFIX}-3`)
  assert.equal(target.appIdExists, true)
  assert.equal(target.settingsExists, true)
  const [other] = planPatch(['steam_api64.dll', 'Steam_Settings/configs.main.ini'])
  assert.equal(other.settingsExists, true)
  assert.equal(other.appIdExists, false)
})

test('restore puts back originals, removes only what Scout added, and reports missing backups', () => {
  const patched = [
    { dll: 'a/steam_api64.dll', backup: `a/steam_api64.dll${BACKUP_SUFFIX}`, arch: 'x64', appIdFile: 'a/steam_settings/steam_appid.txt', wroteAppId: true, createdSettings: true },
    { dll: 'b/steam_api.dll', backup: `b/steam_api.dll${BACKUP_SUFFIX}`, arch: 'x86', appIdFile: 'b/steam_settings/steam_appid.txt', wroteAppId: false, createdSettings: false },
    { dll: 'c/steam_api64.dll', backup: `c/steam_api64.dll${BACKUP_SUFFIX}`, arch: 'x64', appIdFile: 'c/steam_settings/steam_appid.txt', wroteAppId: true, createdSettings: false }
  ]
  const files = [
    'a/steam_api64.dll', `a/steam_api64.dll${BACKUP_SUFFIX}`, 'a/steam_settings/steam_appid.txt',
    'b/steam_api.dll', `b/steam_api.dll${BACKUP_SUFFIX}`, 'b/steam_settings/steam_appid.txt',
    'c/steam_api64.dll', 'c/steam_settings/steam_appid.txt'
  ]
  assert.deepEqual(planRestore(patched, files), {
    restore: [
      { from: `a/steam_api64.dll${BACKUP_SUFFIX}`, to: 'a/steam_api64.dll' },
      { from: `b/steam_api.dll${BACKUP_SUFFIX}`, to: 'b/steam_api.dll' }
    ],
    remove: ['a/steam_settings/steam_appid.txt', 'c/steam_settings/steam_appid.txt'],
    removeDirs: ['a/steam_settings'],
    missing: ['c/steam_api64.dll']
  })
})

test('PE headers decide the architecture when they are readable', () => {
  assert.equal(machineArch(peMachine(pe(0x8664))), 'x64')
  assert.equal(machineArch(peMachine(pe(0x014c))), 'x86')
  assert.equal(machineArch(peMachine(pe(0xaa64))), undefined)
  assert.equal(peMachine(new Uint8Array(10)), undefined)
  assert.equal(peMachine(new TextEncoder().encode('MZ'.padEnd(200, 'x'))), undefined)
  assert.equal(steamApiArch('X/STEAM_API64.DLL'), 'x64')
  assert.equal(steamApiArch('steam_api.dll'), 'x86')
})

test('steam_appid.txt holds just the app ID', () => {
  assert.equal(appIdFileContent(1055540), '1055540')
  assert.throws(() => appIdFileContent(0), /app ID/)
  assert.throws(() => appIdFileContent(Number.NaN), /app ID/)
})

test('release asset choice matches gbe_fork naming across releases', () => {
  // Names as published on release-2026_09_27 and release-2026_08_23.
  const current = ['emu-linux-release.tar.bz2', 'emu-win-debug-vs26.7z', 'emu-win-release-vs22.7z', 'emu-win-release-vs26.7z', 'migrate_gse-win.7z']
  assert.equal(pickReleaseAsset(current.map((name) => ({ name }))).name, 'emu-win-release-vs26.7z')
  assert.equal(pickReleaseAsset([{ name: 'emu-win-release-vs22.7z' }, { name: 'emu-win-release.7z' }]).name, 'emu-win-release.7z')
  assert.equal(pickReleaseAsset([{ name: 'emu-win-debug.7z' }]), undefined)
  assert.equal(GBE_DLLS.x64.member, 'release/regular/x64/steam_api64.dll')
  assert.equal(GBE_DLLS.x86.member, 'release/regular/x86/steam_api.dll')
})

function dllWith(...strings) {
  // Strings as they sit in a DLL: null-terminated, between unrelated bytes.
  const parts = [new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0xff, 0x80])]
  for (const value of strings) parts.push(new TextEncoder().encode(value), new Uint8Array([0, 0xfe, 0x12, 0]))
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}

test('interface versions are read from the original DLL like gbe_fork generate_interfaces', () => {
  const bytes = dllWith('SteamUser021', 'SteamFriends017', 'SteamUtils010', 'STEAMAPPS_INTERFACE_VERSION008',
    'SteamNetworkingSockets012', 'SteamNetworking006', 'SteamGameServerStats001', 'SteamGameServer015',
    'STEAMUSERSTATS_INTERFACE_VERSION012', 'SteamMatchMakingServers002', 'SteamMatchMaking009',
    'STEAMHTMLSURFACE_INTERFACE_VERSION_005', 'STEAMCONTROLLER_INTERFACE_VERSION', 'SteamUser021', 'NotSteamThing123', 'SteamClient')
  assert.deepEqual(steamInterfaces(bytes), [
    'STEAMAPPS_INTERFACE_VERSION008', 'STEAMCONTROLLER_INTERFACE_VERSION', 'SteamFriends017', 'SteamGameServerStats001',
    'SteamGameServer015', 'STEAMHTMLSURFACE_INTERFACE_VERSION_005', 'SteamMatchMakingServers002', 'SteamMatchMaking009',
    'SteamNetworkingSockets012', 'SteamNetworking006', 'SteamUser021', 'STEAMUSERSTATS_INTERFACE_VERSION012', 'SteamUtils010'
  ])
  assert.equal(interfacesFileContent(['SteamUser021', 'SteamUtils010']), 'SteamUser021\nSteamUtils010\n')
})

test('newer SDKs keep only SteamClient017, older ones keep every SteamClient', () => {
  assert.deepEqual(steamInterfaces(dllWith('SteamClient021', 'SteamClient017', 'SteamClient020')), ['SteamClient017'])
  assert.deepEqual(steamInterfaces(dllWith('SteamClient012', 'SteamClient016')), ['SteamClient012', 'SteamClient016'])
  assert.deepEqual(steamInterfaces(dllWith('nothing here')), [])
})

test('restore removes a steam_interfaces.txt only when Scout wrote it', () => {
  const patched = [{ dll: 'steam_api64.dll', backup: `steam_api64.dll${BACKUP_SUFFIX}`, arch: 'x64', appIdFile: 'steam_settings/steam_appid.txt',
    wroteAppId: false, createdSettings: false, interfacesFile: 'steam_settings/steam_interfaces.txt', wroteInterfaces: true }]
  const files = ['steam_api64.dll', `steam_api64.dll${BACKUP_SUFFIX}`, 'steam_settings/steam_appid.txt', 'steam_settings/steam_interfaces.txt']
  assert.deepEqual(planRestore(patched, files).remove, ['steam_settings/steam_interfaces.txt'])
  assert.deepEqual(planRestore([{ ...patched[0], wroteInterfaces: false }], files).remove, [])
  const [target] = planPatch(files)
  assert.equal(target.interfacesExists, true)
  assert.equal(target.interfacesFile, 'steam_settings/steam_interfaces.txt')
})
