import { app } from 'electron'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pruneSummaries, summarizeCheck } from '@shared/availability'
import type { AvailabilityResult, AvailabilitySummary } from '@shared/types'

/**
 * The outcome of the last finished check per Steam app, saved beside
 * settings.json. The Store reads it to tag capsules; nothing here ever
 * starts a network request.
 */

const MAX_ENTRIES = 1000
let entries: AvailabilitySummary[] | undefined

const filePath = (): string => join(app.getPath('userData'), 'availability-index.json')

function load(): AvailabilitySummary[] {
  if (entries) return entries
  try {
    const raw = JSON.parse(readFileSync(filePath(), 'utf8')) as unknown
    entries = Array.isArray(raw)
      ? (raw as AvailabilitySummary[]).filter(
          (entry) => entry && Number.isSafeInteger(entry.appId) && (entry.status === 'found' || entry.status === 'not-found')
        )
      : []
  } catch {
    entries = []
  }
  return entries
}

export function recordCheck(result: AvailabilityResult, appId: number | undefined): void {
  const summary = summarizeCheck(result, appId)
  if (!summary) return
  entries = pruneSummaries([...load(), summary], MAX_ENTRIES)
  try {
    const path = filePath()
    writeFileSync(`${path}.tmp`, JSON.stringify(entries))
    renameSync(`${path}.tmp`, path)
  } catch (err) {
    console.error('[availability] could not save the check index', err)
  }
}

/** Summaries for the active provider kind, keyed by app id. */
export function cachedChecks(mock: boolean): Record<number, AvailabilitySummary> {
  const out: Record<number, AvailabilitySummary> = {}
  for (const entry of load()) if (entry.mock === mock) out[entry.appId] = entry
  return out
}

export function clearCheckIndex(): void {
  entries = []
  try {
    writeFileSync(filePath(), '[]')
  } catch {
    // Nothing saved yet.
  }
}
