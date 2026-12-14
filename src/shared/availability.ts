import type { AvailabilityResult, AvailabilitySummary, BuildCandidate, BuildUpload } from './types'

/**
 * Removes what Scout read about an upload's poster (name, profile, rank, post
 * count, join date and the trust rating worked out from them). cs.rin.ru's
 * personal privacy rule (3.8) is why this data only lives for the check that
 * read it: anything cached or kept for later goes through here first.
 */
export function clearUploader<T extends BuildUpload>(upload: T): T {
  if (!upload.uploader) return upload
  const { uploader: _uploader, ...rest } = upload
  return { ...rest, uploaderCleared: true } as T
}

export function clearUploaders(builds: BuildCandidate[]): BuildCandidate[] {
  return builds.map((build) => ({ ...clearUploader(build), uploads: build.uploads?.map(clearUploader) }))
}

/** For checks run with uploader badges off: nothing about posters, and say why. */
export function skipUploader<T extends BuildUpload>(upload: T): T {
  const { uploader: _uploader, uploaderCleared: _cleared, ...rest } = upload
  return { ...rest, uploaderSkipped: true } as T
}

export function skipUploaders(builds: BuildCandidate[]): BuildCandidate[] {
  return builds.map((build) => ({ ...skipUploader(build), uploads: build.uploads?.map(skipUploader) }))
}

export function withoutUploaders(result: AvailabilityResult): AvailabilityResult {
  return { ...result, builds: clearUploaders(result.builds) }
}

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
