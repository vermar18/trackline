import assert from 'node:assert/strict'
import test from 'node:test'
import { apiItemInput } from './server.mjs'

test('API creation maps frontend names and accepts dropdown values regardless of case', () => {
  const original = { title: 'Invoice', project: 'Billing', AssignedTo: 'QA Member', dueDate: '2026-12-15', type: 'bug', status: 'in review', priority: 'high', attachments: [{ filename: 'sample.png', data: 'base64' }] }
  const value = apiItemInput(original)
  assert.equal(value.owner, original.AssignedTo)
  assert.equal(value.due, original.dueDate)
  assert.equal(value.type, 'Bug')
  assert.equal(value.status, 'In review')
  assert.equal(value.priority, 'High')
  assert.deepEqual(value.images, original.attachments)
  assert.ok(!Object.hasOwn(value, 'AssignedTo'))
  assert.equal(original.type, 'bug')
  for (const type of ['feature', 'bug', 'fix', 'task']) assert.equal(apiItemInput({ type }).type.toLowerCase(), type)
})

test('API updates add attachments and reject unsupported fields or conflicting aliases', () => {
  const attachments = [{ filename: 'sample.png', data: 'base64' }]
  assert.deepEqual(apiItemInput({ version: 2, assignedTo: '', attachments }, true), { version: 2, owner: '', newImages: attachments })
  assert.throws(() => apiItemInput({ owner: 'A', assignedTo: 'B' }), { status: 400 })
  assert.throws(() => apiItemInput({ assignedTo: 'A', AssignedTo: 'B' }), { status: 400 })
  assert.throws(() => apiItemInput({ imageUrl: 'ignored before' }), { status: 400 })
  assert.throws(() => apiItemInput({ type: 'incident' }), { status: 400 })
  assert.throws(() => apiItemInput([]), { status: 400 })
  assert.deepEqual(apiItemInput({ owner: 'A', assignedTo: 'A' }), { owner: 'A' })
})
