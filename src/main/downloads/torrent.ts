import { app, shell } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, open as openFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { TorrentClient } from '@shared/types'
import { webUrl } from './safety'
import {
  candidatePaths,
  commandExe,
  identifyClient,
  isMagnet,
  KNOWN_CLIENTS,
  parseRegQuery,
  type KnownClient
} from './torrentDetect'
import { transfer } from './transfer'

const execFileAsync = promisify(execFile)

async function reg(key: string, ...args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', key, ...args], { windowsHide: true, timeout: 8000, maxBuffer: 16 * 1024 * 1024 })
    return stdout
  } catch {
    return ''
  }
}

async function defaultValue(key: string): Promise<string | undefined> {
  return parseRegQuery(await reg(key, '/ve')).find((value) => value.name === '(Default)')?.data || undefined
}

async function namedValue(key: string, name: string): Promise<string | undefined> {
  return parseRegQuery(await reg(key, '/v', name)).find((value) => value.name.toLowerCase() === name.toLowerCase())?.data || undefined
}

const env = (): Record<string, string | undefined> => process.env

/** The program Windows uses for magnet: links, from the user's choice or the class registration. */
async function magnetHandler(): Promise<string | undefined> {
  const progId = await namedValue('HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\magnet\\UserChoice', 'ProgId')
  const keys = [progId && `HKCR\\${progId}\\shell\\open\\command`, 'HKCU\\Software\\Classes\\magnet\\shell\\open\\command', 'HKCR\\magnet\\shell\\open\\command']
  for (const key of keys) {
    const command = key && (await defaultValue(key))
    const exe = command && commandExe(command, env())
    if (exe && existsSync(exe)) return exe
  }
  return
}

/** The program Windows uses for .torrent files. */
async function torrentFileHandler(): Promise<string | undefined> {
  const chosen = await namedValue('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.torrent\\UserChoice', 'ProgId')
  const progIds = [chosen, await defaultValue('HKCU\\Software\\Classes\\.torrent'), await defaultValue('HKCR\\.torrent')]
  for (const progId of progIds) {
    const command = progId && (await defaultValue(`HKCR\\${progId}\\shell\\open\\command`))
    const exe = command && commandExe(command, env())
    if (exe && existsSync(exe)) return exe
  }
  return
}

let detected: Promise<TorrentClient[]> | undefined

export function torrentClients(refresh = false): Promise<TorrentClient[]> {
  if (detected && !refresh) return detected
  detected = detect().catch(() => [])
  return detected
}

async function detect(): Promise<TorrentClient[]> {
  const found = new Map<string, TorrentClient>()
  const add = (client: KnownClient, exe: string): void => {
    if (!found.has(client.id) && existsSync(exe)) found.set(client.id, { id: client.id, name: client.name, exe })
  }
  for (const { client, exe } of candidatePaths(env())) add(client, exe)

  // App Paths and uninstall entries cover custom install folders.
  for (const root of ['HKLM', 'HKCU']) {
    for (const known of KNOWN_CLIENTS) {
      const path = await defaultValue(`${root}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${known.exe}`)
      const resolved = path && commandExe(path, env())
      const client = resolved && identifyClient(resolved)
      if (client && resolved) add(client, resolved)
    }
  }
  const uninstall = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
  ]
  for (const key of uninstall) {
    for (const value of parseRegQuery(await reg(key, '/s', '/v', 'DisplayIcon'))) {
      const exe = commandExe(value.data, env())
      const client = exe && identifyClient(exe)
      if (client && exe) add(client, exe)
    }
  }

  const handler = await magnetHandler()
  const handlerClient = handler && identifyClient(handler)
  if (handler && handlerClient) {
    add(handlerClient, handler)
    const entry = found.get(handlerClient.id)
    if (entry) entry.magnetHandler = true
  }
  return [...found.values()]
}

function launch(exe: string, target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // No shell: the target is passed as a single argument.
    const child = execFile(exe, [target], { windowsHide: false, timeout: 0 }, () => undefined)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
    child.once('error', (error) => reject(new Error(`Could not start the torrent client: ${error.message}`)))
  })
}

async function torrentFile(url: string): Promise<string | { page: string }> {
  const folder = join(app.getPath('temp'), 'Scout', 'torrents')
  await mkdir(folder, { recursive: true })
  const result = await transfer(url, { folder, signal: AbortSignal.timeout(60_000), limit: 20 * 1024 * 1024 })
  if (result.kind === 'page') return { page: result.url }
  const handle = await openFile(result.path, 'r')
  const head = Buffer.alloc(4096)
  const { bytesRead } = await handle.read(head, 0, head.length, 0)
  await handle.close()
  const text = head.subarray(0, bytesRead).toString('latin1')
  if (!text.startsWith('d') || !/\d+:(?:announce|info|created by|comment)/.test(text)) {
    await rm(result.path, { force: true })
    throw new Error('This link did not return a .torrent file.')
  }
  if (!result.name.toLowerCase().endsWith('.torrent')) {
    const renamed = `${result.path}.torrent`
    await rename(result.path, renamed)
    return renamed
  }
  return result.path
}

/**
 * Hands a magnet or .torrent link to a client. `choice` is a detected client id
 * or 'system'. Resolves 'browser' when a .torrent link turned out to be a page.
 */
export async function openTorrent(url: string, choice: string): Promise<'client' | 'browser'> {
  if (typeof url !== 'string' || typeof choice !== 'string') throw new Error('Invalid request.')
  const magnet = url.startsWith('magnet:')
  if (magnet && !isMagnet(url)) throw new Error('This magnet link looks malformed.')
  if (!magnet) webUrl(url)

  let exe: string | undefined
  if (choice === 'system') {
    if (magnet) {
      await shell.openExternal(url)
      return 'client'
    }
    exe = await torrentFileHandler()
    if (!exe) throw new Error('No app is set to open .torrent files. Use Copy link instead.')
  } else {
    const client = (await torrentClients()).find((item) => item.id === choice)
    if (!client || !existsSync(client.exe)) throw new Error('That torrent client was not found. Pick another one in Settings.')
    exe = client.exe
  }

  if (magnet) {
    await launch(exe, url)
    return 'client'
  }
  const file = await torrentFile(url)
  if (typeof file !== 'string') {
    await shell.openExternal(file.page)
    return 'browser'
  }
  await launch(exe, file)
  return 'client'
}
