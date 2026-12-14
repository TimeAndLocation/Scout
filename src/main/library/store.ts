import { app, BrowserWindow, dialog, shell } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { lstat, mkdir, open, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { rankExecutables, sameTitle } from '@shared/library'
import { IPC } from '@shared/ipc'
import { ART_KINDS, type ArtKind, type DownloadEntry, type FolderSize, type GameExecutable, type LibraryGame } from '@shared/types'
import { findAppId, libraryArt } from '../services/steam/library'
import { FolderSizeCache } from './folderSize'

// The game library: every finished download with an extracted folder, plus
// folders the user adds. Picks the executable to launch, starts and stops the
// game, and measures play time. Saved to library.json beside settings.json.

const ART_MAX_AGE = 7 * 24 * 60 * 60_000
/** A scan stops here, so a huge folder cannot stall the app. */
const SCAN_LIMIT = 20_000
const SCAN_DEPTH = 6

interface Stored {
  games: LibraryGame[]
  /** Set once finished downloads from before the library were imported. */
  imported?: boolean
}

let games: LibraryGame[] = []
let imported = false
const running = new Map<string, { child: ChildProcess; startedAt: number }>()
let broadcastTimer: NodeJS.Timeout | undefined

const storePath = (): string => join(app.getPath('userData'), 'library.json')

let sizeCache: FolderSizeCache | undefined
const sizes = (): FolderSizeCache => (sizeCache ??= new FolderSizeCache(join(app.getPath('userData'), 'library-sizes.json')))

/** Disk space the game folder takes, measured at most once a day. */
export async function gameFolderSize(id: string): Promise<FolderSize> {
  const game = find(id)
  if (!existsSync(game.folder)) throw new Error('The game folder was moved or deleted.')
  return sizes().get(game.folder)
}

/** Fields that are worked out live and never saved. */
function stored(game: LibraryGame): LibraryGame {
  const copy = { ...game }
  delete copy.running
  delete copy.installed
  return copy
}

function persist(): void {
  try {
    const path = storePath()
    const data: Stored = { games: games.map(stored), imported }
    writeFileSync(`${path}.tmp`, JSON.stringify(data, null, 1))
    renameSync(`${path}.tmp`, path)
  } catch (error) {
    console.error('[library] could not save the library', error)
  }
}

function changed(): void {
  persist()
  broadcastTimer ??= setTimeout(() => {
    broadcastTimer = undefined
    const list = listLibrary()
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(IPC.libraryChanged, list)
    }
  }, 100)
}

/** Loads the library and adds finished downloads from before the library existed. */
export function loadLibrary(downloads: DownloadEntry[]): void {
  try {
    const raw = JSON.parse(readFileSync(storePath(), 'utf8')) as Partial<Stored>
    games = Array.isArray(raw.games)
      ? raw.games.filter((game) => typeof game?.id === 'string' && typeof game.folder === 'string' && isAbsolute(game.folder))
      : []
    imported = raw.imported === true
  } catch {
    games = []
  }
  for (const game of games) {
    game.playtimeMs = Number.isFinite(game.playtimeMs) ? game.playtimeMs : 0
    game.favorite = game.favorite === true
  }
  if (!imported) {
    imported = true
    for (const entry of [...downloads].reverse()) addFromDownload(entry, false)
  }
  persist()
  app.on('before-quit', () => {
    // A game still running keeps running. Count the time so far.
    for (const [id, session] of running) {
      const game = games.find((item) => item.id === id)
      if (game) game.playtimeMs += Date.now() - session.startedAt
    }
    running.clear()
    persist()
  })
  void refreshArt()
}

/** The game as the renderer sees it: live state added, picked images as scout-art: URLs. */
function listed(game: LibraryGame): LibraryGame {
  const customArt = game.customArt
    ? Object.fromEntries(Object.entries(game.customArt).map(([kind, file]) => [kind, `${ART_SCHEME}://art/${file}`]))
    : undefined
  return { ...game, customArt, running: running.has(game.id), installed: existsSync(game.folder) }
}

/** The library game a download added, if any. */
export function libraryIdForDownload(downloadId: string): string | undefined {
  return games.find((game) => game.downloadId === downloadId)?.id
}

export function listLibrary(): LibraryGame[] {
  return games.map(listed)
}

function find(id: unknown): LibraryGame {
  const game = games.find((item) => item.id === id)
  if (!game) throw new Error('That game is no longer in the library.')
  return game
}

const newId = (): string => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

/**
 * Adds a finished, extracted download, or updates the emulator state of the
 * game it already added. Downloads without an extracted folder are skipped.
 */
export function addFromDownload(entry: DownloadEntry, notify = true): void {
  const existing = games.find((game) => game.downloadId === entry.id)
  if (existing) {
    if (existing.emulator !== entry.emulator?.state) {
      existing.emulator = entry.emulator?.state
      if (notify) changed()
    }
    return
  }
  if (entry.status !== 'finished' || !entry.folder) return
  const folder = join(entry.root, entry.folder)
  if (!existsSync(folder) || games.some((game) => resolve(game.folder) === resolve(folder))) return
  const game: LibraryGame = {
    id: newId(),
    name: entry.game,
    appId: entry.appId,
    version: entry.version !== 'Unknown version' ? entry.version : undefined,
    flavor: entry.flavor,
    folder,
    downloadId: entry.id,
    addedAt: entry.finishedAt ?? Date.now(),
    favorite: false,
    playtimeMs: 0,
    emulator: entry.emulator?.state
  }
  games.unshift(game)
  if (notify) {
    changed()
    void prepare(game)
  }
}

/** Fetches artwork when it is missing or old, then picks executables that are still unset. */
async function refreshArt(force = false): Promise<void> {
  const stale = games.filter((game) => game.appId && (force || !game.art || Date.now() - game.art.fetchedAt > ART_MAX_AGE))
  if (stale.length) {
    try {
      const art = await libraryArt(stale.map((game) => game.appId!))
      for (const game of stale) {
        const found = art.get(game.appId!)
        if (found) game.art = found
      }
    } catch (error) {
      console.warn('[library] artwork refresh failed', (error as Error).message)
    }
  }
  for (const game of games) {
    if (!game.executable && existsSync(game.folder)) await pickExecutable(game).catch(() => undefined)
  }
  changed()
}

/** Artwork and executable for a game that was just added. */
async function prepare(game: LibraryGame): Promise<void> {
  if (game.appId) {
    const art = await libraryArt([game.appId]).catch(() => undefined)
    const found = art?.get(game.appId)
    if (found) game.art = found
  }
  await pickExecutable(game).catch((error) => console.warn('[library] no executable picked', (error as Error).message))
  changed()
}

/** Every .exe in the folder, with its size. Skips links so a junction cannot lead elsewhere. */
async function scan(folder: string): Promise<Array<{ path: string; size: number }>> {
  const found: Array<{ path: string; size: number }> = []
  let seen = 0
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > SCAN_DEPTH || seen > SCAN_LIMIT) return
    let items
    try {
      items = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const item of items) {
      if (++seen > SCAN_LIMIT) return
      const path = join(dir, item.name)
      if (item.isDirectory()) await walk(path, depth + 1)
      else if (item.isFile() && /\.exe$/i.test(item.name)) {
        const size = await stat(path).then((info) => info.size, () => 0)
        found.push({ path: relative(folder, path), size })
      }
    }
  }
  await walk(folder, 0)
  return found
}

async function rankedExecutables(game: LibraryGame): Promise<GameExecutable[]> {
  if (!existsSync(game.folder)) throw new Error('The game folder was moved or deleted.')
  return rankExecutables(await scan(game.folder), game.name, game.art?.steamExecutables)
}

async function pickExecutable(game: LibraryGame): Promise<void> {
  const best = (await rankedExecutables(game)).find((file) => file.recommended)
  if (!best) return
  game.executable = best.path
  game.executableSource = best.steam ? 'steam' : 'guess'
}

export async function gameExecutables(id: string): Promise<GameExecutable[]> {
  return rankedExecutables(find(id))
}

/** Resolves a path relative to the game folder, refusing anything outside it. */
function within(folder: string, path: string): string {
  const target = resolve(folder, path)
  const rel = relative(resolve(folder), target)
  if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) throw new Error('That file is outside the game folder.')
  return target
}

async function checkedExecutable(game: LibraryGame, path: string): Promise<string> {
  if (typeof path !== 'string' || !/\.exe$/i.test(path)) throw new Error('Choose an .exe file.')
  const target = within(game.folder, path)
  const info = await lstat(target).catch(() => undefined)
  if (!info?.isFile()) throw new Error('That file is gone.')
  return relative(game.folder, target)
}

export async function setExecutable(id: string, path: string): Promise<LibraryGame> {
  const game = find(id)
  const rel = await checkedExecutable(game, path)
  const steam = game.art?.steamExecutables?.some((target) => rel.toLowerCase().endsWith(target.toLowerCase()))
  Object.assign(game, { executable: rel, executableSource: steam ? 'steam' : 'user' })
  changed()
  return listed(game)
}

export async function browseExecutable(id: string, win: BrowserWindow | undefined): Promise<LibraryGame | undefined> {
  const game = find(id)
  const options: Electron.OpenDialogOptions = {
    title: `Executable for ${game.name}`,
    defaultPath: game.executable ? join(game.folder, game.executable) : game.folder,
    filters: [{ name: 'Programs', extensions: ['exe'] }],
    properties: ['openFile']
  }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  const file = result.canceled ? undefined : result.filePaths[0]
  if (!file) return
  return setExecutable(id, relative(game.folder, file))
}

/** Starts the game. Scout only runs the executable the library points at, from inside the game folder. */
export async function launchGame(id: string): Promise<void> {
  const game = find(id)
  if (running.has(game.id)) throw new Error(`${game.name} is already running.`)
  if (!existsSync(game.folder)) throw new Error('The game folder was moved or deleted.')
  if (!game.executable) await pickExecutable(game)
  if (!game.executable) throw new Error('No executable found. Choose one in the game settings.')
  const path = within(game.folder, await checkedExecutable(game, game.executable))
  const child = spawn(path, [], { cwd: dirname(path), detached: true, stdio: 'ignore', windowsHide: false })
  await new Promise<void>((resolveSpawn, reject) => {
    child.once('spawn', resolveSpawn)
    child.once('error', (error) => reject(new Error(`Could not start ${basename(path)}: ${error.message}`)))
  })
  child.unref()
  const startedAt = Date.now()
  running.set(game.id, { child, startedAt })
  game.lastPlayedAt = startedAt
  changed()
  child.once('exit', () => {
    if (running.get(game.id)?.child !== child) return
    running.delete(game.id)
    game.playtimeMs += Date.now() - startedAt
    changed()
  })
}

/** Stops the game process Scout started, with its child processes. */
export async function stopGame(id: string): Promise<void> {
  const game = find(id)
  const session = running.get(game.id)
  if (!session?.child.pid) return
  if (process.platform === 'win32') {
    await new Promise<void>((done) => spawn('taskkill', ['/pid', String(session.child.pid), '/T', '/F'], { windowsHide: true }).once('exit', () => done()).once('error', () => done()))
  } else {
    session.child.kill()
  }
}

export function setFavorite(id: string, favorite: boolean): LibraryGame {
  const game = find(id)
  game.favorite = favorite === true
  changed()
  return listed(game)
}

/** Renames the game. An empty name, or the original one, goes back to the name Scout found. */
export function renameGame(id: string, raw: unknown): LibraryGame {
  const game = find(id)
  const name = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, 120) : ''
  const original = game.originalName ?? game.name
  if (!name || name === original) {
    game.name = original
    delete game.originalName
  } else {
    game.originalName = original
    game.name = name
  }
  changed()
  return listed(game)
}

// ---------------------------------------------------------------- custom art

/** Serves picked images to the renderer, which cannot read files itself. */
export const ART_SCHEME = 'scout-art'
const ART_FILE = /^[a-z0-9]{2,40}-(hero|logo|icon)-[a-z0-9]+\.(png|jpg|gif|webp)$/
const ART_MAX_BYTES = 30 * 1024 * 1024
const artDir = (): string => join(app.getPath('userData'), 'library-art')

/** The file behind a scout-art://art/<file> URL, or undefined for anything else. */
export function artFilePath(url: string): string | undefined {
  const { host, pathname } = new URL(url)
  const file = decodeURIComponent(pathname.slice(1))
  return host === 'art' && ART_FILE.test(file) ? join(artDir(), file) : undefined
}

/** The image type from the file's first bytes, so a renamed file of another kind is refused. */
function imageType(head: Buffer): 'png' | 'jpg' | 'gif' | 'webp' | undefined {
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg'
  if (head.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif'
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp'
  return undefined
}

function artKind(kind: unknown): ArtKind {
  if (!ART_KINDS.includes(kind as ArtKind)) throw new Error('Unknown kind of artwork.')
  return kind as ArtKind
}

async function dropArt(game: LibraryGame, kind: ArtKind): Promise<void> {
  const file = game.customArt?.[kind]
  if (!file) return
  delete game.customArt![kind]
  if (!Object.keys(game.customArt!).length) delete game.customArt
  if (ART_FILE.test(file)) await rm(join(artDir(), file), { force: true }).catch(() => undefined)
}

async function saveArt(game: LibraryGame, kind: ArtKind, data: Buffer, type: string): Promise<LibraryGame> {
  await mkdir(artDir(), { recursive: true })
  // A new name each time, so the renderer never shows a cached old image.
  const file = `${game.id}-${kind}-${Date.now().toString(36)}.${type}`
  await writeFile(join(artDir(), file), data)
  await dropArt(game, kind)
  game.customArt = { ...game.customArt, [kind]: file }
  changed()
  return listed(game)
}

/** Shows an image picker and copies the chosen file into Scout as that artwork. */
export async function chooseArt(id: string, rawKind: unknown, win: BrowserWindow | undefined): Promise<LibraryGame | undefined> {
  const game = find(id)
  const kind = artKind(rawKind)
  const titles: Record<ArtKind, string> = { hero: 'Choose a banner', logo: 'Choose a logo', icon: 'Choose an icon' }
  const options: Electron.OpenDialogOptions = {
    title: titles[kind],
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }]
  }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  const path = result.canceled ? undefined : result.filePaths[0]
  if (!path) return
  const info = await stat(path)
  if (info.size > ART_MAX_BYTES) throw new Error('That image is over 30 MB. Pick a smaller one.')
  const handle = await open(path, 'r')
  let data: Buffer
  try {
    data = await handle.readFile()
  } finally {
    await handle.close()
  }
  const type = imageType(data.subarray(0, 16))
  if (!type) throw new Error('That file is not a PNG, JPEG, GIF or WebP image.')
  return saveArt(game, kind, data, type)
}

/** Uses the icon Windows shows for the game's executable as its list icon. */
export async function iconFromExecutable(id: string): Promise<LibraryGame> {
  const game = find(id)
  const path = game.executable ? join(game.folder, game.executable) : undefined
  if (!path || !existsSync(path)) throw new Error('Choose the executable first. The icon comes from it.')
  const icon = await app.getFileIcon(path, { size: 'large' })
  if (icon.isEmpty()) throw new Error('That executable has no icon.')
  return saveArt(game, 'icon', icon.toPNG(), 'png')
}

export async function resetArt(id: string, rawKind: unknown): Promise<LibraryGame> {
  const game = find(id)
  await dropArt(game, artKind(rawKind))
  changed()
  return listed(game)
}

/** Removes the game from the library. With `deleteFiles`, its folder goes to the Recycle Bin. */
export async function removeGame(id: string, deleteFiles: boolean): Promise<void> {
  const game = find(id)
  if (running.has(game.id)) throw new Error(`Close ${game.name} first.`)
  if (deleteFiles && existsSync(game.folder)) {
    const info = await lstat(game.folder)
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('The game folder is a link. Scout left it alone.')
    await shell.trashItem(game.folder)
  }
  games = games.filter((item) => item !== game)
  sizes().forget(game.folder)
  for (const kind of ART_KINDS) await dropArt(game, kind)
  changed()
}

/** Opens the game folder in Explorer. */
export async function revealGame(id: string): Promise<void> {
  const game = find(id)
  if (!existsSync(game.folder)) throw new Error('The game folder was moved or deleted.')
  if (game.executable && existsSync(join(game.folder, game.executable))) shell.showItemInFolder(join(game.folder, game.executable))
  else {
    const error = await shell.openPath(game.folder)
    if (error) throw new Error(error)
  }
}

/** Adds a game folder the user picks. Links it to Steam when the folder name matches a store title. */
export async function addFolder(win: BrowserWindow | undefined): Promise<LibraryGame | undefined> {
  const options: Electron.OpenDialogOptions = { title: 'Add a game folder', properties: ['openDirectory'] }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  const folder = result.canceled ? undefined : result.filePaths[0]
  if (!folder) return
  const info = await lstat(folder)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Choose a real folder, not a link.')
  const already = games.find((game) => resolve(game.folder) === resolve(folder))
  if (already) return listed(already)
  // "Hades v1.38290" and "Hades (2)" are still Hades.
  const name = basename(folder).replace(/\s*\(\d+\)$/, '').replace(/[\s._-]+v?\d+(?:[._]\d+)+.*$/i, '').trim() || basename(folder)
  const appId = await findAppId(name, sameTitle).catch(() => undefined)
  const game: LibraryGame = { id: newId(), name, appId, folder, addedAt: Date.now(), favorite: false, playtimeMs: 0 }
  games.unshift(game)
  changed()
  await prepare(game)
  return listed(game)
}

/** Fetches artwork for every game again. */
export async function refreshLibrary(): Promise<LibraryGame[]> {
  await refreshArt(true)
  return listLibrary()
}
