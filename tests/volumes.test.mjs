import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crc32 } from 'node:zlib'
import { partLinks, volumeOf } from '../src/shared/downloads.ts'
import { moreVolumesIn, rar4MoreVolumes, rar5MoreVolumes, sevenZipSize } from '../src/main/downloads/volumes.ts'

const link = (url, extra = {}) => ({ label: 'x', url, kind: 'other', ...extra })
const filler = Buffer.alloc(40, 0xab)

function rar5Tail(more) {
  const body = Buffer.from([3, 5, 0, more ? 1 : 0])
  const crc = Buffer.alloc(4)
  crc.writeUInt32LE(crc32(body))
  return Buffer.concat([filler, crc, body])
}

function rar4Tail(more) {
  const block = Buffer.alloc(7)
  block[2] = 0x7b
  block.writeUInt16LE(more ? 0x0001 : 0, 3)
  block.writeUInt16LE(7, 5)
  block.writeUInt16LE(crc32(block.subarray(2)) & 0xffff, 0)
  return Buffer.concat([filler, block])
}

function sevenZipHead(nextOffset, nextSize) {
  const head = Buffer.alloc(32)
  Buffer.from('377abcaf271c0004', 'hex').copy(head)
  head.writeBigUInt64LE(BigInt(nextOffset), 12)
  head.writeBigUInt64LE(BigInt(nextSize), 20)
  head.writeUInt32LE(crc32(head.subarray(12, 32)), 8)
  return head
}

const RAR5 = Buffer.from('526172211a070100', 'hex')
const RAR4 = Buffer.from('526172211a0700', 'hex')

test('split archive volumes are recognised by name', () => {
  assert.deepEqual(volumeOf('Game v1.2.part03.rar'), { stem: 'game v1.2.rar', index: 3, split: false })
  assert.deepEqual(volumeOf('GAME.PART1.RAR'), { stem: 'game.rar', index: 1, split: false })
  assert.deepEqual(volumeOf('Game.7z.002'), { stem: 'game.7z', index: 2, split: true })
  assert.equal(volumeOf('Game.7z.000'), undefined)
  assert.equal(volumeOf('Game.part0.rar'), undefined)
  assert.equal(volumeOf('Game.rar'), undefined)
  assert.equal(volumeOf('Game.zip'), undefined)
})

test('a multi-part upload gives every part, filling gaps from other mirrors', () => {
  const fichier = [1, 2, 3].map((n) => link(`https://1fichier.com/?p${n}`, { kind: 'filehost', host: '1fichier.com', note: `Part ${n}/3` }))
  const set = partLinks(fichier, 1)
  assert.equal(set.active, 1)
  assert.deepEqual(set.parts.map((part) => [part.host, part.browser]), [['1fichier.com', true], ['1fichier.com', true], ['1fichier.com', true]])

  // Part 2 only on another host: taken from there.
  const mixed = [fichier[0], link('https://mega.nz/file/abc', { kind: 'filehost', host: 'mega.nz', note: 'Part 2/3' }), fichier[2]]
  assert.deepEqual(partLinks(mixed, 0).parts.map((part) => part.host), ['1fichier.com', 'mega.nz', '1fichier.com'])

  // A part nobody links, a single file, and a torrent never make a set.
  assert.equal(partLinks([fichier[0], fichier[2]], 0), undefined)
  assert.equal(partLinks([link('https://1fichier.com/?one', { kind: 'filehost' })], 0), undefined)
  assert.equal(partLinks([link('https://example.invalid/a.torrent', { kind: 'torrent', note: 'Part 1/2' })], 0), undefined)

  // Warned mirrors are not borrowed for a gap.
  const warned = [fichier[0], link('https://bad.invalid/2', { kind: 'filehost', note: 'Part 2/3', hostWarning: true }), fichier[2]]
  assert.equal(partLinks(warned, 0), undefined)
})

test('RAR end headers tell whether another volume follows', () => {
  assert.equal(rar5MoreVolumes(rar5Tail(true)), true)
  assert.equal(rar5MoreVolumes(rar5Tail(false)), false)
  // WinRAR pads a volume that is not the last with zero bytes after the header.
  assert.equal(rar5MoreVolumes(Buffer.concat([rar5Tail(true), Buffer.alloc(8)])), true)
  assert.equal(rar4MoreVolumes(rar4Tail(true)), true)
  assert.equal(rar4MoreVolumes(rar4Tail(false)), false)
  // A damaged checksum or a file cut short says nothing.
  const broken = rar5Tail(true)
  broken[broken.length - 6] ^= 0xff
  assert.equal(rar5MoreVolumes(broken), undefined)
  assert.equal(rar5MoreVolumes(filler), undefined)
  assert.equal(rar4MoreVolumes(filler), undefined)
})

test('volume sets are whole only when the archive says so', () => {
  const sample = (head, tail, sizes = [100]) => ({ head, tail, sizes })
  assert.equal(moreVolumesIn(sample(RAR5, rar5Tail(true)), false), true)
  assert.equal(moreVolumesIn(sample(RAR5, rar5Tail(false)), false), false)
  assert.equal(moreVolumesIn(sample(RAR4, rar4Tail(true)), false), true)
  // A RAR volume without an end header is unreadable, but a byte-split piece without one is not the last.
  assert.equal(moreVolumesIn(sample(RAR5, filler), false), undefined)
  assert.equal(moreVolumesIn(sample(RAR5, filler), true), true)

  const head = sevenZipHead(1000, 68)
  assert.equal(sevenZipSize(head), 1100)
  assert.equal(moreVolumesIn(sample(head, filler, [600, 400]), true), true)
  assert.equal(moreVolumesIn(sample(head, filler, [600, 500]), true), false)

  const zip = Buffer.from('504b0304', 'hex')
  assert.equal(moreVolumesIn(sample(zip, filler), true), true)
  assert.equal(moreVolumesIn(sample(zip, Buffer.concat([filler, Buffer.from('504b0506', 'hex'), Buffer.alloc(18)])), true), false)
  assert.equal(moreVolumesIn(sample(Buffer.from('not an archive'), filler), true), undefined)
})
