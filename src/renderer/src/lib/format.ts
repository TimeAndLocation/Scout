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
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day')
  return formatDate(t)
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
