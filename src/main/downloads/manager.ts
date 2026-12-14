import { app, BrowserWindow, dialog, shell } from 'electron'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, rename, rm, rmdir, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { archiveFiles, findPasswords, isCleanSteamFiles, mirrorParts, passwordsToTry, volumesToOpen } from '@shared/downloads'
import { supportedHost } from '@shared/hosts'
import { IPC } from '@shared/ipc'
import type { DownloadEntry, DownloadLink, DownloadRequest, DownloadSource, InAppBrowserState, LinkKind } from '@shared/types'
import { getSettings, updateSettings } from '../services/settings'
import { downloadBlockedMessage, looksBlocked } from './antivirus'
import { extract, NeedsSevenZip } from './archive'
import { applyEmulator, restoreEmulator } from './emulator'
import { needsResolving, ResolveError, resolveSource, type LinkedFile, type ResolvedFile, type SourceOutcome } from './hosts'
import {
  currentBrowserDownloadInfo,
  getBrowserState,
  openInAppBrowser,
  setBrowserCaptureHandler,
  type BrowserCaptureContext,
  type CapturedBrowserDownload
} from './inAppBrowser'
import { MAX_RETRIES, retryDelay } from './resume'
import { checkedFolder, inside, safeName, webUrl } from './safety'
import { HttpError, RetryableError, transfer } from './transfer'
import { verifyFile } from './verify'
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

interface BrowserTransferControl {
  pause(): void
  resume(): void
  cancel(): void
}

let entries: DownloadEntry[] = []
const jobs = new Map<string, AbortController>()
const browserControls = new Map<string, BrowserTransferControl>()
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
  const context: BrowserCaptureContext = {
    game: text(request.game, 200) ?? 'Unknown game',
    version: text(request.version, 120) ?? 'Unknown version',
    appId,
    flavor: text(request.flavor, 80),
    passwords: postPasswords(request, [chosen.note]),
    sourceUrl: url,
    root,
    dir: root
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

/** Gives up on part `index` and opens its link in Scout's browser, keeping any finished parts. */
async function browserFallback(entry: DownloadEntry, index: number, reason: string): Promise<'page'> {
  const partial = await partialPath(entry)
  if (partial) await rm(partial, { force: true }).catch(() => undefined)
  const dir = partDir(entry)
  const where = await openFallbackBrowser(entry.sources[index].url, {
    game: entry.game,
    version: entry.version,
    appId: entry.appId,
    flavor: entry.flavor,
    passwords: entry.postPasswords ?? (entry.postPassword ? [entry.postPassword] : undefined),
    entryId: entry.id,
    partIndex: index,
    reason,
    sourceUrl: entry.sourceUrl,
    root: entry.root,
    dir,
    partsFolder: entry.partsFolder
  })
  if (where === 'external' && entry.partsFolder && !entry.files.length) {
    await rmdir(inside(entry.root, entry.partsFolder)).catch(() => undefined)
    entry.partsFolder = undefined
  }
  const prefix = entry.parts > 1 ? `Part ${index + 1}: ` : ''
  const kept = entry.parts > 1 && entry.files.length ? ' Parts already downloaded are kept.' : ''
  const action = where === 'in-app'
    ? 'Scout opened it in the built-in browser. Click download there to continue.'
    : 'Scout opened the link in your browser.'
  update(entry, {
    status: 'browser', stage: undefined, speed: 0, resume: undefined, retry: undefined, finishedAt: Date.now(),
    notice: `${prefix}${reason.replace(/\.?$/, '.')} ${action}${kept}`
  }, true)
  announce('browser', entry)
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
          // A retry that got through clears the network error. A restart reason, set just before, stays.
          update(entry, {
            resume: { ...state, part: index }, retry: undefined, notice: entry.retry ? undefined : entry.notice, stage: undefined,
            partTotal: state.total, partReceived: offset, received: (entry.doneBytes ?? 0) + offset
          }, true)
        },
        restarted: (reason) => update(entry, { notice: `Started this part again. ${reason}` }),
        progress: (received, size) => {
          const now = Date.now()
          const base = entry.doneBytes ?? 0
          const patch: Partial<DownloadEntry> = {
            partReceived: received, partTotal: size, received: base + received,
            total: entry.parts === 1 ? size : entry.total
          }
          if (now - sample.at >= 700) {
            const rate = Math.max(0, ((base + received - sample.bytes) * 1000) / (now - sample.at))
            patch.speed = entry.speed ? entry.speed * 0.6 + rate * 0.4 : rate
            sample = { at: now, bytes: base + received }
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
      const doneBytes = (entry.doneBytes ?? 0) + (result.size || (await stat(result.path)).size)
      const file = entry.partsFolder ? `${entry.partsFolder}/${result.name}` : result.name
      update(entry, { files: [...entry.files, file], resume: undefined, doneBytes, received: doneBytes, retry: undefined, stage: undefined, verified }, true)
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
  const controller = new AbortController()
  const { signal } = controller
  jobs.set(entry.id, controller)
  let extractTo: string | undefined
  try {
    if (entry.files.length < entry.sources.length) {
      await takeSlot(entry, signal)
      try {
        for (let index = entry.files.length; index < entry.sources.length; index++) {
          update(entry, { status: 'downloading', part: index + 1, partReceived: entry.resume?.part === index ? entry.partReceived : 0, partTotal: undefined })
          const outcome = await downloadPart(entry, index, signal)
          if (outcome === 'page') return
          // The link held several files. Download the first of them next.
          if (outcome === 'expanded') index--
        }
      } finally {
        releaseSlot(entry)
      }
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

/** Tracks an Electron DownloadItem captured from Scout's in-app browser through download, extract, emulator and library. */
function attachBrowserDownload(capture: CapturedBrowserDownload): string {
  const { item, tempPath, finalName, dir, context } = capture
  const itemUrl = item.getURL() || context.sourceUrl
  let hostLabel = 'in-app browser'
  try {
    const parsed = new URL(itemUrl)
    if (parsed.hostname) hostLabel = `${parsed.hostname.replace(/^www\./, '')} (browser)`
    else hostLabel = `${new URL(context.sourceUrl).hostname.replace(/^www\./, '')} (browser)`
  } catch {
    /* keep default label */
  }

  const resolvedTargetEntry = /^https?:/i.test(itemUrl)
    ? { url: itemUrl, hostsSession: true, via: hostLabel, at: Date.now() }
    : undefined
  let entry = context.entryId ? entries.find((candidate) => candidate.id === context.entryId) : undefined
  const totalBytes = item.getTotalBytes() || undefined

  if (entry) {
    const partIndex = context.partIndex ?? entry.files.length
    if (entry.sources[partIndex]) {
      entry.sources[partIndex] = {
        ...entry.sources[partIndex],
        name: finalName,
        size: totalBytes,
        resolved: resolvedTargetEntry
      }
    }
    update(entry, {
      status: 'downloading',
      part: partIndex + 1,
      partReceived: 0,
      partTotal: totalBytes,
      total: entry.parts === 1 ? totalBytes : entry.total,
      resume: { part: partIndex, name: finalName, total: totalBytes },
      speed: 0,
      stage: undefined,
      notice: undefined,
      error: undefined,
      finishedAt: undefined
    }, true)
  } else {
    entry = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      game: context.game,
      version: context.version,
      partsFolder: context.partsFolder,
      appId: context.appId,
      flavor: context.flavor,
      sourceUrl: context.sourceUrl,
      sources: [{
        url: context.sourceUrl,
        name: finalName,
        size: totalBytes,
        resolved: resolvedTargetEntry
      }],
      postPasswords: context.passwords,
      createdAt: Date.now(),
      status: 'downloading',
      received: 0,
      total: totalBytes,
      doneBytes: 0,
      resume: { part: 0, name: finalName, total: totalBytes },
      speed: 0,
      part: 1,
      parts: 1,
      partReceived: 0,
      partTotal: totalBytes,
      root: context.root,
      files: []
    }
    entries.unshift(entry)
    if (entries.length > MAX_ENTRIES) entries = entries.filter((candidate, idx) => idx < MAX_ENTRIES || RUNNING.has(candidate.status))
    changed(true)
  }

  const target = entry
  let sample = { at: Date.now(), bytes: target.doneBytes ?? 0 }

  browserControls.set(target.id, {
    pause: () => {
      if (!item.isPaused()) item.pause()
      update(target, { status: 'paused', pausedAt: Date.now(), speed: 0 }, true)
    },
    resume: () => {
      if (!item.canResume()) throw new Error('This browser download can no longer be resumed.')
      item.resume()
      sample = { at: Date.now(), bytes: (target.doneBytes ?? 0) + item.getReceivedBytes() }
      update(target, { status: 'downloading', speed: 0, error: undefined }, true)
    },
    cancel: () => {
      item.cancel()
    }
  })

  item.on('updated', (_event, itemState) => {
    const base = target.doneBytes ?? 0
    const received = item.getReceivedBytes()
    const total = item.getTotalBytes() || undefined
    const now = Date.now()
    const paused = item.isPaused() || itemState === 'interrupted'
    const patch: Partial<DownloadEntry> = {
      status: paused ? 'paused' : 'downloading',
      ...(paused && target.status !== 'paused' ? { pausedAt: now } : {}),
      partReceived: received,
      partTotal: total,
      received: base + received,
      total: target.parts === 1 ? total : target.total
    }
    if (paused) {
      patch.speed = 0
    } else if (now - sample.at >= 700) {
      const rate = Math.max(0, ((base + received - sample.bytes) * 1000) / (now - sample.at))
      patch.speed = target.speed ? target.speed * 0.6 + rate * 0.4 : rate
      sample = { at: now, bytes: base + received }
    }
    update(target, patch)
  })

  item.once('done', async (_event, state) => {
    browserControls.delete(target.id)
    const stillListed = entries.includes(target)
    if (state === 'completed') {
      if (!stillListed) {
        await rm(tempPath, { force: true }).catch(() => undefined)
        return
      }
      try {
        const finalPath = inside(dir, finalName)
        await rename(tempPath, finalPath)
        const fileSize = (await stat(finalPath)).size
        const doneBytes = (target.doneBytes ?? 0) + fileSize
        const relFile = target.partsFolder ? `${target.partsFolder}/${finalName}` : finalName
        update(target, {
          files: [...target.files, relFile],
          doneBytes,
          received: doneBytes,
          total: target.parts === 1 ? doneBytes : target.total,
          partReceived: fileSize,
          partTotal: fileSize,
          speed: 0,
          resume: undefined,
          stage: undefined,
          notice: undefined
        }, true)
        void run(target)
      } catch (error) {
        await rm(tempPath, { force: true }).catch(() => undefined)
        const message = !existsSync(tempPath) || looksBlocked(error) ? downloadBlockedMessage(finalName) : (error as Error).message
        update(target, { status: 'failed', speed: 0, error: message, finishedAt: Date.now() }, true)
        announce('failed', target)
      }
    } else if (state === 'cancelled') {
      await rm(tempPath, { force: true }).catch(() => undefined)
      if (stillListed) {
        await discard(target)
        update(target, { status: 'cancelled', speed: 0, retry: undefined, stage: undefined, finishedAt: Date.now() }, true)
      }
    } else {
      await rm(tempPath, { force: true }).catch(() => undefined)
      if (stillListed) {
        update(target, {
          status: 'failed', speed: 0, resume: undefined, retry: undefined, stage: undefined,
          error: 'The download was interrupted in the browser.', finishedAt: Date.now()
        }, true)
        announce('failed', target)
      }
    }
  })

  return target.id
}

setBrowserCaptureHandler(attachBrowserDownload)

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
    if (entry.partsFolder) await rmdir(inside(entry.root, entry.partsFolder)).catch(() => undefined)
  }
  update(entry, { resume: undefined, extractingFolder: undefined, partReceived: undefined })
}

export async function cancelDownload(id: string): Promise<void> {
  const entry = find(id)
  const control = browserControls.get(entry.id)
  if (control) return control.cancel()
  const job = jobs.get(entry.id)
  if (job) return job.abort('cancel')
  if (entry.status === 'paused' || entry.status === 'failed') {
    await discard(entry)
    update(entry, { status: 'cancelled', speed: 0, finishedAt: Date.now(), notice: undefined, error: undefined }, true)
  }
}

export function pauseDownload(id: string): void {
  const entry = find(id)
  if (entry.status !== 'downloading' && entry.status !== 'queued') throw new Error('Only a running download can be paused.')
  const control = browserControls.get(entry.id)
  if (control) return control.pause()
  jobs.get(entry.id)?.abort('pause')
}

export function resumeDownload(id: string): void {
  const entry = find(id)
  const control = browserControls.get(entry.id)
  if (control) return control.resume()
  if (jobs.has(entry.id)) return
  if (entry.status !== 'paused' && entry.status !== 'failed') throw new Error('This download cannot be resumed.')
  if (!existsSync(partDir(entry))) throw new Error('The download folder is gone.')
  update(entry, { status: 'downloading', error: undefined, notice: undefined, finishedAt: undefined, speed: 0 }, true)
  void run(entry)
}

export async function removeDownload(id: string): Promise<void> {
  const entry = find(id)
  const control = browserControls.get(entry.id)
  if (control) {
    control.cancel()
    await new Promise((resolve) => setTimeout(resolve, 300))
  } else {
    const job = jobs.get(entry.id)
    if (job) {
      job.abort('cancel')
      await new Promise((resolve) => setTimeout(resolve, 300))
    } else if (entry.status === 'paused' || entry.status === 'failed') {
      // A leftover partial file is useless once the entry is gone.
      const partial = await partialPath(entry)
      if (partial) await rm(partial, { force: true }).catch(() => undefined)
    }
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
