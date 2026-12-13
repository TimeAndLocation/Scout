import type { BrowseQuery, SortOption } from '@shared/types'

/** Browse filters live in the URL so Back from a game page restores them. */

export const SORT_LABELS: Record<SortOption, string> = {
  relevance: 'Relevance',
  'top-sellers': 'Top sellers',
  reviews: 'Best reviewed',
  'release-new': 'Newest',
  name: 'Name'
}

export function parseBrowse(params: URLSearchParams): BrowseQuery {
  const term = params.get('q') ?? ''
  const sort = params.get('sort') as SortOption | null
  return {
    term,
    sort: sort && sort in SORT_LABELS ? sort : term ? 'relevance' : 'top-sellers',
    tagIds: (params.get('tags') ?? '')
      .split(',')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0)
  }
}

export function toParams(q: BrowseQuery): URLSearchParams {
  const p = new URLSearchParams()
  if (q.term) p.set('q', q.term)
  const defaultSort = q.term ? 'relevance' : 'top-sellers'
  if (q.sort !== defaultSort) p.set('sort', q.sort)
  if (q.tagIds.length) p.set('tags', q.tagIds.join(','))
  return p
}

export function hasFilters(q: BrowseQuery): boolean {
  return q.tagIds.length > 0
}
