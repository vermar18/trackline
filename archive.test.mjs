import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { isArchived } from './server.mjs'

test('archiving begins exactly seven days after completion and only affects Done items', () => {
  const item = { status: 'Done', completed_at: '2026-12-01T12:00:00.000Z', updated: '2026-12-08T11:59:59.999Z' }
  assert.equal(isArchived(item, new Date('2026-12-08T11:59:59.999Z')), false)
  assert.equal(isArchived(item, new Date('2026-12-08T12:00:00.000Z')), true)
  assert.equal(isArchived({ ...item, status: 'In progress' }, new Date('2026-12-20')), false)
  assert.equal(isArchived({ ...item, completed_at: null }, new Date('2026-12-20')), false)
  assert.equal(isArchived({ ...item, completed_at: 'invalid' }, new Date('2026-12-20')), false)
})

test('archive and active views separate items while preserving project and search filters', () => {
  const source = readFileSync(new URL('./public/app.js', import.meta.url), 'utf8')
  const filter = source.slice(source.indexOf('function filteredItems()'), source.indexOf('function renderNav()'))
  const state = {
    workspace: { items: [
      { id: 1, title: 'Old invoice', project: 'Billing', archived: true },
      { id: 2, title: 'New invoice', project: 'Billing', archived: false },
      { id: 3, title: 'Old rollout', project: 'Platform', archived: true },
    ] },
    filters: { search: '' }, view: 'board', matchesDue: () => true,
    projectMatches: (a, b) => a === b, ref: String,
  }
  runInNewContext(filter, state)
  assert.deepEqual(Array.from(state.filteredItems(), item => item.id), [2])
  state.view = 'archive'
  assert.deepEqual(Array.from(state.filteredItems(), item => item.id), [1, 3])
  state.filters.project = 'Billing'
  state.filters.search = 'invoice'
  assert.deepEqual(Array.from(state.filteredItems(), item => item.id), [1])
  state.view = 'overview'
  assert.deepEqual(Array.from(state.filteredItems(), item => item.id), [2])
})

test('board excludes subtasks from cards, counts and export while other views retain them', () => {
  const source = readFileSync(new URL('./public/app.js', import.meta.url), 'utf8')
  const filter = source.slice(source.indexOf('function filteredItems()'), source.indexOf('function renderNav()'))
  const parent = { id: 1, title: 'Parent', project: 'Billing', parent_id: null, description: '', resolution: '', owner: '' }
  const child = { ...parent, id: 2, title: 'Child', parent_id: 1 }
  const state = {
    workspace: { items: [parent, child, { ...child, id: 3, archived: true }] },
    filters: { search: '' }, view: 'board', matchesDue: () => true,
    projectMatches: (a, b) => a === b, ref: String,
  }
  runInNewContext(filter, state)
  assert.deepEqual(Array.from(state.filteredItems(), item => item.id), [1])
  state.filters.search = 'child'
  assert.equal(state.filteredItems().length, 0)
  state.view = 'work'
  assert.deepEqual(Array.from(state.filteredItems(), item => item.id), [2])
  state.filters.search = ''
  assert.deepEqual(Array.from(state.filteredItems(), item => item.id), [1, 2])
  state.view = 'archive'
  assert.deepEqual(Array.from(state.filteredItems(), item => item.id), [3])
  assert.equal(child.parent_id, parent.id)
  assert.equal(state.workspace.items.length, 3)
})
