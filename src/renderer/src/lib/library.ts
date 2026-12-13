import { useSyncExternalStore } from 'react'
import type { LibraryGame } from '@shared/types'
import { api } from './api'

// One shared copy of the library, kept current by main-process pushes.

let games: LibraryGame[] = []
let loaded = false
let ready = false
const listeners = new Set<() => void>()

function emit(next: LibraryGame[]): void {
  games = next
  ready = true
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!loaded) {
    loaded = true
    api.library.onChanged((next) => emit([...next]))
    void api.library.list().then((next) => emit([...next]))
  }
  return () => listeners.delete(listener)
}

export function useLibrary(): LibraryGame[] {
  return useSyncExternalStore(subscribe, () => games)
}

/** False until the first list arrived, so an empty library is not shown too early. */
export function useLibraryReady(): boolean {
  return useSyncExternalStore(subscribe, () => ready)
}

/** "45 minutes", "12.4 hours". */
export function formatPlaytime(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  if (minutes < 1) return 'None yet'
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  const hours = ms / 3_600_000
  return `${hours < 10 ? hours.toFixed(1) : Math.round(hours)} hours`
}

/** "Today", "Yesterday", "Dec 3", "Dec 3, 2024". */
export function formatPlayed(at: number | undefined): string {
  if (!at) return 'Never'
  const date = new Date(at)
  const today = new Date()
  const days = Math.round((new Date(today.toDateString()).getTime() - new Date(date.toDateString()).getTime()) / 86_400_000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(date.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) })
}

/** Remembers a small preference in this browser. Storage can be unavailable. */
export function remembered<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const value = localStorage.getItem(key) as T | null
    return value && allowed.includes(value) ? value : fallback
  } catch {
    return fallback
  }
}

export function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* not saved, which is fine */
  }
}
