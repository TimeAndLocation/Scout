import { AppError } from '@shared/ipc'
import type { ForumTopic } from '@shared/types'
import type { AvailabilityProvider, GameRef, ProviderContext, ProviderResult, TopicRef } from '../provider'
// The scraper will use these; imported here so the wiring is obvious.
import { CSRIN_FORUM, fetchHtml } from './client'

/**
 * cs.rin.ru availability provider. NOT IMPLEMENTED YET.
 *
 * See docs/HANDOFF-csrin.md for the full brief. Summary of the contract:
 *
 *  searchForums(query)
 *    Run the forum search and map each result row to a ForumTopic.
 *    Throw AppError('LOGIN_REQUIRED', ...) if the forum asks to sign in.
 *
 *  checkGame({ appId, name })
 *    Find the topic for this Steam app (prefer a topic linking to
 *    store.steampowered.com/app/<appId>, fall back to title search), then
 *    behave like checkTopic. Put runner-up topics in `otherTopics`.
 *    Return status 'not-found' with a message when nothing matches.
 *
 *  checkTopic({ url, appId })
 *    Read the topic (all pages if needed), split it into BuildCandidates,
 *    and fill buildId / version / postedAt wherever the post states them.
 *    The service layer cross-checks those against Steam automatically.
 *
 * Call ctx.report('Short stage text') between steps and pass ctx.signal to
 * fetchHtml so Cancel works.
 */

function notImplemented(): never {
  throw new AppError(
    'NOT_IMPLEMENTED',
    'The cs.rin.ru checker is not built yet. Turn on "Use sample data" in Settings to preview the flow.'
  )
}

export const csrinProvider: AvailabilityProvider = {
  id: 'csrin',
  label: 'cs.rin.ru',
  mock: false,

  async searchForums(_query: string, _ctx: ProviderContext): Promise<ForumTopic[]> {
    void CSRIN_FORUM
    void fetchHtml
    notImplemented()
  },

  async checkGame(_game: GameRef, _ctx: ProviderContext): Promise<ProviderResult> {
    notImplemented()
  },

  async checkTopic(_topic: TopicRef, _ctx: ProviderContext): Promise<ProviderResult> {
    notImplemented()
  }
}
