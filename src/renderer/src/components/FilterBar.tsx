import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, ChevronDown, Percent, X } from 'lucide-react'
import type { BrowseQuery, PriceFilter, SortOption, SteamTag } from '@shared/types'
import { api } from '@renderer/lib/api'
import { PRICE_LABELS, SORT_LABELS, hasFilters } from '@renderer/lib/browseParams'

/** Tags shown as one-click chips. Everything else lives in the tag picker. */
const QUICK_TAGS = [19, 21, 122, 9, 599, 492, 1662, 1695, 3859, 1667, 701, 3810]

function useTags(): SteamTag[] {
  const { data } = useQuery({ queryKey: ['tags'], queryFn: () => api.steam.tags(), staleTime: Infinity })
  return data ?? []
}

function TagPicker({ selected, onToggle }: { selected: number[]; onToggle(id: number): void }): ReactNode {
  const tags = useTags()
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const visible = useMemo(() => {
    const f = filter.trim().toLowerCase()
    const list = f ? tags.filter((t) => t.name.toLowerCase().includes(f)) : tags
    // Selected first, then Steam's popularity order.
    return [...list.filter((t) => selected.includes(t.id)), ...list.filter((t) => !selected.includes(t.id))]
  }, [tags, filter, selected])

  const extra = selected.filter((id) => !QUICK_TAGS.includes(id)).length

  return (
    <div className="popover-anchor" ref={ref}>
      <button className="chip" aria-expanded={open} aria-pressed={extra > 0} onClick={() => setOpen((o) => !o)}>
        {extra > 0 ? `More tags · ${extra}` : 'More tags'}
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="popover" role="dialog" aria-label="Choose tags">
          <input
            className="input"
            autoFocus
            placeholder="Filter tags"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <div className="popover-list">
            {visible.map((t) => {
              const on = selected.includes(t.id)
              return (
                <button key={t.id} role="checkbox" aria-checked={on} className="check-row" onClick={() => onToggle(t.id)}>
                  <span className="check-box">{on && <Check size={12} strokeWidth={3} />}</span>
                  {t.name}
                </button>
              )
            })}
            {!visible.length && <p className="page-sub" style={{ padding: 8 }}>No tags match.</p>}
          </div>
        </div>
      )}
    </div>
  )
}

interface FilterBarProps {
  query: BrowseQuery
  onChange(patch: Partial<BrowseQuery>): void
}

export function FilterBar({ query, onChange }: FilterBarProps): ReactNode {
  const tags = useTags()
  const tagName = useMemo(() => new Map(tags.map((t) => [t.id, t.name])), [tags])

  const toggleTag = (id: number): void => {
    const next = query.tagIds.includes(id) ? query.tagIds.filter((t) => t !== id) : [...query.tagIds, id]
    onChange({ tagIds: next })
  }

  const sortOptions = (Object.keys(SORT_LABELS) as SortOption[]).filter((s) => s !== 'relevance' || query.term)

  return (
    <div className="filter-row">
      {QUICK_TAGS.map((id) =>
        tagName.has(id) ? (
          <button key={id} className="chip" aria-pressed={query.tagIds.includes(id)} onClick={() => toggleTag(id)}>
            {tagName.get(id)}
          </button>
        ) : null
      )}
      <TagPicker selected={query.tagIds} onToggle={toggleTag} />

      <span className="filter-divider" />

      <button className="chip" aria-pressed={query.onSale} onClick={() => onChange({ onSale: !query.onSale })}>
        <Percent size={13} />
        On sale
      </button>
      <select
        className="select"
        aria-label="Price"
        value={query.price}
        onChange={(e) => onChange({ price: e.target.value as PriceFilter })}
      >
        {(Object.keys(PRICE_LABELS) as PriceFilter[]).map((p) => (
          <option key={p} value={p}>
            {PRICE_LABELS[p]}
          </option>
        ))}
      </select>

      {hasFilters(query) && (
        <button className="btn ghost sm" onClick={() => onChange({ tagIds: [], price: 'any', onSale: false })}>
          <X size={13} />
          Clear filters
        </button>
      )}

      <span className="spacer" />

      <label className="page-sub" htmlFor="sort">
        Sort
      </label>
      <select
        id="sort"
        className="select"
        value={query.sort}
        onChange={(e) => onChange({ sort: e.target.value as SortOption })}
      >
        {sortOptions.map((s) => (
          <option key={s} value={s}>
            {SORT_LABELS[s]}
          </option>
        ))}
      </select>
    </div>
  )
}
