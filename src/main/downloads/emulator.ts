import { app, net } from 'electron'
import { createHash } from 'node:crypto'
import { constants, createReadStream, existsSync } from 'node:fs'
import { copyFile, mkdir, open, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { EmulatorRecord, EmulatorRelease, EmulatorStatus, PatchedDll } from '@shared/types'
import { AppError } from '@shared/ipc'
import { updateSettings } from '../services/settings'
import { emulatorBlockedMessage, looksBlocked } from './antivirus'
import { extractMember, filesUnder } from './archive'
import {
  appIdFileContent,
  GBE_DLLS,
  interfacesFileContent,
  machineArch,
  peMachine,
  pickReleaseAsset,
  planPatch,
  planRestore,
  steamInterfaces,
  type Arch
} from './emulatorPlan'
import { inside, safeName } from './safety'
import { transfer } from './transfer'

// gbe_fork (https://github.com/Detanup01/gbe_fork), installed only after the
// user agrees in Settings. Scout copies its "regular" steam_api DLLs into
// downloaded games and never runs anything from the release.

const REPO = 'Detanup01/gbe_fork'
const API_LATEST = `https://api.github.com/repos/${REPO}/releases/latest`
const MAX_ARCHIVE = 200 * 1024 * 1024

interface Manifest {
  version: string
  asset: string
  sha256: string
  source: string
  installedAt: number
  dlls: Record<Arch, string>
}

let busy = false
let cachedRelease: { at: number; release: EmulatorRelease } | undefined

export function toolsRoot(): string {
  return join(app.getPath('userData'), 'tools', 'gbe_fork')
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

interface GithubAsset {
  name: string
  size: number
  browser_download_url: string
  digest?: string | null
  state?: string
  uploader?: { login?: string }
}

/** The latest release, checked to come from the official repository and its release workflow. */
export async function latestRelease(refresh = false): Promise<EmulatorRelease> {
  if (!refresh && cachedRelease && Date.now() - cachedRelease.at < 10 * 60_000) return cachedRelease.release
  let response: Response
  try {
    response = await net.fetch(API_LATEST, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      credentials: 'omit',
      signal: AbortSignal.timeout(20_000)
    })
  } catch (error) {
    throw new Error(`Could not reach GitHub: ${(error as Error).message}`)
  }
  if (response.status === 403 || response.status === 429) throw new Error('GitHub is rate limiting requests. Try again in a few minutes.')
  if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status}.`)
  const data = (await response.json()) as { tag_name?: string; html_url?: string; published_at?: string; draft?: boolean; assets?: GithubAsset[] }
  const version = data.tag_name ?? ''
  if (!/^[\w.-]{1,64}$/.test(version) || data.draft) throw new Error('GitHub returned an unexpected release.')
  const asset = pickReleaseAsset(data.assets ?? [])
  if (!asset) throw new Error(`The ${version} release has no Windows build.`)
  const prefix = `https://github.com/${REPO}/releases/download/${encodeURIComponent(version)}/`
  const digest = asset.digest?.match(/^sha256:([0-9a-f]{64})$/i)?.[1]
  if (!asset.browser_download_url.startsWith(prefix)) throw new Error('The release file is not hosted by the official repository.')
  if (asset.uploader?.login !== 'github-actions[bot]') throw new Error('The release file was not uploaded by the repository\'s build workflow.')
  if (!digest) throw new Error('GitHub did not publish a checksum for the release file.')
  if (!(asset.size > 0 && asset.size < MAX_ARCHIVE) || (asset.state && asset.state !== 'uploaded')) throw new Error('The release file looks incomplete.')
  const release: EmulatorRelease = {
    version,
    publishedAt: data.published_at,
    assetName: asset.name,
    size: asset.size,
    url: asset.browser_download_url,
    sha256: digest.toLowerCase(),
    pageUrl: `https://github.com/${REPO}/releases/tag/${encodeURIComponent(version)}`,
    folder: join(toolsRoot(), safeName(version))
  }
  cachedRelease = { at: Date.now(), release }
  return release
}

async function readManifest(folder: string): Promise<Manifest | undefined> {
  try {
    const manifest = JSON.parse(await readFile(join(folder, 'scout.json'), 'utf8')) as Manifest
    if (!manifest.version || !manifest.dlls?.x64 || !manifest.dlls?.x86) return
    for (const arch of ['x64', 'x86'] as Arch[]) {
      if (!existsSync(join(folder, arch, GBE_DLLS[arch].name))) return
    }
    return manifest
  } catch {
    return
  }
}

async function installed(): Promise<{ manifest: Manifest; folder: string } | undefined> {
  let names: string[] = []
  try {
    names = (await readdir(toolsRoot(), { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch {
    return
  }
  const found: Array<{ manifest: Manifest; folder: string }> = []
  for (const name of names) {
    if (name.endsWith('.installing')) continue
    const folder = join(toolsRoot(), name)
    const manifest = await readManifest(folder)
    if (manifest) found.push({ manifest, folder })
  }
  return found.sort((left, right) => right.manifest.installedAt - left.manifest.installedAt)[0]
}

/** A version folder with Scout's manifest but missing DLLs, usually because antivirus removed them. */
async function damaged(): Promise<boolean> {
  try {
    for (const entry of await readdir(toolsRoot(), { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(toolsRoot(), entry.name, 'scout.json'))) return true
    }
  } catch {
    /* nothing installed */
  }
  return false
}

export async function emulatorStatus(): Promise<EmulatorStatus> {
  const current = await installed()
  return {
    busy,
    installed: current && { version: current.manifest.version, folder: current.folder, installedAt: current.manifest.installedAt },
    damaged: !current && (await damaged()) ? emulatorBlockedMessage(toolsRoot()) : undefined
  }
}

/** Thrown when an antivirus got in the way. The renderer shows a link to the gbe_fork repository. */
function blockedError(folder = toolsRoot()): AppError {
  return new AppError('BLOCKED', emulatorBlockedMessage(folder))
}

/** Downloads, verifies and unpacks a release. Turns the setting on only when everything succeeded. */
export async function installEmulator(version: string): Promise<EmulatorStatus> {
  if (busy) throw new Error('gbe_fork is already being installed.')
  busy = true
  const release = await latestRelease(true).catch((error) => {
    busy = false
    throw error
  })
  const folder = join(toolsRoot(), safeName(release.version))
  const staging = `${folder}.installing`
  // Until the file is on disk, failures are network problems. After that, a
  // missing, locked or unreadable file almost always means antivirus.
  let onDisk = false
  try {
    if (release.version !== version) throw new Error(`A newer release (${release.version}) appeared. Review it and try again.`)
    await rm(staging, { recursive: true, force: true })
    await mkdir(staging, { recursive: true })
    const signal = AbortSignal.timeout(15 * 60_000)
    const result = await transfer(release.url, {
      folder: staging, signal, limit: MAX_ARCHIVE, name: 'release.7z', github: true,
      progress: (received) => { onDisk ||= received > 0 }
    })
    if (result.kind !== 'file') throw new Error('GitHub returned a page instead of the release file.')
    onDisk = true
    const hash = await sha256(result.path)
    if (hash !== release.sha256) throw new Error('The downloaded file does not match the checksum GitHub published. Nothing was installed.')
    const dlls = {} as Record<Arch, string>
    for (const arch of ['x64', 'x86'] as Arch[]) {
      const target = join(staging, arch)
      try {
        await extractMember(result.path, GBE_DLLS[arch].member, target, signal)
      } catch {
        // The archive matched GitHub's checksum, so 7-Zip failing to read it means something locked or removed it.
        throw blockedError(folder)
      }
      const dll = join(target, GBE_DLLS[arch].name)
      if (!existsSync(dll)) throw new Error(`The release does not contain ${GBE_DLLS[arch].member}. Its layout may have changed.`)
      if (machineArch(peMachine(await head(dll))) !== arch) throw new Error(`${GBE_DLLS[arch].member} is not a ${arch} DLL.`)
      dlls[arch] = await sha256(dll)
    }
    await rm(result.path, { force: true })
    const manifest: Manifest = { version: release.version, asset: release.assetName, sha256: release.sha256, source: release.pageUrl, installedAt: Date.now(), dlls }
    await writeFile(join(staging, 'scout.json'), JSON.stringify(manifest, null, 2))
    await rm(folder, { recursive: true, force: true })
    await rename(staging, folder)
    for (const arch of ['x64', 'x86'] as Arch[]) {
      // Some scanners act a moment after the rename. Check the files are still there.
      if ((await sha256(join(folder, arch, GBE_DLLS[arch].name)).catch(() => '')) !== dlls[arch]) throw blockedError(folder)
    }
    for (const entry of await readdir(toolsRoot(), { withFileTypes: true })) {
      if (entry.isDirectory() && join(toolsRoot(), entry.name) !== folder) await rm(join(toolsRoot(), entry.name), { recursive: true, force: true }).catch(() => undefined)
    }
    updateSettings({ autoEmulator: true })
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    if (error instanceof AppError) {
      await rm(folder, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    throw onDisk && looksBlocked(error) ? blockedError(folder) : error
  } finally {
    busy = false
  }
  return emulatorStatus()
}

export async function removeEmulator(): Promise<EmulatorStatus> {
  if (busy) throw new Error('Wait for the install to finish.')
  updateSettings({ autoEmulator: false })
  await rm(toolsRoot(), { recursive: true, force: true })
  return emulatorStatus()
}

async function head(path: string, bytes = 4096): Promise<Uint8Array> {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/** The installed DLLs, after checking they still match what Scout verified at install time. */
async function verifiedDlls(): Promise<{ version: string; path: Record<Arch, string>; hash: Record<Arch, string> }> {
  const current = await installed()
  if (!current) {
    if (await damaged()) throw blockedError()
    throw new Error('Install gbe_fork in Settings first.')
  }
  const path = {} as Record<Arch, string>
  for (const arch of ['x64', 'x86'] as Arch[]) {
    path[arch] = join(current.folder, arch, GBE_DLLS[arch].name)
    const hash = await sha256(path[arch]).catch((error) => {
      if (looksBlocked(error)) throw blockedError(current.folder)
      throw error
    })
    if (hash !== current.manifest.dlls[arch]) {
      throw new Error('The installed gbe_fork files changed since install. Remove and reinstall it in Settings.')
    }
  }
  return { version: current.manifest.version, path, hash: current.manifest.dlls }
}

/** Swaps every steam_api DLL in `folder` for gbe_fork's, keeping the originals. */
export async function applyEmulator(folder: string, appId: number | undefined): Promise<EmulatorRecord> {
  const content = appIdFileContent(appId ?? 0)
  const { version, path, hash } = await verifiedDlls()
  const targets = planPatch(await filesUnder(folder))
  if (!targets.length) return { state: 'skipped', version, at: Date.now(), files: [], message: 'No steam_api DLLs found in this download.' }
  const done: PatchedDll[] = []
  // Two DLLs in one folder share a steam_settings folder. Write its files once.
  const written = new Set<string>()
  try {
    for (const target of targets) {
      const dll = inside(folder, target.dll)
      const arch = machineArch(peMachine(await head(dll))) ?? target.arch
      // A DLL that already is gbe_fork came from an earlier apply. Its usual backup holds the original.
      const already = (await sha256(dll)) === hash[arch]
      const backup = already && target.existingBackup ? target.existingBackup : target.backup
      const original = already ? (target.existingBackup ? inside(folder, target.existingBackup) : undefined) : dll
      const interfaces = original ? steamInterfaces(await readFile(original)) : []
      if (!already) await copyFile(dll, inside(folder, backup), constants.COPYFILE_EXCL)
      const record: PatchedDll = {
        dll: target.dll, backup, arch, appIdFile: target.appIdFile,
        wroteAppId: false, createdSettings: !target.settingsExists && !written.has(target.settingsDir.toLowerCase()),
        interfacesFile: target.interfacesFile, wroteInterfaces: false, interfaces: interfaces.length
      }
      done.push(record)
      if (!already) await copyFile(path[arch], dll)
      if ((await sha256(dll).catch(() => '')) !== hash[arch]) throw new AppError('BLOCKED', 'removed')
      const write = async (file: string, exists: boolean, content: string): Promise<boolean> => {
        if (exists || written.has(file.toLowerCase())) return false
        await mkdir(inside(folder, target.settingsDir), { recursive: true })
        await writeFile(inside(folder, file), content, { flag: 'wx' })
        written.add(file.toLowerCase())
        written.add(target.settingsDir.toLowerCase())
        return true
      }
      record.wroteAppId = await write(target.appIdFile, target.appIdExists, content)
      if (interfaces.length) record.wroteInterfaces = await write(target.interfacesFile, target.interfacesExists, interfacesFileContent(interfaces))
    }
  } catch (error) {
    await restoreEmulator(folder, done).catch(() => undefined)
    if (error instanceof AppError || looksBlocked(error)) {
      throw new AppError('BLOCKED', 'Your antivirus likely blocked or removed the emulator DLL. This is a known false positive for emulator files. The original files were put back.')
    }
    throw error
  }
  return { state: 'applied', version, at: Date.now(), files: done }
}

/** Puts the original DLLs back and removes the files Scout added. */
export async function restoreEmulator(folder: string, files: PatchedDll[]): Promise<EmulatorRecord> {
  const plan = planRestore(files, await filesUnder(folder))
  for (const { from, to } of plan.restore) {
    await copyFile(inside(folder, from), inside(folder, to))
    await rm(inside(folder, from))
  }
  for (const file of plan.remove) await rm(inside(folder, file), { force: true })
  for (const dir of plan.removeDirs) await rmdir(inside(folder, dir)).catch(() => undefined)
  return {
    state: 'restored',
    at: Date.now(),
    files: [],
    message: plan.missing.length ? `No backup found for ${plan.missing.join(', ')}. Those files were left as they are.` : undefined
  }
}
