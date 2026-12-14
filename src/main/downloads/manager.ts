import { app, BrowserWindow, dialog, shell } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, rename, rm, rmdir, stat } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import {
  archiveFiles, findPasswords, isCleanSteamFiles, mirrorParts, partLinks, passwordsToTry, volumeOf, volumesToOpen, type PartLink
} from '@shared/downloads'
import { supportedHost } from '@shared/hosts'
import { IPC } from '@shared/ipc'
import type { DownloadEntry, DownloadLink, DownloadRequest, DownloadSource, DownloadStatus, InAppBrowserState, LinkKind } from '@shared/types'
import { getSettings, updateSettings } from '../services/settings'
import { downloadBlockedMessage, looksBlocked } from './antivirus'
import { extract, NeedsSevenZip } from './archive'
import { applyEmulator, restoreEmulator } from './emulator'
import { needsResolving, ResolveError, resolveSource, type LinkedFile, type ResolvedFile, type SourceOutcome } from './hosts'
import {
  browserEntryId,
  currentBrowserDownloadInfo,
  getBrowserState,
  openInAppBrowser,
  setBrowserCaptureHandler,
  type BrowserCaptureContext,
  type CapturedBrowserDownload,
  type CapturePlacement
} from './inAppBrowser'
import { MAX_RETRIES, retryDelay } from './resume'
import { checkedFolder, inside, safeName, webUrl } from './safety'
import { HttpError, RetryableError, transfer } from './transfer'
import { verifyFile } from './verify'
import { moreVolumes } from './volumes'
import { addFromDownload } from '../library/store'

// Owns the Downloads list: resolves file-host links, runs transfers with
// resume and retries, checks published checksums, extraction, archive
// clean-up and the optional emulator step. Persists the list and pushes
// changes to every window.

const MAX_ENTRIES = 300
/** Statuses with a job running in this process. */
const RUNNING = new Set<DownloadEntry['status']>(['queued', 'downloading', 'extracting', 'patching'])
const KINDS = new Set<LinkKind>(['filehost', 'torrent', 'magnet', 'direct', 'other'])
const MAX_PARTS = 500
/** Statuses a resolved URL answers with once it has expired. */
const EXPIRED = new Set([401, 403, 404, 410])

/** Statuses a browser capture may add a part to. */
const JOINABLE = new Set<DownloadStatus>(['queued', 'downloading', 'paused', 'failed', 'browser'])

let entries: DownloadEntry[] = []
const jobs = new Map<string, AbortController>()
/** Files Scout's browser is downloading for an entry, by part index. */
const browserItems = new Map<string, Map<number, Electron.DownloadItem>>()
/** Entries the user is cancelling, so browser items that stop do not report it twice. */
const cancelling = new Set<string>()
/** Bytes of the part Scout's own downloader is fetching for an entry. */
const directBytes = new Map<string, number>()
/** Why a part went to the browser, and where it opened, for the waiting notice. */
const browserReasons = new Map<string, { reason: string; where: 'in-app' | 'external' }>()
let persistTimer: NodeJS.Timeout | undefined
let broadcastTimer: NodeJS.Timeout | undefined

/** How a download ended, for alerts: ready to use, failed, or handed to the browser. */
export type DownloadOutcome = 'finished' | 'failed' | 'browser'
const outcomeListeners = new Set<(outcome: DownloadOutcome, entry: DownloadEntry) => void>()
const changeListeners = new Set<(entries: DownloadEntry[]) => void>()

export function onDownloadOutcome(listener: (outcome: DownloadOutcome, entry: DownloadEntry) => void): () => void {
  outcomeListeners.add(listener)
  return () => outcomeListeners.delete(listener)
}

/** Called at most every 200 ms while downloads change. */
export function onDownloadsChanged(listener: (entries: DownloadEntry[]) => void): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

function announce(outcome: DownloadOutcome, entry: DownloadEntry): void {
  for (const listener of outcomeListeners) {
    try {
      listener(outcome, entry)
    } catch (error) {
      console.warn('[downloads] outcome listener failed', error)
    }
  }
}

// ---------------------------------------------------------------- download limit

/** Downloads moving bytes right now. Extraction and browser downloads do not count. */
const transferring = new Set<string>()
const waiting: Array<() => void> = []

function slotFree(): boolean {
  const limit = getSettings().maxDownloads
  return !limit || transferring.size < limit
}

/** Lets waiting downloads start, oldest first, while the limit allows. */
export function startWaitingDownloads(): void {
  for (const wake of [...waiting]) wake()
}

/** Waits for a free slot under the download limit, showing the entry as queued meanwhile. */
async function takeSlot(entry: DownloadEntry, signal: AbortSignal): Promise<void> {
  if (!waiting.length && slotFree()) {
    transferring.add(entry.id)
    return
  }
  update(entry, { status: 'queued', speed: 0, stage: undefined }, true)
  await new Promise<void>((resolve, reject) => {
    const wake = (): void => {
      // Only the first in line may take a slot, so downloads start in the order they were added.
      if (waiting[0] !== wake || !slotFree()) return
      done()
      transferring.add(entry.id)
      resolve()
      startWaitingDownloads()
    }
    const onAbort = (): void => {
      done()
      reject(new Error('Stopped while queued.'))
      startWaitingDownloads()
    }
    const done = (): void => {
      waiting.splice(waiting.indexOf(wake), 1)
      signal.removeEventListener('abort', onAbort)
    }
    waiting.push(wake)
    signal.addEventListener('abort', onAbort, { once: true })
    wake()
  })
}

function releaseSlot(entry: DownloadEntry): void {
  if (transferring.delete(entry.id)) startWaitingDownloads()
}

const storePath = (): string => join(app.getPath('userData'), 'downloads.json')

export function loadDownloads(): void {
  try {
    const raw = JSON.parse(readFileSync(storePath(), 'utf8')) as unknown
    entries = Array.isArray(raw) ? (raw as DownloadEntry[]).filter((entry) => typeof entry?.id === 'string' && typeof entry.root === 'string') : []
  } catch {
    entries = []
  }
  for (const entry of entries) {
    // Lists saved before file-host support kept plain URLs.
    const legacy = entry as DownloadEntry & { urls?: string[] }
    entry.sources ??= (legacy.urls ?? [entry.sourceUrl]).map((url) => ({ url }))
    delete legacy.urls
    // Lists saved before parts could finish out of order kept only `files`, in part order.
    if (!entry.sources.some((source) => source.file)) {
      entry.files.forEach((file, index) => {
        if (entry.sources[index]) entry.sources[index].file = file
      })
    }
    for (const [index, source] of entry.sources.entries()) {
      if (!source.capturing) continue
      delete source.capturing
      // Only the part `resume` points at can continue its browser download. The others start over.
      if (!source.file && source.name && entry.resume?.part !== index) {
        try {
          rmSync(inside(partDir(entry), `${safeName(source.name)}.download`), { force: true })
        } catch {
          /* nothing to clean up */
        }
      }
    }
    entry.stage = undefined
    if (!RUNNING.has(entry.status)) continue
    // Scout closed mid-way. The partial file stays, so it can continue later.
    Object.assign(entry, {
      status: 'paused',
      pausedAt: entry.pausedAt ?? Date.now(),
      speed: 0,
      retry: undefined,
      notice: 'Scout closed before this finished. Resume to continue.'
    })
  }
  persistNow()
  app.on('before-quit', persistNow)
}

function persistNow(): void {
  clearTimeout(persistTimer)
  persistTimer = undefined
  try {
    const path = storePath()
    writeFileSync(`${path}.tmp`, JSON.stringify(entries.slice(0, MAX_ENTRIES), null, 1))
    renameSync(`${path}.tmp`, path)
  } catch (error) {
    console.error('[downloads] could not save the list', error)
  }
}

function changed(important = false): void {
  if (important) persistNow()
  else persistTimer ??= setTimeout(persistNow, 2000)
  broadcastTimer ??= setTimeout(() => {
    broadcastTimer = undefined
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(IPC.downloadsChanged, entries)
    }
    for (const listener of changeListeners) listener(entries)
  }, 200)
}

function update(entry: DownloadEntry, patch: Partial<DownloadEntry>, important = false): void {
  Object.assign(entry, patch)
  changed(important)
}

export function listDownloads(): DownloadEntry[] {
  return entries
}

function find(id: unknown): DownloadEntry {
  const entry = entries.find((item) => item.id === id)
  if (!entry) throw new Error('That download is no longer in the list.')
  return entry
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined
}

function cleanLinks(raw: unknown): DownloadLink[] {
  if (!Array.isArray(raw) || raw.length > 300) throw new Error('Invalid download request.')
  return raw.map((link: Partial<DownloadLink>) => {
    if (typeof link?.url !== 'string' || !KINDS.has(link.kind as LinkKind)) throw new Error('Invalid download request.')
    return {
      url: link.url, kind: link.kind as LinkKind, label: text(link.label, 200) ?? '',
      note: text(link.note, 500), hostWarning: link.hostWarning === true, size: text(link.size, 40), host: text(link.host, 200)
    }
  })
}

export async function downloadFolder(): Promise<string> {
  const folder = getSettings().downloadFolder
  if (!folder || !isAbsolute(folder)) throw new Error('Choose a download folder in Settings.')
  await mkdir(folder, { recursive: true })
  return checkedFolder(folder)
}

function uniqueFolder(root: string, base: string): string {
  for (let index = 1; index < 1000; index++) {
    const name = index === 1 ? base : `${base} (${index})`
    if (!existsSync(inside(root, name))) return name
  }
  throw new Error('Too many folders with the same name.')
}

/** Passwords from the request (found by the parser), then any a link note or the notes name. */
function postPasswords(request: DownloadRequest, linkNotes: Array<string | undefined>): string[] | undefined {
  const given = Array.isArray(request.passwords)
    ? request.passwords.filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 64 && !/[\s\u0000-\u001f]/.test(value))
    : []
  const all = [...new Set([...given, ...findPasswords(...linkNotes, text(request.notes, 4000))])].slice(0, 5)
  return all.length ? all : undefined
}

/** What to try for an entry: the post's passwords (or an older entry's single one), then cs.rin.ru and csrin.org. */
function entryPasswords(entry: DownloadEntry): string[] {
  return passwordsToTry(entry.postPasswords ?? entry.postPassword)
}

export async function startDownload(request: DownloadRequest): Promise<DownloadEntry> {
  if (!request || typeof request !== 'object') throw new Error('Invalid download request.')
  const links = cleanLinks(request.links)
  if (!Number.isInteger(request.selected)) throw new Error('Invalid download request.')
  const parts = mirrorParts(links, request.selected)
  for (const part of parts) webUrl(part.url)
  const appId = Number.isSafeInteger(request.appId) && request.appId! > 0 ? request.appId : undefined
  const root = await downloadFolder()
  const game = text(request.game, 200) ?? 'Unknown game'
  const version = text(request.version, 120) ?? 'Unknown version'
  // Parts of a set go in their own folder so 7-Zip finds them under matching names.
  const partsFolder = parts.length > 1 ? uniqueFolder(root, safeName(`${game} ${version} parts`)) : undefined
  if (partsFolder) await mkdir(inside(root, partsFolder))
  const entry: DownloadEntry = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    game,
    version,
    partsFolder,
    appId,
    flavor: text(request.flavor, 80),
    sourceUrl: links[request.selected].url,
    sources: parts.map((part) => ({ url: part.url })),
    postPasswords: postPasswords(request, parts.map((part) => part.note)),
    createdAt: Date.now(),
    status: 'downloading',
    received: 0,
    doneBytes: 0,
    speed: 0,
    part: 1,
    parts: parts.length,
    root,
    files: []
  }
  entries.unshift(entry)
  if (entries.length > MAX_ENTRIES) entries = entries.filter((item, index) => index < MAX_ENTRIES || RUNNING.has(item.status))
  changed(true)
  void run(entry)
  return entry
}

/** Opens a download link inside Scout's contained browser so downloads started there enter the normal pipeline. */
export async function openBrowserDownload(request: DownloadRequest, preferredWindow?: BrowserWindow): Promise<InAppBrowserState> {
  if (!request || typeof request !== 'object') throw new Error('Invalid download request.')
  const links = cleanLinks(request.links)
  if (!Number.isInteger(request.selected) || !links[request.selected]) throw new Error('Invalid download request.')
  const chosen = links[request.selected]
  const url = webUrl(chosen.url).href
  const appId = Number.isSafeInteger(request.appId) && request.appId! > 0 ? request.appId : undefined
  const root = await downloadFolder()
  const set = partLinks(links, request.selected)
  for (const part of set?.parts ?? []) webUrl(part.url)
  const context: BrowserCaptureContext = {
    game: text(request.game, 200) ?? 'Unknown game',
    version: text(request.version, 120) ?? 'Unknown version',
    appId,
    flavor: text(request.flavor, 80),
    passwords: postPasswords(request, set ? links.map((link) => link.note) : [chosen.note]),
    sourceUrl: url,
    root,
    dir: root,
    parts: set?.parts,
    activePart: set?.active
  }
  if (!openInAppBrowser(url, context, preferredWindow)) {
    await shell.openExternal(url)
  }
  return getBrowserState()
}

/** Hands the current in-app browser URL straight to Scout's direct downloader when it is on a supported host. */
export async function downloadCurrentFromBrowser(): Promise<DownloadEntry> {
  const info = currentBrowserDownloadInfo()
  if (!info || !supportedHost(info.url)) throw new Error('This page is not a supported direct download host.')
  // On one part of a set, the supported host fills in that part.
  const entry = joinable(info.context.entryId)
  const index = info.context.activePart
  const source = entry && index !== undefined ? entry.sources[index] : undefined
  if (entry && source && !source.file && !source.capturing) {
    entry.sources[index!] = { url: webUrl(info.url).href }
    update(entry, { status: 'downloading', error: undefined, notice: undefined, finishedAt: undefined }, true)
    void run(entry)
    return entry
  }
  const link: DownloadLink = {
    url: info.url,
    host: new URL(info.url).hostname.replace(/^www\./, ''),
    kind: 'filehost',
    label: new URL(info.url).hostname.replace(/^www\./, '')
  }
  return startDownload({
    game: info.context.game,
    version: info.context.version,
    appId: info.context.appId,
    flavor: info.context.flavor,
    links: [link],
    selected: 0,
    passwords: info.context.passwords
  })
}

/** Where this entry's files are written. */
function partDir(entry: DownloadEntry): string {
  return entry.partsFolder ? inside(entry.root, entry.partsFolder) : entry.root
}

// ---------------------------------------------------------------- parts

function joinable(id: string | undefined): DownloadEntry | undefined {
  const entry = id ? entries.find((item) => item.id === id) : undefined
  return entry && JOINABLE.has(entry.status) ? entry : undefined
}

/** The next part Scout's own downloader can fetch: not done, not in the browser, and not a page only the browser can open. */
function nextFetchable(entry: DownloadEntry): number {
  return entry.sources.findIndex((source) => !source.file && !source.capturing && !(source.browser && !source.resolved))
}

function capturing(entry: DownloadEntry): boolean {
  return entry.sources.some((source) => source.capturing)
}

/** Bytes received so far across finished parts, the direct part and every browser part. */
function liveReceived(entry: DownloadEntry): number {
  const browser = entry.sources.reduce((sum, source) => sum + (source.capturing?.received ?? 0), 0)
  return (entry.doneBytes ?? 0) + (directBytes.get(entry.id) ?? 0) + browser
}

/** The size of the whole set when every part has one. */
function setTotal(entry: DownloadEntry): number | undefined {
  if (entry.sources.some((source) => !source.size)) return undefined
  return entry.sources.reduce((sum, source) => sum + source.size!, 0)
}

/** Records part `index` as downloaded and keeps `files` in part order. */
function markDone(entry: DownloadEntry, index: number, file: string): void {
  Object.assign(entry.sources[index], { file, capturing: undefined })
  entry.files = entry.sources.flatMap((source) => (source.file ? [source.file] : []))
}

/** The volume stem the set's files share, if they are volumes of a split archive. */
function setStem(entry: DownloadEntry): string | undefined {
  for (const source of entry.sources) {
    const volume = volumeOf(source.file ? basename(source.file) : source.capturing && source.name ? source.name : '')
    if (volume) return volume.stem
  }
  return undefined
}

/** Adds placeholder parts up to `count`, for volumes past the ones the post lists. */
function growParts(entry: DownloadEntry, count: number): void {
  if (count > MAX_PARTS) throw new Error(`This archive has more than ${MAX_PARTS} parts.`)
  while (entry.sources.length < count) entry.sources.push({ url: entry.sourceUrl, browser: true })
  entry.parts = entry.sources.length
}

function partLink(source: DownloadSource): PartLink {
  let host = ''
  try {
    host = new URL(source.url).hostname.replace(/^www\./, '')
  } catch {
    /* keep it blank */
  }
  return { url: source.url, host, browser: !!source.browser }
}

/** "part 3", "parts 2 and 5", "parts 2, 3 and 5". */
function partList(numbers: number[]): string {
  if (numbers.length === 1) return `part ${numbers[0]}`
  return `parts ${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`
}

/** True once every part is on disk and the archive does not ask for another volume. Adds that volume when it does. */
async function partsComplete(entry: DownloadEntry): Promise<boolean> {
  if (entry.sources.some((source) => !source.file)) return false
  const volumes = entry.files.map((file) => volumeOf(basename(file)))
  const first = volumes[0]
  if (!first || volumes.some((volume, index) => volume?.stem !== first.stem || volume.index !== index + 1)) return true
  let more: boolean | undefined
  try {
    more = await moreVolumes(entry.files.map((file) => inside(entry.root, file)), first.split)
  } catch {
    more = undefined
  }
  // A part captured while the headers were read makes the set incomplete again.
  if (entry.sources.some((source) => !source.file)) return false
  if (!more) return true
  growParts(entry, entry.sources.length + 1)
  update(entry, { openEnded: true }, true)
  return false
}

/** Nothing is downloading, but parts are missing: wait for the user to fetch them in Scout's browser. */
function waitForParts(entry: DownloadEntry): void {
  if (capturing(entry) || jobs.has(entry.id)) return
  const missing = entry.sources.flatMap((source, index) => (source.file ? [] : [index + 1]))
  const done = entry.sources.length - missing.length
  const why = browserReasons.get(entry.id)
  browserReasons.delete(entry.id)
  let notice: string
  if (entry.parts === 1) {
    const reason = why?.reason ?? 'This link is a web page instead of a direct file'
    notice = `${reason.replace(/\.?$/, '.')} ${why?.where === 'external'
      ? 'Scout opened the link in your browser.'
      : 'Scout opened it in the built-in browser. Click download there to continue.'}`
  } else {
    const prefix = why ? `Part ${why.reason}. ` : ''
    const have = entry.openEnded ? `${done} ${done === 1 ? 'part' : 'parts'} downloaded, and the archive needs more.` : `${done} of ${entry.parts} parts downloaded.`
    notice = `${prefix}${have} Download ${partList(missing)} in Scout's browser.`
  }
  const was = entry.status
  update(entry, { status: 'browser', stage: undefined, speed: 0, retry: undefined, finishedAt: Date.now(), notice }, true)
  if (was !== 'browser') announce('browser', entry)
}

/** After a browser part finishes or stops: carry on with the rest unless something is still running. */
function continueEntry(entry: DownloadEntry): void {
  if (!entries.includes(entry) || !JOINABLE.has(entry.status) || jobs.has(entry.id) || cancelling.has(entry.id)) return
  if (capturing(entry)) {
    const items = [...(browserItems.get(entry.id)?.values() ?? [])]
    const paused = items.length > 0 && items.every((item) => item.isPaused())
    update(entry, { status: paused ? 'paused' : 'downloading' })
    return
  }
  void run(entry)
}

function newEntry(context: BrowserCaptureContext, sources: DownloadSource[], openEnded: boolean): DownloadEntry {
  let partsFolder: string | undefined
  if (sources.length > 1 || openEnded) {
    partsFolder = uniqueFolder(context.root, safeName(`${context.game} ${context.version} parts`))
    mkdirSync(inside(context.root, partsFolder))
  }
  const entry: DownloadEntry = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    game: context.game,
    version: context.version,
    partsFolder,
    appId: context.appId,
    flavor: context.flavor,
    sourceUrl: context.sourceUrl,
    sources,
    openEnded: openEnded || undefined,
    postPasswords: context.passwords,
    createdAt: Date.now(),
    status: 'downloading',
    received: 0,
    doneBytes: 0,
    speed: 0,
    part: 1,
    parts: sources.length,
    root: context.root,
    files: []
  }
  entries.unshift(entry)
  if (entries.length > MAX_ENTRIES) entries = entries.filter((item, index) => index < MAX_ENTRIES || RUNNING.has(item.status))
  changed(true)
  return entry
}

/**
 * Decides, inside `will-download`, which entry and part a file from Scout's
 * browser belongs to. Volumes of a split archive ("Game.part2.rar",
 * "Game.7z.002") join the set they belong to, wherever they came from. Other
 * files fill the part whose page is open, or start an entry of their own.
 */
function placeCapture(fileName: string, context: BrowserCaptureContext): CapturePlacement {
  if (!existsSync(context.root)) throw new Error('the download folder is gone')
  const volume = volumeOf(fileName)
  let next = context
  let entry = joinable(context.entryId)
  let otherArchive = false
  if (entry && volume) {
    const stem = setStem(entry)
    otherArchive = !!stem && stem !== volume.stem
    if (otherArchive) entry = undefined
  }
  if (!entry && volume) entry = joinable(context.volumeEntries?.[volume.stem])
  if (!entry && (volume || (context.parts?.length ?? 0) > 1)) {
    const fromLinks = !!context.parts && !otherArchive
    const sources: DownloadSource[] = fromLinks
      ? context.parts!.map((part) => ({ url: part.url, browser: part.browser || undefined }))
      : [{ url: context.sourceUrl, browser: true }]
    entry = newEntry(context, sources, !fromLinks)
    if (fromLinks) next = { ...next, entryId: entry.id }
  }

  let index = -1
  if (entry) {
    index = volume ? volume.index - 1 : context.activePart ?? entry.sources.findIndex((source) => !source.file && !source.capturing)
    if (index >= entry.sources.length) {
      growParts(entry, index + 1)
      changed(true)
    }
    const source = entry.sources[index]
    if (source && (source.file || source.capturing)) {
      if (volume) return { skip: `Part ${index + 1} is already ${source.file ? 'downloaded' : 'downloading'}. Scout skipped this copy.` }
      // Another file on a part's page that is not a volume, such as a separate update: its own entry.
      entry = undefined
    }
  }
  if (volume && entry) next = { ...next, volumeEntries: { ...next.volumeEntries, [volume.stem]: entry.id } }
  if (!entry || index < 0) {
    entry = newEntry(context, [{ url: context.sourceUrl, browser: true }], false)
    index = 0
  }
  // Mark the part right away, so a second file started before this one is attached sees it taken.
  entry.sources[index].capturing = { received: 0 }
  entry.sources[index].name = fileName
  return { dir: partDir(entry), entryId: entry.id, partIndex: index, context: next }
}

/** Opens the entry's next missing part in Scout's browser, so files downloaded there join it. */
export async function openEntryInBrowser(id: string, preferredWindow?: BrowserWindow): Promise<InAppBrowserState> {
  const entry = find(id)
  if (!existsSync(entry.root)) throw new Error('The download folder is gone.')
  const missing = entry.sources.findIndex((source) => !source.file)
  const index = Math.max(0, missing)
  const url = webUrl(entry.sources[index]?.url ?? entry.sourceUrl).href
  const context: BrowserCaptureContext = {
    game: entry.game,
    version: entry.version,
    appId: entry.appId,
    flavor: entry.flavor,
    passwords: entry.postPasswords ?? (entry.postPassword ? [entry.postPassword] : undefined),
    entryId: JOINABLE.has(entry.status) ? entry.id : undefined,
    sourceUrl: entry.sourceUrl,
    root: entry.root,
    dir: entry.root,
    partsFolder: entry.partsFolder,
    parts: entry.sources.map(partLink),
    activePart: index
  }
  if (!openInAppBrowser(url, context, preferredWindow)) await shell.openExternal(url)
  return getBrowserState()
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new Error('Cancelled'))
    }, { once: true })
  })
}

/** Opens a link in Scout's contained browser (falling back to the OS browser only when headless). */
async function openFallbackBrowser(url: string, context: BrowserCaptureContext): Promise<'in-app' | 'external'> {
  if (process.env['SCOUT_NO_BROWSER']) {
    console.log(`[downloads] would open in browser: ${url}`)
    return 'external'
  }
  if (openInAppBrowser(url, context)) return 'in-app'
  await shell.openExternal(url)
  return 'external'
}

/**
 * Hands part `index` to Scout's browser, keeping finished parts. The other
 * parts carry on; the entry waits for this one once they are done. The
 * browser opens unless it already shows this download's parts.
 */
async function browserFallback(entry: DownloadEntry, index: number, reason: string): Promise<'page'> {
  const partial = await partialPath(entry)
  if (partial) await rm(partial, { force: true }).catch(() => undefined)
  Object.assign(entry.sources[index], { browser: true, resolved: undefined })
  directBytes.delete(entry.id)
  update(entry, { resume: undefined, stage: undefined, speed: 0, retry: undefined }, true)
  let where: 'in-app' | 'external' = 'in-app'
  if (browserEntryId() !== entry.id) {
    where = await openFallbackBrowser(entry.sources[index].url, {
      game: entry.game,
      version: entry.version,
      appId: entry.appId,
      flavor: entry.flavor,
      passwords: entry.postPasswords ?? (entry.postPassword ? [entry.postPassword] : undefined),
      entryId: entry.id,
      reason,
      sourceUrl: entry.sourceUrl,
      root: entry.root,
      dir: entry.root,
      partsFolder: entry.partsFolder,
      parts: entry.sources.map(partLink),
      activePart: index
    })
  }
  const text = reason.replace(/\.?$/, '')
  browserReasons.set(entry.id, { reason: entry.parts > 1 ? `${index + 1}: ${text[0].toLowerCase()}${text.slice(1)}` : text, where })
  return 'page'
}

function resolvedTarget(file: ResolvedFile): DownloadSource['resolved'] {
  return { url: webUrl(file.url).href, hostsSession: file.hostsSession, via: file.via, at: Date.now() }
}

/** Replaces part `index` with the files a folder, list, project or container holds. */
async function expand(entry: DownloadEntry, index: number, outcome: Extract<SourceOutcome, { kind: 'many' }>): Promise<void> {
  if (entry.sources.length - 1 + outcome.files.length > MAX_PARTS) throw new Error(`This link holds more than ${MAX_PARTS} files.`)
  const parts = outcome.files.map((file: ResolvedFile | LinkedFile): DownloadSource => file.kind === 'link'
    ? { url: webUrl(file.url).href, alternatives: file.alternatives?.map((link) => webUrl(link).href), name: file.fileName }
    : { url: outcome.link, pick: file.fileName, name: file.fileName, size: file.size, sha256: file.sha256, md5: file.md5, resolved: resolvedTarget(file) })
  const sources = [...entry.sources]
  sources.splice(index, 1, ...parts)
  let partsFolder = entry.partsFolder
  if (sources.length > 1 && !partsFolder && !entry.files.length) {
    partsFolder = uniqueFolder(entry.root, safeName(`${entry.game} ${entry.version} parts`))
    await mkdir(inside(entry.root, partsFolder))
  }
  update(entry, { sources, parts: sources.length, partsFolder, stage: undefined }, true)
}

/** Resolves part `index` to a file URL, or expands it into several parts. */
async function resolvePart(entry: DownloadEntry, index: number, signal: AbortSignal): Promise<'file' | 'expanded'> {
  const source = entry.sources[index]
  const passwords = entryPasswords(entry)
  const outcome = await resolveSource({ url: source.url, alternatives: source.alternatives, pick: source.pick }, {
    signal, passwords, report: (stage) => update(entry, { stage, speed: 0 })
  })
  // A password that opened the host link is often the archive's too.
  if (outcome.password && !passwords.includes(outcome.password)) {
    entry.postPasswords = [outcome.password, ...(entry.postPasswords ?? (entry.postPassword ? [entry.postPassword] : []))]
  }
  if (outcome.kind === 'many') {
    await expand(entry, index, outcome)
    return 'expanded'
  }
  const { file } = outcome
  Object.assign(source, {
    name: file.fileName ?? source.name, size: file.size, sha256: file.sha256, md5: file.md5, resolved: resolvedTarget(file)
  })
  update(entry, { stage: undefined }, true)
  return 'file'
}

/** "pixeldrain" from "filecrypt, pixeldrain mirror". */
const publisher = (via: string): string => via.split(', ').pop()!.split(' ')[0]

/**
 * Downloads part `index`: resolves a file-host link first, resumes its partial
 * file, retries network errors with backoff, resolves again when a stored
 * file URL has expired, and checks published sizes and checksums.
 */
async function downloadPart(entry: DownloadEntry, index: number, signal: AbortSignal): Promise<'file' | 'page' | 'expanded'> {
  let sample = { at: Date.now(), bytes: entry.received }
  let fresh = false
  let renewed = false
  for (let attempt = 0; ; attempt++) {
    const source = entry.sources[index]
    try {
      if (needsResolving(source.url) && !source.resolved) {
        if ((await resolvePart(entry, index, signal)) === 'expanded') return 'expanded'
        fresh = true
      }
      const resolved = source.resolved
      const resume = entry.resume?.part === index ? entry.resume : undefined
      const result = await transfer(resolved?.url ?? source.url, {
        folder: partDir(entry),
        signal,
        keepPartial: true,
        resume,
        hostsSession: resolved?.hostsSession,
        name: resolved ? source.name : undefined,
        started: (state, offset) => {
          directBytes.set(entry.id, offset)
          // A retry that got through clears the network error. A restart reason, set just before, stays.
          update(entry, {
            resume: { ...state, part: index }, retry: undefined, notice: entry.retry ? undefined : entry.notice, stage: undefined,
            partTotal: state.total, partReceived: offset, received: liveReceived(entry)
          }, true)
        },
        restarted: (reason) => update(entry, { notice: `Started this part again. ${reason}` }),
        progress: (received, size) => {
          const now = Date.now()
          directBytes.set(entry.id, received)
          const live = liveReceived(entry)
          const patch: Partial<DownloadEntry> = {
            partReceived: received, partTotal: size, received: live,
            total: entry.parts === 1 ? size : entry.total
          }
          if (now - sample.at >= 700) {
            const rate = Math.max(0, ((live - sample.bytes) * 1000) / (now - sample.at))
            patch.speed = entry.speed ? entry.speed * 0.6 + rate * 0.4 : rate
            sample = { at: now, bytes: live }
          }
          update(entry, patch)
        }
      })
      if (result.kind === 'page') {
        if (resolved && !fresh && !renewed) {
          // The stored file URL now shows a page, so it probably expired. Resolve again once.
          Object.assign(source, { resolved: undefined })
          renewed = true
          attempt--
          continue
        }
        if (resolved) return await browserFallback(entry, index, `${resolved.via} sent a web page instead of the file`)
        return await browserFallback(entry, index, 'This link is a web page instead of a direct file')
      }
      let verified = entry.verified
      if (resolved && (source.size !== undefined || source.sha256 || source.md5)) {
        update(entry, { stage: 'Checking the file', speed: 0 })
        const check = await verifyFile(result.path, source, signal)
        if (check.mismatch) {
          await rm(result.path, { force: true }).catch(() => undefined)
          update(entry, { resume: undefined, stage: undefined }, true)
          throw new Error(`The downloaded file does not match what ${publisher(resolved.via)} publishes (${check.mismatch}). Scout deleted it.`)
        }
        const list = check.checked.join(' and ')
        if (list) verified = `${list[0].toUpperCase()}${list.slice(1)} ${check.checked.length > 1 ? 'match' : 'matches'} what ${publisher(resolved.via)} publishes`
      }
      const size = result.size || (await stat(result.path)).size
      const doneBytes = (entry.doneBytes ?? 0) + size
      source.size ??= size
      markDone(entry, index, entry.partsFolder ? `${entry.partsFolder}/${result.name}` : result.name)
      directBytes.delete(entry.id)
      update(entry, { resume: undefined, doneBytes, received: liveReceived(entry), retry: undefined, stage: undefined, verified }, true)
      return 'file'
    } catch (error) {
      if (signal.aborted) throw error
      const stale = (error instanceof HttpError && EXPIRED.has(error.status)) || (error instanceof RetryableError && /NAME_NOT_RESOLVED/.test(error.message))
      if (stale && source.resolved && !fresh && !renewed) {
        // A stored file URL from an earlier run expired or its server is gone. Resolve again once and continue the partial file.
        Object.assign(source, { resolved: undefined })
        renewed = true
        attempt--
        continue
      }
      if (error instanceof ResolveError && !error.retryable) return await browserFallback(entry, index, error.message)
      const retryable = error instanceof RetryableError || (error instanceof ResolveError && error.retryable)
      if (!retryable || attempt >= MAX_RETRIES) throw error
      const wait = retryDelay(attempt + 1)
      update(entry, { speed: 0, stage: undefined, retry: { attempt: attempt + 1, of: MAX_RETRIES, at: Date.now() + wait }, notice: (error as Error).message }, true)
      await sleep(wait, signal)
      sample = { at: Date.now(), bytes: entry.received }
    }
  }
}

async function partialPath(entry: DownloadEntry): Promise<string | undefined> {
  if (!entry.resume) return
  try {
    return inside(partDir(entry), `${safeName(entry.resume.name)}.download`)
  } catch {
    return
  }
}

async function finalizeEntry(entry: DownloadEntry, signal: AbortSignal): Promise<string | undefined> {
  let extractTo: string | undefined
  update(entry, { notice: undefined, retry: undefined, stage: undefined })

  const volumes = volumesToOpen(entry.files)
  if (volumes.length && !entry.folder) {
    // An extraction cut off by Scout closing left a half-filled folder of ours. Start it fresh.
    if (entry.extractingFolder) await rm(inside(entry.root, entry.extractingFolder), { recursive: true, force: true })
    const folder = uniqueFolder(entry.root, safeName(`${entry.game} ${entry.version}`))
    update(entry, { status: 'extracting', speed: 0, extractPercent: 0, extractingFolder: folder }, true)
    extractTo = inside(entry.root, folder)
    await mkdir(extractTo)
    let extracted = false
    try {
      let password: string | undefined
      for (const [index, volume] of volumes.entries()) {
        const used = await extract(inside(entry.root, volume), extractTo, {
          signal,
          passwords: password ? [password] : entryPasswords(entry),
          onProgress: (percent) => update(entry, { extractPercent: Math.round((index * 100 + percent) / volumes.length) })
        })
        password ??= used
      }
      update(entry, { folder, extractPercent: 100, extractingFolder: undefined, password }, true)
      extracted = true
    } catch (error) {
      if (signal.aborted) throw error
      await rm(extractTo, { recursive: true, force: true }).catch(() => undefined)
      extractTo = undefined
      // A just-downloaded archive that vanished or cannot be read was most likely taken by antivirus.
      const gone = volumes.find((volume) => !existsSync(inside(entry.root, volume)))
      const message = gone || looksBlocked(error)
        ? downloadBlockedMessage(gone ?? volumes[0])
        : error instanceof NeedsSevenZip ? (error as Error).message : `Not extracted: ${(error as Error).message} The download is saved.`
      update(entry, { notice: message, extractingFolder: undefined })
    }
    if (extracted && getSettings().deleteArchives) await deleteArchives(entry)
  } else if (entry.folder) {
    extractTo = inside(entry.root, entry.folder)
  }

  if (extractTo && entry.folder && !entry.emulator && getSettings().autoEmulator && isCleanSteamFiles(entry.flavor)) {
    update(entry, { status: 'patching' }, true)
    try {
      update(entry, { emulator: await applyEmulator(extractTo, entry.appId) })
    } catch (error) {
      update(entry, { emulator: { state: 'failed', at: Date.now(), files: [], message: (error as Error).message } })
    }
  }
  update(entry, { status: 'finished', speed: 0, finishedAt: Date.now() }, true)
  addFromDownload(entry)
  announce('finished', entry)
  return extractTo
}

async function run(entry: DownloadEntry): Promise<void> {
  if (jobs.has(entry.id)) return
  const controller = new AbortController()
  const { signal } = controller
  jobs.set(entry.id, controller)
  let extractTo: string | undefined
  try {
    if (nextFetchable(entry) >= 0) {
      await takeSlot(entry, signal)
      try {
        // A part that turns out to be a page goes to the browser and the rest carry on. A link
        // that held several files was replaced by them, so the next pass picks up the first.
        for (let index = nextFetchable(entry); index >= 0; index = nextFetchable(entry)) {
          update(entry, { status: 'downloading', part: index + 1, partReceived: entry.resume?.part === index ? entry.partReceived : 0, partTotal: undefined })
          await downloadPart(entry, index, signal)
        }
      } finally {
        releaseSlot(entry)
        directBytes.delete(entry.id)
      }
    }
    if (!(await partsComplete(entry))) {
      jobs.delete(entry.id)
      waitForParts(entry)
      return
    }
    extractTo = await finalizeEntry(entry, signal)
  } catch (error) {
    if (signal.aborted) {
      const reason = signal.reason === 'pause' ? 'pause' : 'cancel'
      if (reason === 'pause') {
        update(entry, { status: 'paused', pausedAt: Date.now(), speed: 0, retry: undefined, notice: undefined, stage: undefined }, true)
      } else {
        await discard(entry, extractTo)
        update(entry, { status: 'cancelled', speed: 0, retry: undefined, stage: undefined, finishedAt: Date.now() }, true)
      }
    } else {
      const name = entry.resume?.name ?? entry.files.at(-1) ?? 'the file'
      const message = looksBlocked(error) ? downloadBlockedMessage(name) : (error as Error).message
      // The partial file stays, so Resume can continue a failed download too.
      update(entry, { status: 'failed', speed: 0, retry: undefined, stage: undefined, error: message, finishedAt: Date.now() }, true)
      announce('failed', entry)
    }
  } finally {
    jobs.delete(entry.id)
  }
}

/** Tracks a file Scout's browser downloads for part `partIndex` of an entry, through to extraction and the library. */
function attachBrowserDownload(capture: CapturedBrowserDownload): void {
  const { item, tempPath, finalName, dir, entryId, partIndex } = capture
  const target = entries.find((entry) => entry.id === entryId)
  if (!target) {
    item.cancel()
    return
  }
  const source = target.sources[partIndex]
  const itemUrl = item.getURL()
  let hostLabel = 'in-app browser'
  try {
    hostLabel = `${new URL(itemUrl || target.sourceUrl).hostname.replace(/^www\./, '')} (browser)`
  } catch {
    /* keep the default label */
  }
  const total = item.getTotalBytes() || undefined
  Object.assign(source, {
    name: finalName,
    size: total,
    capturing: { received: 0, total },
    resolved: /^https?:/i.test(itemUrl) ? { url: itemUrl, hostsSession: true, via: hostLabel, at: Date.now() } : undefined
  })
  // `resume` lets Scout continue this file itself if Scout closes first. It belongs to one part at a time.
  const resume = !jobs.has(target.id) && (!target.resume || target.resume.part === partIndex)
    ? { part: partIndex, name: finalName, total }
    : target.resume
  update(target, {
    status: 'downloading',
    part: partIndex + 1,
    ...(target.parts === 1 ? { partReceived: 0, partTotal: total, total } : { total: setTotal(target) }),
    resume,
    speed: 0,
    stage: undefined,
    notice: undefined,
    error: undefined,
    finishedAt: undefined
  }, true)

  let items = browserItems.get(target.id)
  if (!items) browserItems.set(target.id, (items = new Map()))
  items.set(partIndex, item)
  let sample = { at: Date.now(), bytes: liveReceived(target) }

  // Parts the browser does not need, such as a supported host's, download alongside.
  if (nextFetchable(target) >= 0) void run(target)

  item.on('updated', () => {
    const received = item.getReceivedBytes()
    const size = item.getTotalBytes() || undefined
    source.capturing = { received, total: size }
    const now = Date.now()
    const live = liveReceived(target)
    const all = [...(browserItems.get(target.id)?.values() ?? [])]
    const paused = !jobs.has(target.id) && all.every((other) => other.isPaused() || other.getState() === 'interrupted')
    const patch: Partial<DownloadEntry> = {
      status: paused ? 'paused' : 'downloading',
      ...(paused && target.status !== 'paused' ? { pausedAt: now } : {}),
      received: live,
      ...(target.parts === 1 ? { partReceived: received, partTotal: size, total: size } : {})
    }
    if (paused) {
      patch.speed = 0
    } else if (now - sample.at >= 700) {
      const rate = Math.max(0, ((live - sample.bytes) * 1000) / (now - sample.at))
      patch.speed = target.speed ? target.speed * 0.6 + rate * 0.4 : rate
      sample = { at: now, bytes: live }
    }
    update(target, patch)
  })

  item.once('done', async (_event, state) => {
    browserItems.get(target.id)?.delete(partIndex)
    if (!browserItems.get(target.id)?.size) browserItems.delete(target.id)
    source.capturing = undefined
    const listed = entries.includes(target) && !cancelling.has(target.id) && target.status !== 'cancelled'
    if (state !== 'completed' || !listed) {
      await rm(tempPath, { force: true }).catch(() => undefined)
      if (target.resume?.part === partIndex) target.resume = undefined
      if (!listed) return
      if (state === 'cancelled' && target.parts === 1) {
        // The one file of a single download was stopped: the download is over.
        await discard(target)
        update(target, { status: 'cancelled', speed: 0, retry: undefined, stage: undefined, finishedAt: Date.now() }, true)
        return
      }
      const message = target.parts > 1
        ? `Part ${partIndex + 1} stopped in the browser. Download it there again.`
        : 'The download was interrupted in the browser.'
      if (capturing(target) || jobs.has(target.id)) {
        update(target, { notice: message, received: liveReceived(target) }, true)
      } else if (target.parts > 1) {
        browserReasons.set(target.id, { reason: `${partIndex + 1}: stopped in the browser`, where: 'in-app' })
        // The captured link is kept, so Scout tries it directly before asking for the browser again.
        continueEntry(target)
      } else {
        update(target, {
          status: 'failed', speed: 0, resume: undefined, retry: undefined, stage: undefined, error: message, finishedAt: Date.now()
        }, true)
        announce('failed', target)
      }
      return
    }
    try {
      const finalPath = inside(dir, finalName)
      await rename(tempPath, finalPath)
      const fileSize = (await stat(finalPath)).size
      source.size = fileSize
      markDone(target, partIndex, target.partsFolder ? `${target.partsFolder}/${finalName}` : finalName)
      const doneBytes = (target.doneBytes ?? 0) + fileSize
      target.doneBytes = doneBytes
      update(target, {
        received: liveReceived(target),
        total: target.parts === 1 ? doneBytes : setTotal(target),
        ...(target.parts === 1 ? { partReceived: fileSize, partTotal: fileSize } : {}),
        resume: target.resume?.part === partIndex ? undefined : target.resume,
        speed: capturing(target) || jobs.has(target.id) ? target.speed : 0,
        stage: undefined,
        notice: undefined
      }, true)
      continueEntry(target)
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined)
      const message = !existsSync(tempPath) || looksBlocked(error) ? downloadBlockedMessage(finalName) : (error as Error).message
      if (capturing(target) || jobs.has(target.id)) {
        update(target, { notice: `Part ${partIndex + 1}: ${message}` }, true)
        return
      }
      update(target, { status: 'failed', speed: 0, error: message, finishedAt: Date.now() }, true)
      announce('failed', target)
    }
  })
}

/** A placed file that never started: free its part again. */
function releaseCapture(entryId: string, partIndex: number): void {
  const entry = entries.find((item) => item.id === entryId)
  const source = entry?.sources[partIndex]
  if (!entry || !source?.capturing) return
  source.capturing = undefined
  if (!entry.files.length && !capturing(entry) && !jobs.has(entry.id) && entry.status === 'downloading') {
    entries = entries.filter((item) => item !== entry)
    if (entry.partsFolder) void rmdir(inside(entry.root, entry.partsFolder)).catch(() => undefined)
  }
  changed(true)
}

setBrowserCaptureHandler({ place: placeCapture, attach: attachBrowserDownload, release: releaseCapture })

/** Deletes the archives Scout downloaded for this entry, every part included. */
async function deleteArchives(entry: DownloadEntry): Promise<void> {
  const archives = archiveFiles(entry.files)
  const kept: string[] = []
  for (const file of archives) {
    try {
      await rm(inside(entry.root, file))
    } catch {
      kept.push(file)
    }
  }
  if (entry.partsFolder && !kept.length) await rmdir(inside(entry.root, entry.partsFolder)).catch(() => undefined)
  update(entry, {
    archivesDeleted: kept.length === 0,
    notice: kept.length ? `Could not delete ${kept.join(', ')}.` : entry.notice
  }, true)
}

/** Cancel: remove the partial file and any parts or folder this entry wrote. */
async function discard(entry: DownloadEntry, extractTo?: string): Promise<void> {
  const partial = await partialPath(entry)
  if (partial) await rm(partial, { force: true }).catch(() => undefined)
  if (extractTo || entry.extractingFolder) {
    await rm(extractTo ?? inside(entry.root, entry.extractingFolder!), { recursive: true, force: true }).catch(() => undefined)
  }
  if (!entry.folder) {
    for (const file of entry.files) await rm(inside(entry.root, file), { force: true }).catch(() => undefined)
    entry.files = []
    for (const source of entry.sources) Object.assign(source, { file: undefined, capturing: undefined })
    if (entry.partsFolder) await rmdir(inside(entry.root, entry.partsFolder)).catch(() => undefined)
  }
  update(entry, { resume: undefined, extractingFolder: undefined, partReceived: undefined })
}

/** Stops whatever runs for an entry: its browser files and its own downloader. Resolves once they stopped. */
async function stopAll(entry: DownloadEntry): Promise<boolean> {
  const items = [...(browserItems.get(entry.id)?.values() ?? [])]
  const job = jobs.get(entry.id)
  if (!items.length && !job) return false
  cancelling.add(entry.id)
  try {
    for (const item of items) item.cancel()
    job?.abort('cancel')
    // Give both a moment to let go of their files.
    for (let waited = 0; (jobs.has(entry.id) || browserItems.has(entry.id)) && waited < 3000; waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  } finally {
    cancelling.delete(entry.id)
  }
  return true
}

export async function cancelDownload(id: string): Promise<void> {
  const entry = find(id)
  const ran = await stopAll(entry)
  // A job cancelled on its own cleans up after itself. Browser parts and idle entries do not.
  if (ran && entry.status === 'cancelled') return
  if (ran || entry.status === 'paused' || entry.status === 'failed' || entry.status === 'browser') {
    await discard(entry)
    update(entry, { status: 'cancelled', speed: 0, retry: undefined, stage: undefined, finishedAt: Date.now(), notice: undefined, error: undefined }, true)
  }
}

export function pauseDownload(id: string): void {
  const entry = find(id)
  if (entry.status !== 'downloading' && entry.status !== 'queued') throw new Error('Only a running download can be paused.')
  for (const item of browserItems.get(entry.id)?.values() ?? []) {
    if (!item.isPaused()) item.pause()
  }
  const job = jobs.get(entry.id)
  if (job) job.abort('pause')
  else update(entry, { status: 'paused', pausedAt: Date.now(), speed: 0 }, true)
}

export function resumeDownload(id: string): void {
  const entry = find(id)
  const items = [...(browserItems.get(entry.id)?.values() ?? [])]
  if (items.length) {
    for (const item of items) {
      if (!item.isPaused()) continue
      if (!item.canResume()) throw new Error('This browser download can no longer be resumed.')
      item.resume()
    }
    update(entry, { status: 'downloading', speed: 0, error: undefined }, true)
    if (nextFetchable(entry) >= 0) void run(entry)
    return
  }
  if (jobs.has(entry.id)) return
  if (entry.status !== 'paused' && entry.status !== 'failed') throw new Error('This download cannot be resumed.')
  if (!existsSync(partDir(entry))) throw new Error('The download folder is gone.')
  update(entry, { status: 'downloading', error: undefined, notice: undefined, finishedAt: undefined, speed: 0 }, true)
  void run(entry)
}

export async function removeDownload(id: string): Promise<void> {
  const entry = find(id)
  if (!(await stopAll(entry)) && (entry.status === 'paused' || entry.status === 'failed')) {
    // A leftover partial file is useless once the entry is gone.
    const partial = await partialPath(entry)
    if (partial) await rm(partial, { force: true }).catch(() => undefined)
  }
  entries = entries.filter((item) => item !== entry)
  changed(true)
}

/** Reveals the extracted folder or downloaded file in Explorer. Never opens it. */
export function revealDownload(id: string): void {
  const entry = find(id)
  const candidates = [
    entry.folder && inside(entry.root, entry.folder),
    ...entry.files.map((file) => inside(entry.root, file)),
    entry.root
  ].filter((path): path is string => !!path)
  const target = candidates.find((path) => existsSync(path))
  if (!target) throw new Error('The file was moved or deleted.')
  shell.showItemInFolder(target)
}

function extractedFolder(entry: DownloadEntry): string {
  if (RUNNING.has(entry.status)) throw new Error('Wait for the download to finish.')
  if (!entry.folder) throw new Error('Only extracted downloads can be patched.')
  const folder = inside(entry.root, entry.folder)
  if (!existsSync(folder)) throw new Error('The folder was moved or deleted.')
  return folder
}

export async function applyToDownload(id: string): Promise<DownloadEntry> {
  const entry = find(id)
  const folder = extractedFolder(entry)
  if (entry.emulator?.state === 'applied') throw new Error('The emulator is already applied. Restore the original files first.')
  update(entry, { status: 'patching' })
  try {
    update(entry, { emulator: await applyEmulator(folder, entry.appId) })
  } finally {
    update(entry, { status: 'finished' }, true)
    addFromDownload(entry)
  }
  return entry
}

export async function restoreDownload(id: string): Promise<DownloadEntry> {
  const entry = find(id)
  const folder = extractedFolder(entry)
  if (entry.emulator?.state !== 'applied') throw new Error('Nothing to restore.')
  update(entry, { status: 'patching' })
  try {
    update(entry, { emulator: await restoreEmulator(folder, entry.emulator.files) })
  } finally {
    update(entry, { status: 'finished' }, true)
    addFromDownload(entry)
  }
  return entry
}

export async function chooseDownloadFolder(win: BrowserWindow | undefined): Promise<string | undefined> {
  const options: Electron.OpenDialogOptions = {
    title: 'Download folder',
    defaultPath: getSettings().downloadFolder || app.getPath('downloads'),
    properties: ['openDirectory', 'createDirectory']
  }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  const folder = result.canceled ? undefined : result.filePaths[0]
  if (!folder) return
  await checkedFolder(folder)
  updateSettings({ downloadFolder: folder })
  return folder
}
