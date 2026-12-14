import type { WebContents } from 'electron'
import { skipUploaders } from '@shared/availability'
import { AppError, IPC } from '@shared/ipc'
import type { AvailabilityProgress, AvailabilityResult, ForumTopic, SteamBuildInfo } from '@shared/types'
import { getSettings } from '../services/settings'
import { getBuildInfo } from '../services/steam/buildInfo'
import { csrinProvider } from './csrin/provider'
import { mockProvider } from './mock'
import type { AvailabilityProvider, GameRef, ProviderContext, ProviderResult, TopicRef } from './provider'
import { annotateBuilds } from './versionMatch'
import { recordCheck } from './checkIndex'

/**
 * Orchestrates availability checks: picks the provider, wires progress events
 * and cancellation, fetches Steam reference data in parallel, and cross-checks
 * every build against Steam.
 */

const running = new Map<string, AbortController>()

function provider(): AvailabilityProvider {
  return getSettings().useMockAvailability ? mockProvider : csrinProvider
}

function sendProgress(sender: WebContents | undefined, payload: AvailabilityProgress): void {
  if (sender && !sender.isDestroyed()) {
    sender.send(IPC.availabilityProgress, payload)
  }
}

function makeContext(
  requestId: string,
  sender: WebContents | undefined,
  controller: AbortController,
  onPartial?: (result: ProviderResult, stage: string, detail?: string, progress?: number) => void
): ProviderContext {
  return {
    signal: controller.signal,
    report(stage, detail, progress) {
      sendProgress(sender, { requestId, stage, detail, progress })
    },
    emitPartial: onPartial
  }
}

async function run(
  requestId: string,
  sender: WebContents | undefined,
  appIdHint: number | undefined,
  task: (p: AvailabilityProvider, ctx: ProviderContext) => Promise<ProviderResult>
): Promise<AvailabilityResult> {
  const p = provider()
  const controller = new AbortController()
  running.get(requestId)?.abort()
  running.set(requestId, controller)
  const base = { provider: p.id, mock: p.mock, otherTopics: [], builds: [] }
  // Read once per check. With badges off, builds from sample data or the disk
  // cache are marked the same way as freshly parsed ones.
  const uploaderBadges = getSettings().uploaderBadges

  // Start Steam build-info lookup in parallel as soon as appId is known.
  let buildInfoAppId: number | undefined
  let buildInfoPromise: Promise<SteamBuildInfo | undefined> | undefined
  let resolvedBuildInfo: SteamBuildInfo | undefined
  let buildInfoSettled = false
  let finished = false
  let lastPartial: { result: ProviderResult; stage: string; detail?: string; progress?: number } | undefined

  const formatResult = (result: ProviderResult, info?: SteamBuildInfo): AvailabilityResult => ({
    ...base,
    ...result,
    builds: annotateBuilds(uploaderBadges ? result.builds : skipUploaders(result.builds), info),
    buildInfo: info,
    checkedAt: Date.now()
  })

  const ensureBuildInfo = (appId?: number): Promise<SteamBuildInfo | undefined> | undefined => {
    if (!appId) return undefined
    if (buildInfoPromise && buildInfoAppId === appId) return buildInfoPromise
    buildInfoAppId = appId
    buildInfoSettled = false
    resolvedBuildInfo = undefined
    const promise = getBuildInfo(appId)
      .catch(() => undefined)
      .then((info) => {
        if (buildInfoAppId !== appId) return info
        resolvedBuildInfo = info
        buildInfoSettled = true
        if (!finished && !controller.signal.aborted && lastPartial && info) {
          sendProgress(sender, {
            requestId,
            stage: lastPartial.stage,
            detail: lastPartial.detail,
            progress: lastPartial.progress,
            partial: formatResult(lastPartial.result, info)
          })
        }
        return info
      })
    buildInfoPromise = promise
    return promise
  }

  if (appIdHint) void ensureBuildInfo(appIdHint)

  const ctx = makeContext(requestId, sender, controller, (partialResult, stage, detail, progress) => {
    if (finished || controller.signal.aborted) return
    lastPartial = { result: partialResult, stage, detail, progress }
    const appId = appIdHint ?? partialResult.topic?.appId
    if (appId && partialResult.builds.length) void ensureBuildInfo(appId)
    sendProgress(sender, {
      requestId,
      stage,
      detail,
      progress,
      partial: formatResult(partialResult, resolvedBuildInfo)
    })
  })

  try {
    const result = await task(p, ctx)
    controller.signal.throwIfAborted()
    const appId = appIdHint ?? result.topic?.appId
    let buildInfo: SteamBuildInfo | undefined
    if (appId && result.builds.length) {
      const pending = ensureBuildInfo(appId)
      if (!buildInfoSettled) ctx.report('Comparing with Steam builds')
      buildInfo = await pending
      controller.signal.throwIfAborted()
    }
    const final = formatResult(result, buildInfo)
    recordCheck(final, appId)
    return final
  } catch (err) {
    const e = err instanceof AppError ? err : new AppError('UNKNOWN', (err as Error).message)
    if (e.code === 'CANCELLED' || controller.signal.aborted) throw new AppError('CANCELLED', 'Check cancelled')
    if (e.code === 'LOGIN_REQUIRED') {
      return { ...base, status: 'login-required', message: e.message, checkedAt: Date.now() }
    }
    console.error('[availability]', e)
    return { ...base, status: 'error', message: e.message, checkedAt: Date.now() }
  } finally {
    finished = true
    if (running.get(requestId) === controller) running.delete(requestId)
  }
}

export function checkGame(requestId: string, game: GameRef, sender?: WebContents): Promise<AvailabilityResult> {
  return run(requestId, sender, game.appId, (p, ctx) => p.checkGame(game, ctx))
}

export function checkTopic(requestId: string, topic: TopicRef, sender?: WebContents): Promise<AvailabilityResult> {
  return run(requestId, sender, topic.appId, (p, ctx) => p.checkTopic(topic, ctx))
}

export async function searchForums(query: string): Promise<ForumTopic[]> {
  const controller = new AbortController()
  return provider().searchForums(query, makeContext('search', undefined, controller))
}

export function cancel(requestId: string): void {
  running.get(requestId)?.abort()
}
