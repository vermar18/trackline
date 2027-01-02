import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

const source = readFileSync(new URL('./public/app.js', import.meta.url), 'utf8')
const navigation = source.slice(source.indexOf('async function editSubtask('), source.indexOf('function fillDrawer('))

test('saving a subtask restores the parent draft and pending comment while updating its child summary', () => {
  const parent = { id: 1, title: 'Parent', description: 'Unsaved parent edit', version: 3,
    _pendingUpdate: { kind: 'Comment', body: 'Unposted parent comment' },
    _draftImages: [{ previewUrl: 'blob:parent-draft' }], subtasks: [{ id: 2, title: 'Old child' }] }
  let released = 0
  let restored
  const dialog = { itemTrail: [parent], releaseDraft: () => released++ }
  const context = { $: () => dialog, fillDrawer: (item, redraw) => { restored = { item, redraw } } }
  runInNewContext(navigation, context)
  assert.equal(context.returnToParent({ id: 2, title: 'Updated child', version: 4 }), true)
  assert.equal(restored.item, parent)
  assert.equal(restored.redraw, true)
  assert.equal(restored.item.description, 'Unsaved parent edit')
  assert.equal(restored.item._pendingUpdate.body, 'Unposted parent comment')
  assert.equal(restored.item._draftImages[0].previewUrl, 'blob:parent-draft')
  assert.equal(restored.item.subtasks[0].title, 'Updated child')
  assert.equal(restored.item.version, 3)
  assert.equal(released, 1)
  assert.equal(context.returnToParent(), false)
  assert.equal(released, 1)
})

test('opening a subtask captures the latest parent draft and uses the shared review renderer', async () => {
  const parent = { id: 1, project: 'Billing', subtasks: [{ id: 2, title: 'Child' }] }
  const snapshot = { ...parent, description: 'Latest unsaved text' }
  const dialog = { open: true, ticket: parent, captureDraft: () => snapshot }
  let rendered
  const context = { $: () => dialog, api: async () => ({ id: 2, parent_id: 1, title: 'Child', events: [] }),
    fillDrawer: (item, redraw) => { rendered = { item, redraw } }, notify: () => {} }
  runInNewContext(navigation, context)
  await context.editSubtask(parent, 2)
  assert.equal(dialog.itemTrail[0], snapshot)
  assert.equal(rendered.item.id, 2)
  assert.equal(rendered.item._siblings, parent.subtasks)
  assert.equal(rendered.redraw, true)
  assert.equal(dialog.scrollTop, 0)
})

test('navigation waits for an in-flight image read without discarding the parent draft', () => {
  const parent = { id: 1, description: 'Unsaved parent text' }
  const dialog = { itemTrail: [parent], canNavigate: () => false }
  let message
  const context = { $: () => dialog, notify: value => { message = value }, fillDrawer: () => assert.fail('Should not navigate yet') }
  runInNewContext(navigation, context)
  assert.equal(context.returnToParent(), true)
  assert.equal(dialog.itemTrail[0], parent)
  assert.match(message, /image to finish/)
})

test('editing a linked dependency updates its summary without adding it as a child subtask', () => {
  const parent = { id: 46, parent_id: 36, description: 'Unsaved edit', dependencyIds: [39], subtasks: [],
    dependencies: [{ id: 39, parent_id: 36, title: 'Credit rules', status: 'To do' }] }
  let restored
  const dialog = { itemTrail: [parent], releaseDraft() {} }
  const context = { $: () => dialog, fillDrawer: item => { restored = item } }
  runInNewContext(navigation, context)
  context.returnToParent({ id: 39, parent_id: 36, title: 'Credit rules reviewed', status: 'Done' })
  assert.equal(restored.subtasks.length, 0)
  assert.equal(restored.dependencies[0].status, 'Done')
  assert.equal(restored.description, 'Unsaved edit')
})

test('selected dependencies appear in the review panel even when the item has no children', () => {
  const panelSource = source.slice(source.indexOf('function dependencyItems('), source.indexOf('async function editSubtask('))
  const context = { workspace: { items: [{ id: 38, title: 'Retention rules', status: 'Done', owner: 'Reviewer' }] },
    ref: id => 'TL-' + id, esc: value => String(value ?? ''), icon: () => '', shortDate: value => value,
    statusPill: value => `<span>${value}</span>` }
  runInNewContext(panelSource, context)
  const html = context.subtaskPanel({ id: 46, parent_id: 36, subtasks: [], dependencyIds: [39, 38],
    dependencies: [{ id: 39, title: 'Credit rules', status: 'To do', owner: 'Developer' }] })
  assert.match(html, /2 linked dependencies/)
  assert.match(html, /Depends on/)
  assert.match(html, /Credit rules/)
  assert.match(html, /Retention rules/)
  assert.match(html, /1 of 2 completed/)
  assert.match(html, /data-action="open-dependency"/)
  assert.doesNotMatch(html, /data-action="add-subtask"/)
  assert.doesNotMatch(html, /data-action="edit-subtask"/)
  const cleared = context.subtaskPanel({ dependencyIds: [], dependencies: [{ id: 39, title: 'Unselected item' }] })
  assert.doesNotMatch(cleared, /Unselected item/)
})

test('subtasks cannot open a nested creation form, but existing nested items remain accessible', async () => {
  let message
  const context = { notify: text => { message = text }, $: () => assert.fail('Creation must stop before accessing the dialog') }
  runInNewContext(navigation, context)
  await context.editSubtask({ id: 2, parent_id: 1 })
  assert.match(message, /Subtasks cannot contain other subtasks/)
  const panelSource = source.slice(source.indexOf('function dependencyItems('), source.indexOf('async function editSubtask('))
  const panel = { workspace: { items: [] }, ref: id => 'TL-' + id, esc: value => String(value ?? ''), icon: () => '', shortDate: String, statusPill: String }
  runInNewContext(panelSource, panel)
  assert.match(panel.subtaskPanel({ id: 2, parent_id: 1 }), /id="subtask-panel" hidden/)
  const html = panel.subtaskPanel({ id: 2, parent_id: 1, subtasks: [{ id: 3, title: 'Existing nested child', status: 'To do' }] })
  assert.match(html, /Existing nested child/)
  assert.match(html, /data-action="edit-subtask"/)
  assert.doesNotMatch(html, /data-action="add-subtask"/)
  assert.match(panel.subtaskPanel({ id: 1 }), /data-action="add-subtask"/)
})
