import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { BuildUpload } from '@shared/types'
import { clearUploader } from '../../../shared/availability.ts'

/**
 * Persistent disk cache for immutable historical topic pages on cs.rin.ru.
 *
 * Only stores parsed BuildUpload records and post-ID boundaries (never cookies,
 * session IDs, raw HTML or anything about the people who posted: uploader
 * details are dropped before a page is kept, see `clearUploader`). Page 1 (OP) and the newest RECENT_TAIL_PAGES pages
 * are always fetched fresh; older full pages are cached and verified against an
 * anchor page's firstPostId before reuse so moderator deletions cannot cause
 * pagination drift.
 */

// Version 3 files held uploader details, so they are deleted rather than read.
const CACHE_VERSION = 4
export const HISTORICAL_TTL_MS = 7 * 24 * 60 * 60_000
export const RECENT_TAIL_PAGES = 20
const MAX_TOPICS = 40

export interface CachedPageRecord {
  savedAt: number
  postCount: number
  firstPostId?: string
  lastPostId?: string
  builds: BuildUpload[]
}

export interface CachedTopicRecord {
  topicId: string
  step: number
  updatedAt: number
  pages: Record<string, CachedPageRecord>
}

interface DiskFormat {
  version: number
  topics: Record<string, CachedTopicRecord>
}

export class TopicPageStore {
  private readonly filePath?: string
  private readonly ttlMs: number
  private readonly maxTopics: number
  private loaded = false
  private dirty = false
  private topics = new Map<string, CachedTopicRecord>()

  constructor(
    filePath?: string,
    ttlMs = HISTORICAL_TTL_MS,
    maxTopics = MAX_TOPICS
  ) {
    this.filePath = filePath
    this.ttlMs = ttlMs
    this.maxTopics = maxTopics
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    if (!this.filePath || !existsSync(this.filePath)) return
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<DiskFormat>
      if (parsed.version !== CACHE_VERSION || !parsed.topics || typeof parsed.topics !== 'object') {
        this.removeFile()
        return
      }
      for (const [id, record] of Object.entries(parsed.topics)) {
        if (record && record.topicId === id && Number.isSafeInteger(record.step) && record.step > 0 && record.pages) {
          for (const page of Object.values(record.pages)) {
            if (Array.isArray(page?.builds)) page.builds = page.builds.map(clearUploader)
          }
          this.topics.set(id, record)
        }
      }
    } catch {
      this.topics.clear()
      this.removeFile()
    }
  }

  /** Returns all unexpired cached pages for `topicId` if `step` matches. */
  getTopicPages(topicId: string, step: number, now = Date.now()): Map<number, CachedPageRecord> {
    this.ensureLoaded()
    const topic = this.topics.get(topicId)
    const result = new Map<number, CachedPageRecord>()
    if (!topic || topic.step !== step) return result
    let expired = false
    for (const [key, page] of Object.entries(topic.pages)) {
      const offset = Number(key)
      if (!Number.isSafeInteger(offset) || offset <= 0) continue
      if (now - page.savedAt > this.ttlMs) {
        delete topic.pages[key]
        expired = true
        continue
      }
      result.set(offset, page)
    }
    if (expired) this.dirty = true
    return result
  }

  /**
   * Returns the highest cached offset strictly within the historical window
   * (`<= maxHistoricalOffset`) that has a `firstPostId` to serve as a shift-detection anchor.
   */
  anchorOffset(topicId: string, step: number, maxHistoricalOffset: number, now = Date.now()): number | undefined {
    const pages = this.getTopicPages(topicId, step, now)
    let best: number | undefined
    for (const [offset, page] of pages) {
      if (offset <= maxHistoricalOffset && page.firstPostId && (best === undefined || offset > best)) {
        best = offset
      }
    }
    return best
  }

  setPage(topicId: string, step: number, offset: number, record: CachedPageRecord, now = Date.now()): void {
    this.ensureLoaded()
    if (offset <= 0 || record.postCount !== step) return
    let topic = this.topics.get(topicId)
    if (!topic || topic.step !== step) {
      topic = { topicId, step, updatedAt: now, pages: {} }
    } else {
      // Move to most-recent position for LRU eviction.
      this.topics.delete(topicId)
    }
    topic.updatedAt = now
    topic.pages[String(offset)] = { ...record, builds: record.builds.map(clearUploader) }
    this.topics.set(topicId, topic)
    while (this.topics.size > this.maxTopics) {
      const oldest = this.topics.keys().next().value
      if (oldest === undefined) break
      this.topics.delete(oldest)
    }
    this.dirty = true
  }

  invalidateTopic(topicId: string): void {
    this.ensureLoaded()
    if (this.topics.delete(topicId)) this.dirty = true
  }

  clear(): void {
    this.loaded = true
    this.topics.clear()
    this.dirty = false
    this.removeFile()
  }

  private removeFile(): void {
    if (!this.filePath) return
    try {
      if (existsSync(this.filePath)) unlinkSync(this.filePath)
    } catch (err) {
      console.error('[csrin-cache] failed to remove disk cache', err)
    }
  }

  flush(): void {
    if (!this.dirty || !this.filePath) return
    this.dirty = false
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      const payload: DiskFormat = {
        version: CACHE_VERSION,
        topics: Object.fromEntries(this.topics)
      }
      const tmp = `${this.filePath}.tmp`
      writeFileSync(tmp, JSON.stringify(payload))
      renameSync(tmp, this.filePath)
    } catch (err) {
      console.error('[csrin-cache] failed to persist disk cache', err)
    }
  }
}
