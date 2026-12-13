const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const full = new Intl.NumberFormat('en-US')

export const formatCompact = (n: number): string => compact.format(n)
export const formatNumber = (n: number): string => full.format(n)

export function formatDate(value: string | number | undefined): string | undefined {
  if (value === undefined) return undefined
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return typeof value === 'string' ? value : undefined
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * The one date rule for lists and facts: relative within a week ("2 days ago"),
 * "Mar 4" earlier this year, "Mar 4, 2024" before that.
 */
export function formatDay(value: string | number | undefined): string | undefined {
  if (value === undefined) return undefined
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return typeof value === 'string' ? value : undefined
  const now = new Date()
  const days = Math.round((new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000)
  if (days >= 0 && days < 7) return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : `${days} days ago`
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })
}

/** Shortens a Windows path in the middle so the drive and the last folders stay readable. */
export function middlePath(path: string, keep = 2): string {
  const sep = path.includes('\\') ? '\\' : '/'
  const parts = path.split(sep).filter(Boolean)
  if (parts.length <= keep + 2) return path
  return [parts[0], '…', ...parts.slice(-keep)].join(sep)
}

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

export function formatRelative(value: string | number | undefined): string | undefined {
  if (value === undefined) return undefined
  const t = new Date(value).getTime()
  if (Number.isNaN(t)) return typeof value === 'string' ? value : undefined
  const diff = (t - Date.now()) / 1000
  const abs = Math.abs(diff)
  if (abs < 45) return 'just now'
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute')
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour')
  if (abs < 86400 * 7) return rtf.format(Math.round(diff / 86400), 'day')
  return formatDay(t)
}

/** Colour band for a review score: Steam's own cut-offs (70% and 40%). */
export function reviewBand(percent: number | undefined, tone?: string): 'positive' | 'mixed' | 'negative' | 'muted' {
  if (percent === undefined) return tone === 'positive' || tone === 'mixed' || tone === 'negative' ? tone : 'muted'
  return percent >= 70 ? 'positive' : percent >= 40 ? 'mixed' : 'negative'
}

export function releaseYear(date: string | undefined): string | undefined {
  if (!date) return undefined
  const m = date.match(/\b(19|20)\d{2}\b/)
  return m ? m[0] : date
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url.split(':')[0]
  }
}

const parser = new DOMParser()

/** Steam's plain-text fields still contain HTML entities (&quot; etc). */
export function decodeEntities(s: string): string {
  return parser.parseFromString(s, 'text/html').documentElement.textContent ?? s
}
