import { useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { DownloadEntry, TorrentClient } from '@shared/types'
import { api } from './api'

// One shared copy of the Downloads list, kept current by main-process pushes.

let entries: DownloadEntry[] = []
let loaded = false
const listeners = new Set<() => void>()

function emit(next: DownloadEntry[]): void {
  entries = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!loaded) {
    loaded = true
    api.downloads.onChanged((next) => emit([...next]))
    void api.downloads.list().then((next) => emit([...next]))
  }
  return () => listeners.delete(listener)
}

export function useDownloads(): DownloadEntry[] {
  return useSyncExternalStore(subscribe, () => entries)
}

export const ACTIVE_STATUSES: ReadonlyArray<DownloadEntry['status']> = ['queued', 'downloading', 'extracting', 'patching']

/** A job is running for this entry right now. */
export function isActive(entry: DownloadEntry): boolean {
  return ACTIVE_STATUSES.includes(entry.status)
}

/** Running, or paused and waiting for Resume. */
export function isUnfinished(entry: DownloadEntry): boolean {
  return isActive(entry) || entry.status === 'paused'
}

/** Paused, or failed with parts still to fetch. */
export function canResume(entry: DownloadEntry): boolean {
  return entry.status === 'paused' || (entry.status === 'failed' && entry.files.length < (entry.sources?.length ?? entry.parts))
}

export function useTorrentClients(): TorrentClient[] {
  return useQuery({ queryKey: ['torrent-clients'], queryFn: () => api.torrent.clients(), staleTime: 5 * 60_000 }).data ?? []
}

const units = ['B', 'KB', 'MB', 'GB', 'TB']

export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return ''
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

/** 0 to 1 across all parts, or undefined when the size is unknown. */
export function progressOf(entry: DownloadEntry): number | undefined {
  if (entry.status === 'extracting') return (entry.extractPercent ?? 0) / 100
  if (entry.status !== 'downloading' && entry.status !== 'paused') return entry.status === 'finished' ? 1 : undefined
  // Bytes are the truth whenever the full size is known, so the bar, the
  // percentage and "31.2 GB of 52.8 GB" always agree.
  if (entry.total) return Math.min(1, entry.received / entry.total)
  if (entry.parts > 1) {
    // Parts can finish out of order when some come from Scout's browser, so add each one up.
    const sources = entry.sources ?? []
    let done = 0
    sources.forEach((source, index) => {
      if (source.file) done += 1
      else if (source.capturing?.total) done += Math.min(1, source.capturing.received / source.capturing.total)
      else if (index === entry.part - 1 && entry.partTotal) done += Math.min(1, (entry.partReceived ?? 0) / entry.partTotal)
    })
    return Math.min(1, done / entry.parts)
  }
  return undefined
}

/** How many parts of a set are on disk. */
export function partsDone(entry: DownloadEntry): number {
  return (entry.sources ?? []).filter((source) => source.file).length || entry.files.length
}

/** "31.2 of 52.8 GB" when both share a unit, else "820 MB of 1.2 GB". */
export function formatBytePair(done: number, total: number): string {
  const a = formatBytes(done)
  const b = formatBytes(total)
  const unitA = a.split(' ')[1]
  const unitB = b.split(' ')[1]
  return unitA === unitB ? `${a.split(' ')[0]} of ${b}` : `${a} of ${b}`
}

/** "28 min left", "3 h 10 min left", or undefined while the rate is unknown. */
export function formatEta(entry: DownloadEntry): string | undefined {
  if (entry.status !== 'downloading' || !entry.total || entry.speed <= 0) return undefined
  const seconds = (entry.total - entry.received) / entry.speed
  if (!Number.isFinite(seconds) || seconds < 0) return undefined
  if (seconds < 60) return 'Under a minute left'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min left`
  const hours = Math.floor(minutes / 60)
  return `${hours} h ${minutes % 60} min left`
}
