import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewSince, reviewTransitionPattern } from './server.mjs'

test('review waiting starts at the most recent transition and ignores comments and unrelated updates', () => {
  const item = { status: 'In review', created: '2026-11-01T12:00:00.000Z', updated: '2026-12-04T12:00:00.000Z' }
  const events = [
    { id: 1, kind: 'Updated', body: 'Status: In progress → In review', at: '2026-11-20T12:00:00.000Z' },
    { id: 2, kind: 'Updated', body: 'Owner: A → B\nStatus: Blocked → In review\nResolution: Verified', at: '2026-12-01T12:00:00.000Z' },
    { id: 3, kind: 'Comment', body: 'Status: In progress → In review', at: item.updated },
    { id: 4, kind: 'Updated', body: 'Description: Status: In progress → In review', at: item.updated },
  ]
  assert.equal(reviewSince(item, events), events[1].at)
  assert.equal(reviewSince(item, []), item.created)
  assert.equal(reviewSince({ ...item, status: 'Done' }, events), null)
  assert.equal(reviewSince({ ...item, status: 'In progress' }, events), null)
})

test('review transition matching requires a complete status-change line', () => {
  const pattern = new RegExp(reviewTransitionPattern)
  assert.equal(pattern.test('Status: To do → In review'), true)
  assert.equal(pattern.test('Owner: A → B\nStatus: Done → In review\nPriority: High → Low'), true)
  assert.equal(pattern.test('Status: In review → Done'), false)
  assert.equal(pattern.test('Description: Status: In progress → In review'), false)
  assert.equal(pattern.test('Status: In progress → In review of other work'), false)
})
