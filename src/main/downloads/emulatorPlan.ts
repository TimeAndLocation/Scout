import type { PatchedDll } from '@shared/types'

// Pure planning for applying and removing gbe_fork. Everything here works on
// lists of relative paths with forward slashes, so it can be unit tested
// without touching the disk. emulator.ts carries the plans out.

export type Arch = 'x64' | 'x86'

/** Suffix for the original DLL. Scout never overwrites a file with this name. */
export const BACKUP_SUFFIX = '.scout-original'

/** gbe_fork's "regular" build inside the release archive (verified on release-2026_09_27). */
export const GBE_DLLS: Record<Arch, { member: string; name: string }> = {
  x64: { member: 'release/regular/x64/steam_api64.dll', name: 'steam_api64.dll' },
  x86: { member: 'release/regular/x86/steam_api.dll', name: 'steam_api.dll' }
}

export interface PatchTarget {
  dll: string
  arch: Arch
  /** A free name for the backup. Never an existing file. */
  backup: string
  /** The usual backup name when that file already exists, e.g. from an earlier apply. */
  existingBackup?: string
  settingsDir: string
  appIdFile: string
  appIdExists: boolean
  interfacesFile: string
  interfacesExists: boolean
  settingsExists: boolean
}

export interface RestorePlan {
  restore: Array<{ from: string; to: string }>
  remove: string[]
  /** Folders Scout created. Remove them only when empty. */
  removeDirs: string[]
  /** Backups that are no longer on disk. Their DLLs stay as they are. */
  missing: string[]
}

const normalize = (path: string): string => path.replace(/\\/g, '/').replace(/^\.\/+/, '')
const dirOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const joinRel = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name)

/** Architecture from the Steam API file name: steam_api64.dll is 64-bit, steam_api.dll is 32-bit. */
export function steamApiArch(path: string): Arch | undefined {
  const name = baseOf(normalize(path)).toLowerCase()
  if (name === 'steam_api64.dll') return 'x64'
  if (name === 'steam_api.dll') return 'x86'
  return
}

/** Machine field of a PE file's COFF header, or undefined when the bytes are not a PE image. */
export function peMachine(bytes: Uint8Array): number | undefined {
  if (bytes.length < 64 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const offset = view.getUint32(0x3c, true)
  if (offset + 6 > bytes.length) return
  if (view.getUint32(offset, true) !== 0x00004550) return
  return view.getUint16(offset + 4, true)
}

export function machineArch(machine: number | undefined): Arch | undefined {
  if (machine === 0x8664) return 'x64'
  if (machine === 0x014c) return 'x86'
  return
}

/** Every steam_api(64).dll in the extracted files, with where its backup and settings go. */
export function planPatch(files: string[]): PatchTarget[] {
  const paths = files.map(normalize)
  const lower = new Set(paths.map((path) => path.toLowerCase()))
  const targets: PatchTarget[] = []
  for (const dll of paths) {
    const arch = steamApiArch(dll)
    if (!arch) continue
    const dir = dirOf(dll)
    const settingsDir = joinRel(dir, 'steam_settings')
    const appIdFile = `${settingsDir}/steam_appid.txt`
    const interfacesFile = `${settingsDir}/steam_interfaces.txt`
    const usual = `${dll}${BACKUP_SUFFIX}`
    let backup = usual
    for (let index = 2; lower.has(backup.toLowerCase()); index++) backup = `${usual}-${index}`
    targets.push({
      dll,
      arch,
      backup,
      existingBackup: backup === usual ? undefined : usual,
      settingsDir,
      appIdFile,
      appIdExists: lower.has(appIdFile.toLowerCase()),
      interfacesFile,
      interfacesExists: lower.has(interfacesFile.toLowerCase()),
      settingsExists: paths.some((path) => path.toLowerCase().startsWith(`${settingsDir.toLowerCase()}/`))
    })
  }
  return targets.sort((left, right) => left.dll.localeCompare(right.dll))
}

/** Puts back every original DLL that still has a backup and removes what Scout added. */
export function planRestore(patched: PatchedDll[], files: string[]): RestorePlan {
  const lower = new Set(files.map((path) => normalize(path).toLowerCase()))
  const plan: RestorePlan = { restore: [], remove: [], removeDirs: [], missing: [] }
  for (const file of patched) {
    if (lower.has(file.backup.toLowerCase())) plan.restore.push({ from: file.backup, to: file.dll })
    else plan.missing.push(file.dll)
    if (file.wroteAppId && lower.has(file.appIdFile.toLowerCase())) plan.remove.push(file.appIdFile)
    if (file.wroteInterfaces && file.interfacesFile && lower.has(file.interfacesFile.toLowerCase())) plan.remove.push(file.interfacesFile)
    if (file.createdSettings) plan.removeDirs.push(dirOf(file.appIdFile))
  }
  plan.removeDirs = [...new Set(plan.removeDirs)]
  return plan
}

/**
 * Interface version patterns from gbe_fork's tools/generate_interfaces/generate_interfaces.cpp
 * (release-2026_09_27), in the same order. Note STEAMCONTROLLER_INTERFACE_VERSION has no number there.
 */
export const INTERFACE_PATTERNS: readonly string[] = [
  'STEAMAPPS_INTERFACE_VERSION\\d+',
  'SteamApps\\d+',
  'STEAMAPPLIST_INTERFACE_VERSION\\d+',
  'STEAMAPPTICKET_INTERFACE_VERSION\\d+',
  'SteamClient\\d+',
  'STEAMCONTROLLER_INTERFACE_VERSION',
  'SteamController\\d+',
  'SteamFriends\\d+',
  'SteamGameServerStats\\d+',
  'SteamGameCoordinator\\d+',
  'SteamGameServer\\d+',
  'STEAMHTMLSURFACE_INTERFACE_VERSION_\\d+',
  'STEAMHTTP_INTERFACE_VERSION\\d+',
  'SteamInput\\d+',
  'STEAMINVENTORY_INTERFACE_V\\d+',
  'SteamMatchMakingServers\\d+',
  'SteamMatchMaking\\d+',
  'SteamMatchGameSearch\\d+',
  'SteamParties\\d+',
  'STEAMMUSIC_INTERFACE_VERSION\\d+',
  'STEAMMUSICREMOTE_INTERFACE_VERSION\\d+',
  'SteamNetworkingMessages\\d+',
  'SteamNetworkingSockets\\d+',
  'SteamNetworkingUtils\\d+',
  'SteamNetworking\\d+',
  'STEAMPARENTALSETTINGS_INTERFACE_VERSION\\d+',
  'STEAMREMOTEPLAY_INTERFACE_VERSION\\d+',
  'STEAMREMOTESTORAGE_INTERFACE_VERSION\\d+',
  'STEAMSCREENSHOTS_INTERFACE_VERSION\\d+',
  'STEAMTIMELINE_INTERFACE_V\\d+',
  'STEAMUGC_INTERFACE_VERSION\\d+',
  'SteamUser\\d+',
  'STEAMUSERSTATS_INTERFACE_VERSION\\d+',
  'SteamUtils\\d+',
  'STEAMVIDEO_INTERFACE_V\\d+',
  'STEAMUNIFIEDMESSAGES_INTERFACE_VERSION\\d+',
  'SteamMasterServerUpdater\\d+'
]

/**
 * The interface versions an original steam_api DLL asks for, as gbe_fork's
 * generate_interfaces finds them: every match of each pattern, pattern by
 * pattern. Like the original, newer SDKs that still name SteamClient017 keep
 * only that SteamClient entry. Repeats of the same string are listed once.
 */
export function steamInterfaces(bytes: Uint8Array): string[] {
  const text = new TextDecoder('latin1').decode(bytes)
  const found: string[] = []
  for (const pattern of INTERFACE_PATTERNS) {
    let matches = [...new Set(text.match(new RegExp(pattern, 'g')) ?? [])]
    if (pattern === 'SteamClient\\d+' && matches.length > 1 && matches.includes('SteamClient017')) matches = ['SteamClient017']
    found.push(...matches)
  }
  return found
}

export function interfacesFileContent(interfaces: string[]): string {
  return interfaces.map((name) => `${name}\n`).join('')
}

/** steam_appid.txt holds just the number, as in gbe_fork's steam_settings.EXAMPLE. */
export function appIdFileContent(appId: number): string {
  if (!Number.isSafeInteger(appId) || appId <= 0) throw new Error('Scout does not know this game\'s Steam app ID.')
  return String(appId)
}

/** Picks the Windows release archive from a GitHub release's assets. */
export function pickReleaseAsset<T extends { name: string }>(assets: T[]): T | undefined {
  const rank = (name: string): number => {
    const match = name.match(/^emu-win-release(?:-vs(\d+))?\.7z$/i)
    if (!match) return -1
    return match[1] ? Number(match[1]) : 1000
  }
  return assets.filter((asset) => rank(asset.name) >= 0).sort((left, right) => rank(right.name) - rank(left.name))[0]
}
