import { open } from 'node:fs/promises'
import { crc32 } from 'node:zlib'

// Reads a split archive's own headers to tell whether more volumes follow the
// ones on disk, so a set gathered from several pages in Scout's browser
// extracts once its last part lands, and not before. Kept free of Electron
// imports so unit tests can load this file directly.

const RAR5 = Buffer.from('526172211a070100', 'hex')
const RAR4 = Buffer.from('526172211a0700', 'hex')
const SEVEN_ZIP = Buffer.from('377abcaf271c', 'hex')
const ZIP = Buffer.from('504b0304', 'hex')
const ZIP_END = Buffer.from('504b0506', 'hex')
/** The longest a ZIP end record can sit from the end: 22 bytes plus a 64 KB comment. */
const ZIP_TAIL = 22 + 0xffff

/** A RAR5 variable-length integer at `pos`: [value, position after it]. */
function vint(buf: Buffer, pos: number): [number, number] | undefined {
  let value = 0
  for (let index = pos, shift = 0; index < buf.length && index < pos + 8; index++, shift += 7) {
    value += (buf[index] & 0x7f) * 2 ** shift
    if (!(buf[index] & 0x80)) return [value, index + 1]
  }
  return undefined
}

/**
 * The RAR5 end-of-archive header that closes `tail` (the last bytes of a
 * volume): true when its "not the last volume" flag is set. Undefined when
 * `tail` does not end with one. WinRAR pads volumes before the last with zero
 * bytes after that header, so those are looked past.
 */
export function rar5MoreVolumes(tail: Buffer): boolean | undefined {
  return pastPadding(tail, rar5EndHeader)
}

/** Tries `parse` on `tail`, then on it with each trailing zero byte dropped. */
function pastPadding(tail: Buffer, parse: (tail: Buffer) => boolean | undefined): boolean | undefined {
  for (let end = tail.length; end >= 7 && end > tail.length - 4096; end--) {
    const found = parse(tail.subarray(0, end))
    if (found !== undefined) return found
    if (tail[end - 1] !== 0) break
  }
  return undefined
}

function rar5EndHeader(tail: Buffer): boolean | undefined {
  for (let start = tail.length - 8; start >= Math.max(0, tail.length - 64); start--) {
    const size = vint(tail, start + 4)
    if (!size || size[1] + size[0] !== tail.length) continue
    if (tail.readUInt32LE(start) !== crc32(tail.subarray(start + 4))) continue
    const type = vint(tail, size[1])
    if (!type || type[0] !== 5) continue
    const flags = vint(tail, type[1])
    if (!flags) continue
    let pos = flags[1]
    for (const bit of [1, 2]) {
      if (!(flags[0] & bit)) continue
      const skip = vint(tail, pos)
      if (!skip) return undefined
      pos = skip[1]
    }
    const end = vint(tail, pos)
    return end ? (end[0] & 1) === 1 : undefined
  }
  return undefined
}

/** Same as `rar5MoreVolumes` for the RAR 2.x to 4.x end-of-archive block. */
export function rar4MoreVolumes(tail: Buffer): boolean | undefined {
  return pastPadding(tail, rar4EndBlock)
}

function rar4EndBlock(tail: Buffer): boolean | undefined {
  for (let start = tail.length - 7; start >= Math.max(0, tail.length - 64); start--) {
    if (tail[start + 2] !== 0x7b || tail.readUInt16LE(start + 5) !== tail.length - start) continue
    if (tail.readUInt16LE(start) !== (crc32(tail.subarray(start + 2)) & 0xffff)) continue
    return (tail.readUInt16LE(start + 3) & 0x0001) === 1
  }
  return undefined
}

/** The full size of a 7z archive from the start header of its first piece. */
export function sevenZipSize(head: Buffer): number | undefined {
  if (head.length < 32 || !head.subarray(0, 6).equals(SEVEN_ZIP)) return undefined
  if (head.readUInt32LE(8) !== crc32(head.subarray(12, 32))) return undefined
  const total = 32n + head.readBigUInt64LE(12) + head.readBigUInt64LE(20)
  return total > BigInt(Number.MAX_SAFE_INTEGER) ? undefined : Number(total)
}

/** The volume files as the checks see them: the start of the first, the end of the last, and every size. */
export interface VolumeSample {
  head: Buffer
  tail: Buffer
  sizes: number[]
}

/**
 * Whether more volumes follow the ones sampled. True: wait for the next part.
 * False: the set is whole. Undefined: the archive does not say.
 * `split` is true for byte-split pieces (".001"), false for RAR volumes.
 */
export function moreVolumesIn({ head, tail, sizes }: VolumeSample, split: boolean): boolean | undefined {
  if (head.subarray(0, 6).equals(SEVEN_ZIP)) {
    const total = sevenZipSize(head)
    return total === undefined ? undefined : sizes.reduce((sum, size) => sum + size, 0) < total
  }
  if (head.subarray(0, 8).equals(RAR5)) {
    const more = rar5MoreVolumes(tail)
    // Every RAR5 archive ends with that header, so a byte-split piece without it is not the last.
    return more ?? (split ? true : undefined)
  }
  if (head.subarray(0, 7).equals(RAR4)) return rar4MoreVolumes(tail)
  if (split && head.subarray(0, 4).equals(ZIP)) return !tail.includes(ZIP_END)
  return undefined
}

async function readAt(path: string, from: 'start' | 'end', length: number): Promise<{ bytes: Buffer; size: number }> {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    const count = Math.min(length, size)
    const bytes = Buffer.alloc(count)
    await file.read(bytes, 0, count, from === 'start' ? 0 : size - count)
    return { bytes, size }
  } finally {
    await file.close()
  }
}

/** `moreVolumesIn` for volume files on disk, given in order. */
export async function moreVolumes(paths: string[], split: boolean): Promise<boolean | undefined> {
  if (!paths.length) return undefined
  const { bytes: head } = await readAt(paths[0], 'start', 64)
  const { bytes: tail } = await readAt(paths.at(-1)!, 'end', ZIP_TAIL)
  const sizes: number[] = []
  for (const path of paths) sizes.push((await readAt(path, 'start', 0)).size)
  return moreVolumesIn({ head, tail, sizes }, split)
}
