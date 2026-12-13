import type { ReactNode } from 'react'
import { AlertTriangle, SearchX, WifiOff } from 'lucide-react'
import type { ErrorInfo } from '@renderer/lib/api'

export function Spinner({ label = 'Loading' }: { label?: string }): ReactNode {
  return <span className="spinner" role="status" aria-label={label} />
}

interface SegmentedProps<T extends string> {
  value: T
  options: Array<{ value: T; label: string; icon?: ReactNode }>
  onChange(value: T): void
  label: string
}

export function Segmented<T extends string>({ value, options, onChange, label }: SegmentedProps<T>): ReactNode {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Switch({
  checked,
  onChange,
  label
}: {
  checked: boolean
  onChange(next: boolean): void
  label: string
}): ReactNode {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="switch"
      onClick={() => onChange(!checked)}
    />
  )
}

export function StatePanel({
  icon,
  title,
  children,
  actions,
  compact
}: {
  icon?: ReactNode
  title: string
  children?: ReactNode
  actions?: ReactNode
  compact?: boolean
}): ReactNode {
  return (
    <div className={`state${compact ? ' compact' : ''}`}>
      {icon}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {actions && <div className="actions">{actions}</div>}
    </div>
  )
}

/**
 * A failed Steam request, said plainly: what went wrong, the technical reason
 * underneath, and a way to try again.
 */
export function SteamErrorState({
  error,
  onRetry,
  retrying,
  notFoundTitle = 'Steam has no page for this',
  extra,
  compact
}: {
  error: ErrorInfo
  onRetry(): void
  retrying?: boolean
  notFoundTitle?: string
  extra?: ReactNode
  compact?: boolean
}): ReactNode {
  const offline = error.code === 'NETWORK'
  const missing = error.code === 'NOT_FOUND'
  const title = offline ? "Couldn't reach Steam" : missing ? notFoundTitle : 'Steam sent an error'
  const lede = offline
    ? 'Scout could not connect to Steam. Check your internet connection, then try again.'
    : missing
      ? 'It may have been removed, or it is not sold in your store region.'
      : 'Steam answered, but not with what Scout expected. This is usually brief.'
  const Icon = offline ? WifiOff : missing ? SearchX : AlertTriangle
  return (
    <div className={`state error-state${compact ? ' compact' : ''}`} role="alert">
      <Icon size={30} />
      <h3>{title}</h3>
      <p>{lede}</p>
      {error.message && !missing && <p className="state-detail">{error.message}</p>}
      <div className="actions">
        <button className="btn primary" onClick={onRetry} disabled={retrying}>
          {retrying ? <Spinner /> : null}
          Try again
        </button>
        {extra}
      </div>
    </div>
  )
}
