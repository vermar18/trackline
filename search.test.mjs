import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

const source = readFileSync(new URL('./public/app.js', import.meta.url), 'utf8')
const filter = source.slice(source.indexOf('function filteredItems()'), source.indexOf('function renderNav()'))
function setup() {
  const state = {
    workspace: { items: [
      { id: 12, title: 'Invoice release', parent_id: null, project: 'Billing' },
      { id: 46, title: 'Extract invoice', parent_id: 12, project: 'Billing' },
      { id: 146, title: 'Other task', parent_id: null, project: 'Platform' },
      { id: 47, title: 'Archived task', parent_id: null, project: 'Billing', archived: true },
    ] },
    filters: { search: '' }, view: 'work', matchesDue: () => true,
    projectMatches: (a, b) => a === b, ref: id => 'TL-' + String(id).padStart(3, '0'),
  }
  runInNewContext(filter, state)
  state.search = query => { state.filters.search = query; return Array.from(state.filteredItems(), item => item.id) }
  return state
}

test('task and subtask IDs match exactly with common prefixes, casing and padding', () => {
  const state = setup()
  for (const query of ['TL-046', 'tl-46', 'TL046', 'TL 46', '#46', '46', '0046', '  tL-046  ']) {
    assert.deepEqual(state.search(query), [46])
  }
  assert.deepEqual(state.search('TL-012'), [12])
  assert.deepEqual(state.search('TL-999'), [])
  assert.deepEqual(state.search('INVOICE'), [12, 46])
  assert.deepEqual(state.search(''), [12, 46, 146])
})

test('board subtask ID search returns its parent while respecting project and archive filters', () => {
  const state = setup()
  state.view = 'board'
  assert.deepEqual(state.search('TL-046'), [12])
  assert.deepEqual(state.search('146'), [146])
  state.filters.project = 'Platform'
  assert.deepEqual(state.search('46'), [])
  state.filters.project = ''
  assert.deepEqual(state.search('47'), [])
  state.view = 'archive'
  assert.deepEqual(state.search('TL-047'), [47])
  assert.equal(state.workspace.items[1].parent_id, 12)
})
