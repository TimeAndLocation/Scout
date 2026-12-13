import type { AvailabilityResult, ForumTopic } from '@shared/types'

/**
 * Passed to every provider call.
 *  - `signal` aborts when the user presses Cancel; pass it to every fetch.
 *  - `report` streams a short status line to the UI ("Searching forum...").
 */
export interface ProviderContext {
  signal: AbortSignal
  report(stage: string, detail?: string, progress?: number): void
  /** Stream an intermediate result during long multi-page scans so latest builds appear immediately. */
  emitPartial?(result: ProviderResult, stage: string, detail?: string, progress?: number): void
}

/**
 * What a provider returns. The service layer adds provider id, timestamps,
 * Steam build info and per-build version matching on top.
 */
export type ProviderResult = Omit<AvailabilityResult, 'provider' | 'mock' | 'checkedAt' | 'buildInfo'>

export interface GameRef {
  appId: number
  name: string
  /** Maximum topic pages to scan (page 1 plus newest pages). Omit for a full scan. */
  maxPages?: number
}

export interface TopicRef {
  url: string
  /** Title as shown in search results, if the user came from there. */
  title?: string
  /** Known when the topic was opened from a game page or links a store page. */
  appId?: number
  /** Maximum topic pages to scan (page 1 plus newest pages). Omit for a full scan. */
  maxPages?: number
}

export interface AvailabilityProvider {
  readonly id: string
  readonly label: string
  readonly mock: boolean

  /** Manual mode: free-text forum search. Return topics in forum order. */
  searchForums(query: string, ctx: ProviderContext): Promise<ForumTopic[]>

  /** Store mode: find the right topic for a Steam game and read its builds. */
  checkGame(game: GameRef, ctx: ProviderContext): Promise<ProviderResult>

  /** Manual mode: read builds from one specific topic. */
  checkTopic(topic: TopicRef, ctx: ProviderContext): Promise<ProviderResult>
}

export function emptyResult(partial: Partial<ProviderResult> & Pick<ProviderResult, 'status'>): ProviderResult {
  return { otherTopics: [], builds: [], ...partial }
}
