import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

const source = readFileSync(new URL('./public/app.js', import.meta.url), 'utf8')
const dateSource = source.slice(source.indexOf('function localDay('), source.indexOf('const stale ='))
const boardSource = source.slice(source.indexOf('function board('), source.indexOf('function work('))
function context() {
  class Today extends Date {
    constructor(...args) { super(...(args.length ? args : ['2026-12-02T12:00:00'])) }
  }
  const state = {
    Date: Today, Intl, esc: String, icon: () => '', statuses: ['To do', 'Done'], movingItems: new Set(),
    statusPill: String, typeIcon: () => '', ref: String, subtaskContext: () => '', avatar: () => '',
    option: () => '', empty: String,
  }
  runInNewContext(dateSource + '\n' + boardSource, state)
  return state
}

test('due filters distinguish overdue, today and the next seven days and exclude completed work', () => {
  const { matchesDue } = context()
  const task = { status: 'To do', due: '2026-12-02' }
  assert.equal(matchesDue(task, 'today'), true)
  assert.equal(matchesDue(task, 'overdue'), false)
  assert.equal(matchesDue(task, 'upcoming'), false)
  assert.equal(matchesDue({ ...task, due: '2026-12-01' }, 'overdue'), true)
  assert.equal(matchesDue({ ...task, due: '2026-12-03' }, 'upcoming'), true)
  assert.equal(matchesDue({ ...task, due: '2026-12-09' }, 'upcoming'), true)
  assert.equal(matchesDue({ ...task, due: '2026-12-10' }, 'upcoming'), false)
  for (const filter of ['overdue', 'today', 'upcoming']) {
    assert.equal(matchesDue({ ...task, status: 'Done' }, filter), false)
    assert.equal(matchesDue({ ...task, due: '' }, filter), false)
  }
  assert.equal(matchesDue({ ...task, due: '' }, 'none'), true)
  assert.equal(matchesDue(task, 'none'), false)
  assert.equal(matchesDue({ ...task, due: '2027-01-04' }, 'upcoming', '2026-12-28'), true)
  assert.equal(matchesDue({ ...task, due: '2027-01-05' }, 'upcoming', '2026-12-28'), false)
})

test('board cards show due dates and urgency, ordered earliest first with undated work last', () => {
  const state = context()
  const items = [
    { id: 3, due: '2026-12-03' }, { id: 4, due: '' },
    { id: 2, due: '2026-12-02' }, { id: 1, due: '2026-12-01' },
  ].map(item => ({ ...item, title: 'Work ' + item.id, status: 'To do', project: 'Project' }))
  const html = state.board(items)
  assert.match(html, /Overdue · <time datetime="2026-12-01"/)
  assert.match(html, /Due today · <time datetime="2026-12-02"/)
  assert.match(html, /Due <time datetime="2026-12-03"/)
  assert.match(html, /No due date/)
  assert.ok(html.indexOf('data-board-item="1"') < html.indexOf('data-board-item="2"'))
  assert.ok(html.indexOf('data-board-item="2"') < html.indexOf('data-board-item="3"'))
  assert.ok(html.indexOf('data-board-item="3"') < html.indexOf('data-board-item="4"'))
  assert.doesNotMatch(state.boardDue({ due: '2026-12-01', status: 'Done' }), /Overdue|Due today/)
  assert.deepEqual(items.map(item => item.id), [3, 4, 2, 1])
})

test('review cards show the waiting period independently of due dates or later updates', () => {
  const state = context()
  const item = { status: 'In review', review_since: '2026-11-29T12:00:00', updated: '2026-12-02T10:00:00', due: '' }
  assert.match(state.boardReviewDue(item), /Review due since Nov 29 · 3 days/)
  assert.match(state.boardReviewDue({ ...item, review_since: '2026-12-01T12:00:00' }), /1 day</)
  assert.match(state.boardReviewDue({ ...item, review_since: '2026-12-02T12:00:00' }), /Review due since today/)
  assert.equal(state.boardReviewDue({ ...item, status: 'Done' }), '')
  assert.equal(state.boardReviewDue({ ...item, review_since: 'invalid' }), '')
  assert.equal(state.boardReviewDue({ ...item, review_since: null }), '')
})
