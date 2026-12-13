import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_RETRIES, parseContentRange, rangeHeaders, resumeDecision, retryableStatus, retryDelay, validatorFor } from '../src/main/downloads/resume.ts'

const stored = { name: 'Game.7z.001', etag: '"abc"', lastModified: 'Sat, 12 Dec 2026 10:00:00 GMT', total: 1000 }

test('ranged requests carry a strong validator, or are not sent at all', () => {
  assert.deepEqual(rangeHeaders(400, stored), { Range: 'bytes=400-', 'If-Range': '"abc"' })
  assert.deepEqual(rangeHeaders(400, { lastModified: stored.lastModified }), { Range: 'bytes=400-', 'If-Range': stored.lastModified })
  // Weak ETags are not allowed in If-Range, so Last-Modified is used instead.
  assert.deepEqual(rangeHeaders(10, { etag: 'W/"abc"', lastModified: stored.lastModified })['If-Range'], stored.lastModified)
  assert.deepEqual(rangeHeaders(10, { etag: 'W/"abc"' }), {})
  assert.deepEqual(rangeHeaders(10, {}), {})
  assert.deepEqual(rangeHeaders(0, stored), {})
  assert.equal(validatorFor({ lastModified: 'not a date' }), undefined)
})

test('Content-Range parsing', () => {
  assert.deepEqual(parseContentRange('bytes 400-999/1000'), { start: 400, end: 999, total: 1000 })
  assert.deepEqual(parseContentRange('bytes 400-999/*'), { start: 400, end: 999, total: undefined })
  assert.equal(parseContentRange('bytes 9-1/10'), undefined)
  assert.equal(parseContentRange('items 0-1/2'), undefined)
  assert.equal(parseContentRange(undefined), undefined)
})

test('206 from the right offset appends, anything else starts over', () => {
  assert.deepEqual(resumeDecision(400, stored, { status: 206, contentRange: 'bytes 400-999/1000', etag: '"abc"' }), { action: 'append', total: 1000 })
  assert.equal(resumeDecision(400, stored, { status: 206, contentRange: 'bytes 0-999/1000' }).action, 'restart')
  assert.equal(resumeDecision(400, stored, { status: 206, contentRange: 'bytes 400-1999/2000' }).action, 'restart')
  assert.equal(resumeDecision(400, stored, { status: 206, contentRange: 'bytes 400-999/1000', etag: '"new"' }).action, 'restart')
  assert.equal(resumeDecision(400, stored, { status: 206 }).action, 'restart')
})

test('a 200 means the range was ignored or the validator changed, and its body is the whole file', () => {
  assert.deepEqual(resumeDecision(400, stored, { status: 200, etag: '"abc"' }), { action: 'restart', reuse: true, reason: 'The server does not support resuming.' })
  assert.deepEqual(resumeDecision(400, stored, { status: 200, etag: '"new"' }), { action: 'restart', reuse: true, reason: 'The file changed on the server.' })
  assert.equal(resumeDecision(400, stored, { status: 200, lastModified: 'Sun, 13 Dec 2026 10:00:00 GMT' }).reason, 'The file changed on the server.')
})

test('416 finishes a file that was already complete, otherwise starts over', () => {
  assert.deepEqual(resumeDecision(1000, stored, { status: 416 }), { action: 'complete' })
  assert.deepEqual(resumeDecision(500, stored, { status: 416 }).action, 'restart')
  assert.equal(resumeDecision(500, stored, { status: 416 }).reuse, false)
  assert.equal(resumeDecision(500, stored, { status: 503 }).action, 'restart')
})

test('retries back off and only for transient statuses', () => {
  assert.deepEqual(Array.from({ length: MAX_RETRIES }, (_, index) => retryDelay(index + 1)), [2000, 5000, 10000, 20000])
  assert.equal(retryDelay(99), 20000)
  assert.ok(retryableStatus(503) && retryableStatus(429) && retryableStatus(408))
  assert.ok(!retryableStatus(404) && !retryableStatus(403))
})
