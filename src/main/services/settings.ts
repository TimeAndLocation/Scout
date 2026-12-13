import { app } from 'electron'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { DEFAULT_SETTINGS, type Settings } from '@shared/types'

type Listener = (settings: Settings, previous: Settings) => void

let current: Settings = { ...DEFAULT_SETTINGS }
const listeners = new Set<Listener>()

function filePath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(readFileSync(filePath(), 'utf8')) as Partial<Settings>
    current = { ...DEFAULT_SETTINGS, ...raw }
  } catch {
    current = { ...DEFAULT_SETTINGS }
  }
  return current
}

export function getSettings(): Settings {
  return current
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const previous = current
  current = { ...current, ...patch }
  try {
    mkdirSync(dirname(filePath()), { recursive: true })
    writeFileSync(filePath(), JSON.stringify(current, null, 2))
  } catch (err) {
    console.error('[settings] failed to persist', err)
  }
  for (const listener of listeners) listener(current, previous)
  return current
}

export function onSettingsChange(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
