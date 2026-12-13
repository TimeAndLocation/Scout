import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'

// Checks a finished file against the size and checksums a host published.
// No Electron imports, so tests load this file directly.

export interface Expected {
  size?: number
  sha256?: string
  md5?: string
}

export async function digest(path: string, algorithm: 'sha256' | 'md5', signal?: AbortSignal): Promise<string> {
  const hash = createHash(algorithm)
  await pipeline(createReadStream(path, { highWaterMark: 1 << 20 }), hash, { signal })
  return hash.digest('hex')
}

/**
 * Undefined when the file matches everything that is known, otherwise what
 * did not match. `checked` lists what was compared, for the entry details.
 */
export async function verifyFile(path: string, expected: Expected, signal?: AbortSignal): Promise<{ mismatch?: string; checked: string[] }> {
  const checked: string[] = []
  if (expected.size !== undefined) {
    const size = (await stat(path)).size
    if (size !== expected.size) return { mismatch: `size is ${size} bytes, expected ${expected.size}`, checked }
    checked.push('size')
  }
  if (expected.sha256) {
    if ((await digest(path, 'sha256', signal)) !== expected.sha256.toLowerCase()) return { mismatch: 'SHA-256 differs', checked }
    checked.push('SHA-256')
  }
  if (expected.md5) {
    if ((await digest(path, 'md5', signal)) !== expected.md5.toLowerCase()) return { mismatch: 'MD5 differs', checked }
    checked.push('MD5')
  }
  return { checked }
}
