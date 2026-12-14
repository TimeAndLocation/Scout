import type { AvailabilityResult, AvailabilitySummary } from './types'

/**
 * What the Store needs to know about a finished check. Errors, sign-in
 * prompts and checks without a Steam app id are not worth remembering.
 */
export function summarizeCheck(result: AvailabilityResult, appId: number | undefined): AvailabilitySummary | undefined {
  const id = appId ?? result.topic?.appId
  if (!id || !Number.isSafeInteger(id) || id <= 0) return undefined
  if (result.status !== 'found' && result.status !== 'not-found') return undefined
  const builds = result.status === 'found' ? result.builds.length : 0
  return {
    appId: id,
    status: builds > 0 ? 'found' : 'not-found',
    builds,
    hasLatest: result.builds.some((build) => build.match?.status === 'latest' || build.match?.status === 'likely-latest'),
    mock: result.mock,
    checkedAt: result.checkedAt
  }
}

/** Keeps the newest `max` summaries, one per app and provider kind (sample or live). */
export function pruneSummaries(entries: AvailabilitySummary[], max: number): AvailabilitySummary[] {
  const byApp = new Map<string, AvailabilitySummary>()
  for (const entry of entries) {
    const key = `${entry.mock ? 'm' : 'r'}${entry.appId}`
    const prev = byApp.get(key)
    if (!prev || prev.checkedAt <= entry.checkedAt) byApp.set(key, entry)
  }
  return [...byApp.values()].sort((a, b) => b.checkedAt - a.checkedAt).slice(0, max)
}
