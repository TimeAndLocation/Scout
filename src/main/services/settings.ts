import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { DEFAULT_SETTINGS, type Settings } from '@shared/types'

type Listener = (settings: Settings, previous: Settings) => void

let current: Settings = { ...DEFAULT_SETTINGS }
const listeners = new Set<Listener>()

function defaultDownloadFolder(): string {
  return join(app.getPath('downloads'), 'Scout')
}

function filePath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

export function loadSettings(): Settings {
  const path = filePath()
  let raw: Partial<Settings> = {}
  try {
    if (existsSync(path)) raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Settings>
    current = { ...DEFAULT_SETTINGS, ...raw }
  } catch {
    current = { ...DEFAULT_SETTINGS }
    current.downloadFolder = defaultDownloadFolder()
    return current
  }
  if (typeof current.downloadFolder !== 'string' || !isAbsolute(current.downloadFolder)) current.downloadFolder = defaultDownloadFolder()
  const marker = join(dirname(path), '.csrin-provider-enabled')
  if (!existsSync(marker)) {
    try {
      mkdirSync(dirname(path), { recursive: true })
      if (raw.useMockAvailability === true) {
        current.useMockAvailability = false
        writeFileSync(path, JSON.stringify({ ...raw, useMockAvailability: false }, null, 2))
      }
      writeFileSync(marker, '')
    } catch (err) {
      console.error('[settings] failed to migrate availability provider', err)
    }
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
