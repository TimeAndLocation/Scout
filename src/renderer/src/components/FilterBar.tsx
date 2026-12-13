import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, ChevronDown } from 'lucide-react'
import type { BrowseQuery, SortOption, SteamTag } from '@shared/types'
import { api } from '@renderer/lib/api'
import { SORT_LABELS } from '@renderer/lib/browseParams'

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
        All tags
        {extra > 0 && <span className="chip-count num">{extra}</span>}
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="popover tag-popover" role="dialog" aria-label="Choose tags">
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

/** Sort dropdown, sits next to the search field. */
export function SortSelect({ query, onChange }: { query: BrowseQuery; onChange(patch: Partial<BrowseQuery>): void }): ReactNode {
  const sortOptions = (Object.keys(SORT_LABELS) as SortOption[]).filter((s) => s !== 'relevance' || query.term)
  return (
    <label className="sort-field">
      <span>Sort</span>
      <select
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
    </label>
  )
}

interface TagRowProps {
  query: BrowseQuery
  onChange(patch: Partial<BrowseQuery>): void
  adult: boolean
  onAdultChange(next: boolean): void
}

/** One line of genre chips that scrolls sideways, with the tag picker and adult toggle pinned right. */
export function TagRow({ query, onChange, adult, onAdultChange }: TagRowProps): ReactNode {
  const tags = useTags()
  const tagName = useMemo(() => new Map(tags.map((t) => [t.id, t.name])), [tags])
  const scrollRef = useRef<HTMLDivElement>(null)

  const toggleTag = (id: number): void => {
    const next = query.tagIds.includes(id) ? query.tagIds.filter((t) => t !== id) : [...query.tagIds, id]
    onChange({ tagIds: next })
  }

  // Tags picked from the full list show up front so they stay visible.
  const chips = [...query.tagIds.filter((id) => !QUICK_TAGS.includes(id)), ...QUICK_TAGS].filter((id) => tagName.has(id))

  // Let a normal mouse wheel scroll the chip strip sideways.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  return (
    <div className="tag-row">
      <div className="tag-scroll" ref={scrollRef}>
        {chips.map((id) => (
          <button key={id} className="chip" aria-pressed={query.tagIds.includes(id)} onClick={() => toggleTag(id)}>
            {tagName.get(id)}
          </button>
        ))}
      </div>
      <div className="tag-row-end">
        <TagPicker selected={query.tagIds} onToggle={toggleTag} />
        <span className="row-divider" />
        <button
          type="button"
          role="switch"
          aria-checked={adult}
          className="inline-toggle"
          onClick={() => onAdultChange(!adult)}
          title="Include games Steam marks as adult only or with frequent nudity or sexual content"
        >
          <span className="switch" aria-hidden />
          Adult content
        </button>
      </div>
    </div>
  )
}
