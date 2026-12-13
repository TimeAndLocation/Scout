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
  if (entry.parts > 1) {
    const part = entry.partTotal ? (entry.partReceived ?? 0) / entry.partTotal : 0
    return (entry.part - 1 + part) / entry.parts
  }
  return entry.total ? entry.received / entry.total : undefined
}
