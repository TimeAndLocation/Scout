import type { WebContents } from 'electron'
import { AppError, IPC } from '@shared/ipc'
import type { AvailabilityResult, ForumTopic, SteamBuildInfo } from '@shared/types'
import { getSettings } from '../services/settings'
import { getBuildInfo } from '../services/steam/buildInfo'
import { csrinProvider } from './csrin/provider'
import { mockProvider } from './mock'
import type { AvailabilityProvider, GameRef, ProviderContext, ProviderResult, TopicRef } from './provider'
import { annotateBuilds } from './versionMatch'

/**
 * Orchestrates availability checks: picks the provider, wires progress events
 * and cancellation, then cross-checks every build against Steam.
 * Providers never need to touch IPC or build matching.
 */

const running = new Map<string, AbortController>()

function provider(): AvailabilityProvider {
  return getSettings().useMockAvailability ? mockProvider : csrinProvider
}

function makeContext(requestId: string, sender: WebContents | undefined, controller: AbortController): ProviderContext {
  return {
    signal: controller.signal,
    report(stage, detail) {
      if (sender && !sender.isDestroyed()) {
        sender.send(IPC.availabilityProgress, { requestId, stage, detail })
      }
    }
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
  const ctx = makeContext(requestId, sender, controller)
  const base = { provider: p.id, mock: p.mock, otherTopics: [], builds: [] }

  try {
    const result = await task(p, ctx)
    controller.signal.throwIfAborted()
    const appId = appIdHint ?? result.topic?.appId
    let buildInfo: SteamBuildInfo | undefined
    if (appId && result.builds.length) {
      ctx.report('Comparing with Steam builds')
      buildInfo = await getBuildInfo(appId).catch(() => undefined)
      controller.signal.throwIfAborted()
    }
    return {
      ...base,
      ...result,
      builds: annotateBuilds(result.builds, buildInfo),
      buildInfo,
      checkedAt: Date.now()
    }
  } catch (err) {
    const e = err instanceof AppError ? err : new AppError('UNKNOWN', (err as Error).message)
    if (e.code === 'CANCELLED' || controller.signal.aborted) throw new AppError('CANCELLED', 'Check cancelled')
    if (e.code === 'LOGIN_REQUIRED') {
      return { ...base, status: 'login-required', message: e.message, checkedAt: Date.now() }
    }
    console.error('[availability]', e)
    return { ...base, status: 'error', message: e.message, checkedAt: Date.now() }
  } finally {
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
