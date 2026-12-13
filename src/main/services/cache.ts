/** Tiny in-memory TTL cache with in-flight request de-duplication. */
export class TtlCache<V> {
  private store = new Map<string, { value: V; expires: number }>()
  private inflight = new Map<string, Promise<V>>()

  constructor(
    private ttlMs: number,
    private maxEntries = 500
  ) {}

  get(key: string): V | undefined {
    const hit = this.store.get(key)
    if (!hit) return undefined
    if (hit.expires < Date.now()) {
      this.store.delete(key)
      return undefined
    }
    return hit.value
  }

  set(key: string, value: V): void {
    if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value
      if (oldest !== undefined) this.store.delete(oldest)
    }
    this.store.set(key, { value, expires: Date.now() + this.ttlMs })
  }

  async wrap(key: string, load: () => Promise<V>): Promise<V> {
    const cached = this.get(key)
    if (cached !== undefined) return cached
    const pending = this.inflight.get(key)
    if (pending) return pending
    const promise = load()
      .then((value) => {
        this.set(key, value)
        return value
      })
      .finally(() => this.inflight.delete(key))
    this.inflight.set(key, promise)
    return promise
  }

  clear(): void {
    this.store.clear()
  }
}

const registry: TtlCache<unknown>[] = []
const clearListeners = new Set<() => void>()

export function createCache<V>(ttlMs: number, maxEntries?: number): TtlCache<V> {
  const cache = new TtlCache<V>(ttlMs, maxEntries)
  registry.push(cache as TtlCache<unknown>)
  return cache
}

export function onClearCaches(listener: () => void): () => void {
  clearListeners.add(listener)
  return () => clearListeners.delete(listener)
}

export function clearAllCaches(): void {
  for (const cache of registry) cache.clear()
  for (const listener of clearListeners) listener()
}
