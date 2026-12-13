import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { FolderSize } from '@shared/types'

/**
 * Disk usage of game folders. The walk is async, never follows links or
 * junctions, and stops after `fileLimit` files. Results are cached per folder
 * and kept on disk, and measured again only after `maxAgeMs`.
 */

const BATCH = 64

export async function measureFolder(root: string, fileLimit = 200_000): Promise<FolderSize> {
  let bytes = 0
  let files = 0
  let partial = false
  const dirs = [root]
  while (dirs.length) {
    const dir = dirs.pop()!
    let entries: import('node:fs').Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    const filePaths: string[] = []
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) dirs.push(path)
      else if (entry.isFile()) filePaths.push(path)
    }
    for (let i = 0; i < filePaths.length; i += BATCH) {
      if (files >= fileLimit) {
        partial = true
        break
      }
      const sizes = await Promise.all(
        filePaths.slice(i, i + BATCH).map((path) =>
          lstat(path).then(
            (info) => info.size,
            () => 0
          )
        )
      )
      for (const size of sizes) bytes += size
      files += sizes.length
    }
    if (partial) break
  }
  return { bytes, files, measuredAt: Date.now(), ...(partial ? { partial } : {}) }
}

export class FolderSizeCache {
  private sizes = new Map<string, FolderSize>()
  private inflight = new Map<string, Promise<FolderSize>>()
  private loaded = false
  private readonly filePath: string | undefined
  private readonly maxAgeMs: number
  private readonly measure: (folder: string) => Promise<FolderSize>

  constructor(
    filePath: string | undefined,
    maxAgeMs = 24 * 60 * 60_000,
    measure: (folder: string) => Promise<FolderSize> = measureFolder
  ) {
    this.filePath = filePath
    this.maxAgeMs = maxAgeMs
    this.measure = measure
  }

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    if (!this.filePath) return
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Record<string, FolderSize>
      for (const [folder, size] of Object.entries(raw ?? {})) {
        if (size && Number.isFinite(size.bytes) && Number.isFinite(size.measuredAt)) this.sizes.set(folder, size)
      }
    } catch {
      // First run, or an unreadable file: measure again.
    }
  }

  private save(): void {
    if (!this.filePath) return
    try {
      writeFileSync(`${this.filePath}.tmp`, JSON.stringify(Object.fromEntries(this.sizes)))
      renameSync(`${this.filePath}.tmp`, this.filePath)
    } catch (err) {
      console.error('[library] could not save folder sizes', err)
    }
  }

  /** The cached size when it is fresh, otherwise a new measurement. */
  get(folder: string, now = Date.now()): Promise<FolderSize> {
    this.load()
    const hit = this.sizes.get(folder)
    if (hit && now - hit.measuredAt < this.maxAgeMs) return Promise.resolve(hit)
    const running = this.inflight.get(folder)
    if (running) return running
    const task = this.measure(folder)
      .then((size) => {
        this.sizes.set(folder, size)
        this.save()
        return size
      })
      .finally(() => this.inflight.delete(folder))
    this.inflight.set(folder, task)
    return task
  }

  forget(folder: string): void {
    this.load()
    if (this.sizes.delete(folder)) this.save()
  }
}
