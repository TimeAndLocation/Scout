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

/** The same filters always give the same key, whatever order the tags were picked in. */
export function filterKey(q: BrowseQuery): string {
  return toParams({ ...q, tagIds: [...q.tagIds].sort((a, b) => a - b) }).toString()
}

export function filterHref(q: BrowseQuery): string {
  const params = toParams(q).toString()
  return params ? `/?${params}` : '/'
}

/** A name for filters that have none yet: "roguelike" in Action and RPG, Newest. */
export function describeFilters(q: BrowseQuery, tagName: (id: number) => string | undefined): string {
  const tags = q.tagIds.map(tagName).filter((name): name is string => !!name)
  const tagText = tags.length <= 2 ? tags.join(' and ') : `${tags.slice(0, 2).join(', ')} and ${tags.length - 2} more`
  const parts: string[] = []
  if (q.term) parts.push(tagText ? `"${q.term}" in ${tagText}` : `"${q.term}"`)
  else if (tagText) parts.push(tagText)
  if (q.sort !== (q.term ? 'relevance' : 'top-sellers')) parts.push(SORT_LABELS[q.sort])
  return parts.join(', ')
}
