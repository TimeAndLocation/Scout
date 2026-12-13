import type { BrowseQuery, PriceFilter, SortOption } from '@shared/types'

/** Browse filters live in the URL so Back from a game page restores them. */

export const SORT_LABELS: Record<SortOption, string> = {
  relevance: 'Relevance',
  'top-sellers': 'Top sellers',
  reviews: 'Best reviewed',
  'release-new': 'Newest',
  name: 'Name',
  'price-asc': 'Price: low to high',
  'price-desc': 'Price: high to low'
}

export const PRICE_LABELS: Record<PriceFilter, string> = {
  any: 'Any price',
  free: 'Free',
  'under-5': 'Under $5',
  'under-10': 'Under $10',
  'under-20': 'Under $20',
  'under-40': 'Under $40'
}

export function parseBrowse(params: URLSearchParams): BrowseQuery {
  const term = params.get('q') ?? ''
  const sort = (params.get('sort') as SortOption) ?? null
  const price = (params.get('price') as PriceFilter) ?? null
  return {
    term,
    sort: sort && sort in SORT_LABELS ? sort : term ? 'relevance' : 'top-sellers',
    tagIds: (params.get('tags') ?? '')
      .split(',')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0),
    price: price && price in PRICE_LABELS ? price : 'any',
    onSale: params.get('sale') === '1'
  }
}

export function toParams(q: BrowseQuery): URLSearchParams {
  const p = new URLSearchParams()
  if (q.term) p.set('q', q.term)
  const defaultSort = q.term ? 'relevance' : 'top-sellers'
  if (q.sort !== defaultSort) p.set('sort', q.sort)
  if (q.tagIds.length) p.set('tags', q.tagIds.join(','))
  if (q.price !== 'any') p.set('price', q.price)
  if (q.onSale) p.set('sale', '1')
  return p
}

export function hasFilters(q: BrowseQuery): boolean {
  return q.tagIds.length > 0 || q.price !== 'any' || q.onSale
}
