import type { BuildUpload } from '@shared/types'

/**
 * Pure concurrency scheduler and pagination helpers for cs.rin.ru.
 * Kept free of Electron imports so unit tests can exercise every branch directly.
 *
 * cs.rin.ru uses nginx `limit_req` (~30 request fast burst, then 1 req / 2000 ms).
 * The forum is donation-funded, so Scout stays well inside that budget instead
 * of riding it: a short burst of a few concurrent requests while responses stay
 * fast and a third of the burst budget is unused, then one request at a time
 * with at least `minIntervalMs` between starts (the server's sustained rate),
 * so nginx never has to queue or reject Scout's requests.
 */

export interface SchedulerOptions {
  burstConcurrency?: number
  shapedConcurrency?: number
  drainRatePerMs?: number
  burstSoftLimit?: number
  slowRttMs?: number
  fastRttMs?: number
  backoffMs?: number
  /** Least time between request starts once shaped. */
  minIntervalMs?: number
  now?: () => number
}

export interface TaskOutcome {
  fetchMs?: number
  throttled?: boolean
}

interface QueuedTask {
  signal?: AbortSignal
  start: () => void
  onAbort?: () => void
}

export class AdaptiveScheduler {
  private readonly burstConcurrency: number
  private readonly shapedConcurrency: number
  private readonly drainRatePerMs: number
  private readonly burstSoftLimit: number
  private readonly slowRttMs: number
  private readonly fastRttMs: number
  private readonly backoffMs: number
  private readonly minIntervalMs: number
  private readonly now: () => number

  private active = 0
  private excess = 0
  private lastUpdate: number
  private shaped = false
  private fastStreak = 0
  private backoffUntil = 0
  private lastStart = Number.NEGATIVE_INFINITY
  private backoffTimer: ReturnType<typeof setTimeout> | null = null
  private queue: QueuedTask[] = []

  constructor(opts: SchedulerOptions = {}) {
    this.burstConcurrency = opts.burstConcurrency ?? 3
    this.shapedConcurrency = opts.shapedConcurrency ?? 1
    this.drainRatePerMs = opts.drainRatePerMs ?? 0.5 / 1000
    this.burstSoftLimit = opts.burstSoftLimit ?? 10
    this.slowRttMs = opts.slowRttMs ?? 950
    this.fastRttMs = opts.fastRttMs ?? 600
    this.backoffMs = opts.backoffMs ?? 10_000
    this.minIntervalMs = opts.minIntervalMs ?? 2000
    this.now = opts.now ?? (() => Date.now())
    this.lastUpdate = this.now()
  }

  private decay(t: number): void {
    const elapsed = Math.max(0, t - this.lastUpdate)
    this.excess = Math.max(0, this.excess - elapsed * this.drainRatePerMs)
    this.lastUpdate = t
  }

  currentLimit(): number {
    const t = this.now()
    this.decay(t)
    if (t < this.backoffUntil) return 0
    if (this.shaped || this.excess >= this.burstSoftLimit) return this.shapedConcurrency
    const headroom = Math.ceil(this.burstSoftLimit - this.excess)
    return Math.min(this.burstConcurrency, Math.max(this.shapedConcurrency, headroom))
  }

  isShaped(): boolean {
    this.decay(this.now())
    return this.shaped || this.excess >= this.burstSoftLimit
  }

  record(outcome: TaskOutcome): void {
    const t = this.now()
    this.decay(t)
    if (outcome.throttled) {
      this.shaped = true
      this.fastStreak = 0
      this.excess = Math.max(this.excess, this.burstSoftLimit + 6)
      this.backoffUntil = Math.max(this.backoffUntil, t + this.backoffMs)
      return
    }
    if (outcome.fetchMs === undefined) return
    if (outcome.fetchMs >= this.slowRttMs) {
      this.shaped = true
      this.fastStreak = 0
      this.excess = Math.max(this.excess, this.burstSoftLimit + 1)
    } else if (outcome.fetchMs < this.fastRttMs) {
      this.fastStreak++
      if (this.fastStreak >= 2 && this.excess < this.burstSoftLimit - 4) {
        this.shaped = false
      }
    }
  }

  private schedulePump(delayMs: number): void {
    if (this.backoffTimer) return
    this.backoffTimer = setTimeout(() => {
      this.backoffTimer = null
      this.pump()
    }, Math.max(1, delayMs))
    if (typeof this.backoffTimer === 'object' && 'unref' in this.backoffTimer) this.backoffTimer.unref()
  }

  private pump(): void {
    while (this.queue.length > 0) {
      const t = this.now()
      if (t < this.backoffUntil) {
        this.schedulePump(this.backoffUntil - t)
        return
      }
      if (this.active >= this.currentLimit()) return
      if (this.isShaped()) {
        const wait = this.lastStart + this.minIntervalMs - t
        if (wait > 0) {
          this.schedulePump(wait)
          return
        }
      }
      const next = this.queue.shift()!
      if (next.signal && next.onAbort) next.signal.removeEventListener('abort', next.onAbort)
      if (next.signal?.aborted) continue
      this.active++
      this.decay(t)
      this.excess += 1
      this.lastStart = t
      next.start()
    }
  }

  run<T>(signal: AbortSignal | undefined, task: () => Promise<{ value: T; outcome?: TaskOutcome }>): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('Aborted'))
    return new Promise<T>((resolve, reject) => {
      const entry: QueuedTask = {
        signal,
        start: () => {
          task().then(
            ({ value, outcome }) => {
              if (outcome) this.record(outcome)
              this.active--
              this.pump()
              resolve(value)
            },
            (err) => {
              this.active--
              this.pump()
              reject(err)
            }
          )
        }
      }
      if (signal) {
        entry.onAbort = () => {
          const idx = this.queue.indexOf(entry)
          if (idx >= 0) this.queue.splice(idx, 1)
          reject(signal.reason ?? new Error('Aborted'))
        }
        signal.addEventListener('abort', entry.onAbort, { once: true })
      }
      this.queue.push(entry)
      this.pump()
    })
  }

  reset(): void {
    this.excess = 0
    this.shaped = false
    this.fastStreak = 0
    this.backoffUntil = 0
    this.lastStart = Number.NEGATIVE_INFINITY
    this.lastUpdate = this.now()
    if (this.backoffTimer) {
      clearTimeout(this.backoffTimer)
      this.backoffTimer = null
    }
  }
}

export interface PagePlan {
  step: number
  maxOffset: number
  /** Every page offset after page 1 (0), ordered newest-first (descending). */
  offsetsDescending: number[]
}

/**
 * Expands page 1 pagination links (`offsets` such as `[15, 30, 45, 60, 3480]`)
 * into the complete descending list of remaining offsets `[3480, 3465, ..., 15]`.
 */
export function planOffsets(offsets: number[], postCount: number): PagePlan {
  const positive = offsets.filter((n) => Number.isSafeInteger(n) && n > 0).sort((a, b) => a - b)
  if (!positive.length) return { step: Math.max(1, postCount || 15), maxOffset: 0, offsetsDescending: [] }
  const step = positive[0]
  const maxOffset = positive[positive.length - 1]
  const set = new Set<number>(positive)
  for (let offset = step; offset <= maxOffset; offset += step) set.add(offset)
  const offsetsDescending = [...set].sort((a, b) => b - a)
  return { step, maxOffset, offsetsDescending }
}

/**
 * Limits descending post-page-1 offsets to fit within `maxPages` total pages
 * (including page 1). Omit `maxPages` for a full scan.
 */
export function selectTargetOffsets(offsetsDescending: number[], maxPages?: number): number[] {
  if (maxPages === undefined || !Number.isInteger(maxPages) || maxPages <= 0) return offsetsDescending
  const remaining = Math.max(0, maxPages - 1)
  return offsetsDescending.slice(0, remaining)
}

/**
 * Combines builds collected across pages (in any arrival order) into the exact
 * deterministic order an ascending page scan + reverse produces.
 */
export function assembleBuilds(byOffset: Map<number, BuildUpload[]>): BuildUpload[] {
  const orderedOffsets = [...byOffset.keys()].sort((a, b) => a - b)
  const unique = new Map<string, BuildUpload>()
  for (const offset of orderedOffsets) {
    const list = byOffset.get(offset)
    if (!list) continue
    for (const build of list) unique.set(build.id, build)
  }
  return [...unique.values()].reverse()
}
