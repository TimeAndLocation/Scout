import { useCallback, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Bookmark, BookmarkCheck, Check, ChevronDown, Pencil, Trash2, X } from 'lucide-react'
import type { BrowseQuery, SavedFilter, SortOption, SteamTag } from '@shared/types'
import { api } from '@renderer/lib/api'
import { describeFilters, filterKey, SORT_LABELS } from '@renderer/lib/browseParams'
import { useSettings } from '@renderer/lib/settings'
import { useDismiss } from '@renderer/lib/useDismiss'
import { Select } from './Select'

/** Tags shown as one-click chips. Everything else lives in the tag picker. */
const QUICK_TAGS = [19, 21, 122, 9, 599, 492, 1662, 1695, 3859, 1667, 701, 3810]

export function useTags(): SteamTag[] {
  const { data } = useQuery({ queryKey: ['tags'], queryFn: () => api.steam.tags(), staleTime: Infinity })
  return data ?? []
}

function TagPicker({ selected, onToggle }: { selected: number[]; onToggle(id: number): void }): ReactNode {
  const tags = useTags()
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const close = useCallback(() => setOpen(false), [])
  const ref = useDismiss(open, close)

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

const NAME_MAX = 60

/** One saved filter in the menu: click to open it, or rename and delete it in place. */
function SavedRow({
  filter,
  current,
  describe,
  onApply,
  onRename,
  onDelete
}: {
  filter: SavedFilter
  current: boolean
  describe(query: BrowseQuery): string
  onApply(): void
  onRename(name: string): void
  onDelete(): void
}): ReactNode {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(filter.name)
  const renameRef = useRef<HTMLButtonElement>(null)
  const summary = describe(filter.query)

  const finish = (save: boolean): void => {
    if (save && draft.trim() && draft.trim() !== filter.name) onRename(draft.trim())
    setEditing(false)
    requestAnimationFrame(() => renameRef.current?.focus())
  }

  if (editing) {
    return (
      <li className="saved-row editing">
        <input
          className="input"
          autoFocus
          aria-label={`New name for ${filter.name}`}
          value={draft}
          maxLength={NAME_MAX}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => finish(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') finish(true)
            if (e.key === 'Escape') {
              // Cancel the rename without closing the menu.
              e.stopPropagation()
              finish(false)
            }
          }}
        />
      </li>
    )
  }

  return (
    <li className={`saved-row${current ? ' current' : ''}`}>
      <button type="button" className="saved-apply" aria-current={current || undefined} onClick={onApply}>
        <span className="saved-check">{current && <Check size={13} strokeWidth={2.75} />}</span>
        <span className="saved-text">
          <span className="saved-name">{filter.name}</span>
          {summary && summary !== filter.name && <small>{summary}</small>}
        </span>
      </button>
      <button
        type="button"
        ref={renameRef}
        className="icon-btn"
        aria-label={`Rename ${filter.name}`}
        title="Rename"
        onClick={() => {
          setDraft(filter.name)
          setEditing(true)
        }}
      >
        <Pencil size={14} />
      </button>
      <button type="button" className="icon-btn danger" aria-label={`Delete ${filter.name}`} title="Delete" onClick={onDelete}>
        <Trash2 size={14} />
      </button>
    </li>
  )
}

/** Saved filters menu beside Sort: save the current search, tags and sort by name, and open them again. */
export function SavedFilters({ query, onApply }: { query: BrowseQuery; onApply(query: BrowseQuery): void }): ReactNode {
  const { settings, update } = useSettings()
  const tags = useTags()
  const tagName = useMemo(() => new Map(tags.map((t) => [t.id, t.name])), [tags])
  const describe = useCallback((q: BrowseQuery) => describeFilters(q, (id) => tagName.get(id)), [tagName])
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const close = useCallback(() => setOpen(false), [])
  const ref = useDismiss(open, close)

  const saved = settings.savedFilters ?? []
  const key = filterKey(query)
  const current = saved.find((filter) => filterKey(filter.query) === key)
  const canSave = key !== '' && !current

  const toggle = (): void => {
    if (!open) setName(describe(query))
    setOpen((o) => !o)
  }

  const save = (e: FormEvent): void => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return
    const filter: SavedFilter = { id: crypto.randomUUID(), name: trimmed.slice(0, NAME_MAX), query: { ...query, tagIds: [...query.tagIds] } }
    void update({ savedFilters: [...saved, filter] })
  }

  const replace = (id: string, change: (filter: SavedFilter) => SavedFilter | null): void => {
    void update({ savedFilters: saved.flatMap((filter) => (filter.id === id ? (change(filter) ?? []) : [filter])) })
  }

  const Icon = current ? BookmarkCheck : Bookmark

  return (
    <div className="popover-anchor" ref={ref}>
      <button type="button" className={`select-trigger saved-trigger${current ? ' on' : ''}`} aria-expanded={open} aria-haspopup="dialog" onClick={toggle}>
        <Icon size={15} />
        <span className="saved-trigger-label">{current ? current.name : 'Saved'}</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="popover saved-popover" role="dialog" aria-label="Saved filters">
          {canSave ? (
            <form className="saved-new" onSubmit={save}>
              <label className="saved-heading" htmlFor="saved-filter-name">
                Save these filters
              </label>
              <div className="saved-new-row">
                <input
                  id="saved-filter-name"
                  className="input"
                  autoFocus
                  value={name}
                  maxLength={NAME_MAX}
                  placeholder="Name"
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => setName(e.target.value)}
                />
                <button type="submit" className="btn primary" disabled={!name.trim()}>
                  Save
                </button>
              </div>
            </form>
          ) : (
            !current && <p className="saved-hint">Search, sort or pick tags, then save them here to come back in one click.</p>
          )}
          {saved.length > 0 && (
            <>
              <div className="saved-heading">Saved filters</div>
              <ul className="popover-list saved-list">
                {saved.map((filter) => (
                  <SavedRow
                    key={filter.id}
                    filter={filter}
                    current={filter === current}
                    describe={describe}
                    onApply={() => {
                      onApply(filter.query)
                      close()
                    }}
                    onRename={(next) => replace(filter.id, (f) => ({ ...f, name: next.slice(0, NAME_MAX) }))}
                    onDelete={() => replace(filter.id, () => null)}
                  />
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** Sort dropdown, sits next to the search field. */
export function SortSelect({ query, onChange }: { query: BrowseQuery; onChange(patch: Partial<BrowseQuery>): void }): ReactNode {
  const options = (Object.keys(SORT_LABELS) as SortOption[])
    .filter((s) => s !== 'relevance' || query.term)
    .map((s) => ({ value: s, label: SORT_LABELS[s] }))
  return (
    <div className="sort-field">
      <span aria-hidden>Sort</span>
      <Select label="Sort" value={query.sort} options={options} onChange={(sort) => onChange({ sort })} align="right" />
    </div>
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

  // Show only the chips that fit whole; the rest stay one click away in All tags.
  const chipKey = chips.join(',')
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const fit = (): void => {
      const items = [...el.children] as HTMLElement[]
      for (const item of items) item.dataset.hidden = 'false'
      // Measure against the strip's content box; its padding is room for focus rings.
      const limit = el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight)
      let hidden = false
      for (const item of items) {
        hidden ||= item.getBoundingClientRect().right > limit + 0.5
        item.dataset.hidden = String(hidden)
        item.tabIndex = hidden ? -1 : 0
      }
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [chipKey])

  return (
    <div className="tag-row">
      <div className="tag-scroll" ref={scrollRef}>
        {chips.map((id) => {
          const on = query.tagIds.includes(id)
          return (
            <button key={id} className="chip" aria-pressed={on} onClick={() => toggleTag(id)}>
              {tagName.get(id)}
              {on && <X size={12} strokeWidth={2.5} className="chip-x" aria-hidden />}
            </button>
          )
        })}
      </div>
      <div className="tag-row-end">
        <TagPicker selected={query.tagIds} onToggle={toggleTag} />
        {/*
          Each selected chip has its own x; Clear only shows for two or more. Its slot is
          always reserved, so showing it never pushes a chip out of the row.
        */}
        <button
          type="button"
          className={`btn ghost sm tag-clear${query.tagIds.length > 1 ? '' : ' slot'}`}
          inert={query.tagIds.length < 2}
          aria-hidden={query.tagIds.length < 2}
          onClick={() => onChange({ tagIds: [] })}
        >
          <X size={13} />
          Clear
        </button>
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
