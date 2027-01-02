import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import test from 'node:test'
import { createRequestHandler, readTicket, requireResolution, requireSubtasksDone, requireTopLevelParent, isArchived } from './server.mjs'
import { connectDatabase, mysqlConfig } from './database.mjs'
import { createAuth } from './auth.mjs'
import { encodeCSV, parseImport } from './public/csv.js'

const admin = { username: 'qa-admin', name: 'QA Admin', password: 'temporary admin test password' }
const mysqlTests = { skip: process.env.MYSQL_TEST === '1' ? false : 'Set MYSQL_TEST=1 with a disposable MySQL server.' }
const run = promisify(execFile)

test('review and completion require a nonblank resolution; earlier statuses do not', () => {
  for (const status of ['In review', 'Done']) {
    for (const resolution of ['', '  \n\t']) assert.throws(() => requireResolution(status, resolution), { status: 400 })
    assert.doesNotThrow(() => requireResolution(status, 'Verified the fix'))
  }
  for (const status of ['To do', 'In progress', 'Blocked']) assert.doesNotThrow(() => requireResolution(status, ''))
})

test('ticket read uses one query and preserves timeline and attachment ordering', async () => {
  let queries = 0
  const ticket = await readTicket({
    async one(sql, args) {
      queries++
      assert.deepEqual(args, [12])
      assert.match(sql, /JSON_ARRAYAGG/)
      return {
        id: 12, title: 'Ticket details',
        events: JSON.stringify([{ id: 1, body: 'Created' }, { id: 3, body: 'Comment' }]),
        images: [{ id: 4, filename: 'second.png' }, { id: 2, filename: 'first.png' }],
        dependencyIds: '[8,5]', dependencies: JSON.stringify([{ id: 8, title: 'Second dependency' }, { id: 5, title: 'First dependency' }]),
      }
    },
  }, 12)
  assert.equal(queries, 1)
  assert.equal(ticket.title, 'Ticket details')
  assert.deepEqual(ticket.events.map(event => event.id), [3, 1])
  assert.deepEqual(ticket.images.map(image => image.id), [2, 4])
  assert.deepEqual(ticket.dependencies.map(item => item.id), [5, 8])
  await assert.rejects(readTicket({ one: async () => undefined }, 404), { status: 404 })
})

test('only top-level work items can be parents of new subtasks', () => {
  assert.doesNotThrow(() => requireTopLevelParent({ id: 1, parent_id: null }))
  assert.doesNotThrow(() => requireTopLevelParent({ id: 1 }))
  assert.throws(() => requireTopLevelParent({ id: 2, parent_id: 1 }), error => {
    assert.equal(error.status, 400)
    assert.match(error.message, /Subtasks cannot contain other subtasks/)
    return true
  })
})

test('review transition requires all child subtasks done and reports their IDs', async () => {
  let calls = 0
  const connection = { async query(sql, args) {
    calls++
    assert.match(sql, /parent_id=\? AND status<>'Done'.*FOR UPDATE/)
    assert.deepEqual(args, [7])
    return [{ id: 12 }, { id: 105 }]
  } }
  await assert.rejects(requireSubtasksDone(connection, 7, 'To do', 'In review'), error => {
    assert.equal(error.status, 400)
    assert.equal(error.code, 'PENDING_SUBTASKS')
    assert.deepEqual(error.pendingSubtaskIds, [12, 105])
    assert.match(error.message, /TL-012, TL-105/)
    return true
  })
  for (const status of ['To do', 'In progress', 'Blocked', 'Done']) await requireSubtasksDone(connection, 7, 'To do', status)
  await requireSubtasksDone(connection, 7, 'In review', 'In review')
  assert.equal(calls, 1)
  await requireSubtasksDone({ query: async () => [] }, 7, 'Blocked', 'In review')
})

async function testDatabase(t) {
  const config = await mysqlConfig()
  const operator = connectDatabase(config)
  const database = 'trackline_test_' + randomUUID().replaceAll('-', '')
  t.after(async () => {
    try { await operator.execute('DROP DATABASE IF EXISTS ' + database) } finally { await operator.close() }
  })
  await operator.execute('CREATE DATABASE ' + database)
  const url = new URL(process.env.DATABASE_URL)
  url.pathname = '/' + database
  await run(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: url.href },
  })
  return { ...config, database }
}

async function start(config, { seed = true, signIn = true, publicOrigin, clock, projectNames = ['Billing', 'Platform', 'Design'] } = {}) {
  const db = connectDatabase(config)
  if (seed) {
    await createAuth(db).initializeAdmin(admin)
    await db.project.createMany({ data: projectNames.map(name => ({ name })) })
  }
  const server = createServer(createRequestHandler(db, { origin: publicOrigin, clock }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${server.address().port}`
  const client = () => {
    let cookie
    return {
    async request(path, method = 'GET', body, headers = {}) {
      const response = await fetch(origin + path, {
        method,
        headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { origin: publicOrigin || origin, 'content-type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const setCookie = response.headers.get('set-cookie')
      if (setCookie) cookie = setCookie.split(';')[0]
      return {
        status: response.status,
        data: (response.headers.get('content-type') || '').includes('application/json') ? await response.json() : await response.text(),
      }
    },
    cookie: () => cookie,
    }
  }
  const app = client()
  if (signIn) assert.equal((await app.request('/api/session', 'POST', admin)).status, 200)
  return { ...app, client, origin, async close() {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await db.close()
  } }
}

test('API keys support scoped CRUD, partial updates, pagination, archive access, revocation and expiry', mysqlTests, async t => {
  const config = await testDatabase(t)
  const app = await start(config)
  t.after(() => app.close())
  const db = connectDatabase(config)
  t.after(() => db.close())
  const raw = async (key, path, method = 'GET', body, headers = {}) => {
    const response = await fetch(app.origin + path, { method,
      headers: { ...(key ? { authorization: 'Bearer ' + key } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, data: await response.json() }
  }
  assert.equal((await raw(null, '/api/items')).status, 401)
  assert.equal((await app.request('/api/keys', 'POST', { name: 'Invalid', scope: 'admin' })).status, 400)
  assert.equal((await app.request('/api/keys', 'POST', { name: 'Invalid', expiresInDays: 0 })).status, 400)
  const read = await app.request('/api/keys', 'POST', { name: 'Read integration', scope: 'read' })
  const write = await app.request('/api/keys', 'POST', { name: 'Write integration', scope: 'write', expiresInDays: 1 })
  assert.equal(read.status, 201)
  assert.equal(write.status, 201)
  assert.match(read.data.key, /^tlk_[A-Za-z0-9_-]{43}$/)
  const list = await app.request('/api/keys')
  assert.equal(list.data.length, 2)
  assert.ok(list.data.every(key => !key.key && !key.hash))
  const stored = await db.one('SELECT hash FROM api_keys WHERE id=?', [write.data.id])
  assert.match(stored.hash, /^[a-f0-9]{64}$/)
  assert.notEqual(stored.hash, write.data.key)
  assert.equal((await raw(read.data.key, '/api/items', 'POST', { title: 'Forbidden', project: 'Billing' })).status, 403)
  assert.equal((await raw(write.data.key, '/api/keys')).status, 403)
  assert.equal((await raw(write.data.key, '/api/users', 'POST', {})).status, 403)
  assert.equal((await raw(write.data.key, '/api/projects', 'POST', { name: 'Forbidden' })).status, 403)
  assert.equal((await raw(write.data.key, '/api/items', 'GET', undefined, { 'x-api-key': read.data.key })).status, 400)
  assert.equal((await raw(null, '/api/items', 'GET', undefined, { authorization: 'Bearer invalid', cookie: app.cookie() })).status, 401)
  assert.equal((await raw(write.data.key, '/api/items', 'POST', {}, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await raw(null, '/api/items', 'POST', {}, { cookie: app.cookie() })).status, 415)
  const first = await raw(write.data.key, '/api/items', 'POST', { title: 'API invoice', project: 'Billing', description: 'Keep these details', owner: admin.name })
  assert.equal(first.status, 201)
  const second = await raw(write.data.key, '/api/items', 'POST', { title: 'API platform', project: 'Platform' })
  assert.equal(second.status, 201)
  const path = '/api/items/' + first.data.id
  assert.equal((await raw(null, path, 'GET', undefined, { 'x-api-key': read.data.key })).status, 200)
  assert.equal((await raw(read.data.key, '/api/projects')).data.projects.length, 3)
  assert.ok((await raw(read.data.key, '/api/members')).data.members.includes(admin.name))
  const page = await raw(read.data.key, '/api/items?limit=1')
  assert.equal(page.data.items.length, 1)
  assert.equal(page.data.nextCursor, first.data.id)
  const next = await raw(read.data.key, '/api/items?limit=1&after=' + page.data.nextCursor)
  assert.equal(next.data.items[0].id, second.data.id)
  assert.equal(next.data.nextCursor, null)
  assert.equal((await raw(read.data.key, '/api/items?project=Billing')).data.items.length, 1)
  assert.equal((await raw(read.data.key, '/api/items?limit=1000')).status, 400)
  assert.equal((await raw(read.data.key, '/api/items?status=invalid')).status, 400)
  const updated = await raw(write.data.key, path, 'PATCH', { version: first.data.version, title: 'Updated API invoice' })
  assert.equal(updated.status, 200)
  assert.equal(updated.data.description, first.data.description)
  assert.equal(updated.data.owner, admin.name)
  assert.ok(updated.data.events.some(event => event.actor.includes(admin.name)))
  assert.equal((await raw(write.data.key, path, 'PATCH', { version: first.data.version, title: 'Stale' })).status, 409)
  assert.equal((await raw(write.data.key, path, 'PATCH', { version: updated.data.version, status: 'In review' })).status, 400)
  const review = await raw(write.data.key, path, 'PATCH', { version: updated.data.version, status: 'In review', resolution: 'Verified from API' })
  assert.equal(review.status, 200)
  assert.equal((await raw(write.data.key, path + '/events', 'POST', { kind: 'Comment', body: 'API comment' })).status, 201)
  const done = await raw(write.data.key, path + '/status', 'PATCH', { version: review.data.version, status: 'Done' })
  assert.equal(done.status, 200)
  await db.execute('UPDATE items SET completed_at=? WHERE id=?', [new Date(Date.now() - 8 * 86400000).toISOString(), first.data.id])
  assert.equal((await raw(read.data.key, '/api/items?archived=only')).data.items[0].id, first.data.id)
  assert.equal((await raw(read.data.key, '/api/items')).data.items.length, 1)
  assert.equal((await raw(read.data.key, path)).data.archived, true)
  const subtask = await raw(write.data.key, '/api/items', 'POST', { title: 'API subtask', project: 'Billing', parentId: second.data.id })
  assert.equal(subtask.status, 201)
  assert.equal(subtask.data.project, 'Platform')
  assert.equal((await raw(read.data.key, '/api/items?parentId=' + second.data.id)).data.items[0].id, subtask.data.id)
  await db.execute('UPDATE api_keys SET expires=1 WHERE id=?', [read.data.id])
  assert.equal((await raw(read.data.key, path)).status, 401)
  assert.equal((await app.request('/api/keys/' + write.data.id, 'DELETE', {})).status, 200)
  assert.equal((await raw(write.data.key, path)).status, 401)
  assert.equal((await app.request('/api/keys/' + write.data.id, 'DELETE', {})).status, 200)
  const spec = await app.request('/openapi.json')
  assert.equal(spec.status, 200)
  assert.equal(spec.data.openapi, '3.1.0')
})

test('API creation retains all frontend fields, attachments and dropdown choices', mysqlTests, async t => {
  const config = await testDatabase(t)
  const app = await start(config)
  t.after(() => app.close())
  const key = (await app.request('/api/keys', 'POST', { name: 'Field parity QA', scope: 'write' })).data.key
  const request = async (path, method = 'GET', value) => {
    const response = await fetch(app.origin + path, { method, headers: { 'x-api-key': key, ...(value === undefined ? {} : { 'content-type': 'application/json' }) }, body: value === undefined ? undefined : JSON.stringify(value) })
    return { status: response.status, data: await response.json() }
  }
  const options = await request('/api/options')
  assert.equal(options.status, 200)
  assert.deepEqual(options.data.types, ['Feature', 'Bug', 'Fix', 'Task'])
  assert.deepEqual(options.data.priorities, ['Low', 'Medium', 'High', 'Urgent'])
  assert.ok(options.data.assignees.some(user => user.name === admin.name))
  const payload = { title: 'All frontend details', project: 'Billing', type: 'bug', AssignedTo: admin.name, team: 'Backend', status: 'in review', priority: 'high', dueDate: '2026-12-15', description: 'Screenshot and https://example.com details', resolution: 'Verified invoice totals', attachments: [{ filename: 'invoice.png', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ioAAAAASUVORK5CYII=' }] }
  const created = await request('/api/items', 'POST', payload)
  assert.equal(created.status, 201)
  const saved = (await request('/api/items/' + created.data.id)).data
  for (const field of ['title', 'project', 'team', 'description', 'resolution']) assert.equal(saved[field], payload[field])
  assert.equal(saved.owner, admin.name)
  assert.equal(saved.type, 'Bug')
  assert.equal(saved.status, 'In review')
  assert.equal(saved.priority, 'High')
  assert.equal(saved.due, payload.dueDate)
  assert.equal(saved.images[0].filename, 'invoice.png')
  assert.equal((await fetch(app.origin + '/api/images/' + saved.images[0].id, { headers: { 'x-api-key': key } })).status, 200)
  const updated = await request('/api/items/' + saved.id, 'PATCH', { version: saved.version, assignedTo: '', attachments: [{ ...payload.attachments[0], filename: 'second.png' }] })
  assert.equal(updated.status, 200)
  assert.equal(updated.data.owner, '')
  assert.equal(updated.data.images.length, 2)
  for (const type of ['feature', 'fix', 'task']) {
    const result = await request('/api/items', 'POST', { title: type, project: 'Billing', type })
    assert.equal(result.status, 201)
    assert.equal(result.data.type.toLowerCase(), type)
  }
  assert.equal((await request('/api/items', 'POST', { title: 'Conflict', project: 'Billing', owner: 'A', assignedTo: 'B' })).status, 400)
  assert.equal((await request('/api/items', 'POST', { title: 'Unknown field', project: 'Billing', imageUrl: 'ignored before' })).status, 400)
})

test('API keys are owner-managed and password changes and resets revoke them', mysqlTests, async t => {
  const config = await testDatabase(t)
  const app = await start(config)
  t.after(() => app.close())
  const member = { username: 'api-member', name: 'API Member', password: 'temporary API member password' }
  assert.equal((await app.request('/api/users', 'POST', member)).status, 201)
  const client = app.client()
  assert.equal((await client.request('/api/session', 'POST', member)).status, 200)
  assert.equal((await client.request('/api/keys', 'POST', { name: 'Premature' })).status, 403)
  const password = 'updated API member password'
  assert.equal((await client.request('/api/password', 'POST', { currentPassword: member.password, password })).status, 200)
  const key = await client.request('/api/keys', 'POST', { name: 'Member integration', scope: 'write' })
  assert.equal(key.status, 201)
  assert.equal((await app.request('/api/keys')).data.length, 0)
  assert.equal((await app.request('/api/keys/' + key.data.id, 'DELETE', {})).status, 404)
  const authorized = () => fetch(app.origin + '/api/items', { headers: { 'x-api-key': key.data.key } })
  assert.equal((await authorized()).status, 200)
  assert.equal((await client.request('/api/password', 'POST', { currentPassword: password, password: 'another API member password' })).status, 200)
  assert.equal((await authorized()).status, 401)
  const next = await client.request('/api/keys', 'POST', { name: 'Next integration' })
  assert.equal(next.status, 201)
  assert.equal((await app.request('/api/users/api-member/password', 'POST', { password: 'reset API member password' })).status, 200)
  assert.equal((await fetch(app.origin + '/api/items', { headers: { authorization: 'Bearer ' + next.data.key } })).status, 401)
})

test('archive migration recovers completion history and safely backfills legacy Done items', mysqlTests, async t => {
  const config = await testDatabase(t)
  const app = await start(config)
  t.after(() => app.close())
  const db = connectDatabase(config)
  t.after(() => db.close())
  const make = async (title, status) => (await app.request('/api/items', 'POST', { title, project: 'Billing', status, resolution: 'Verified' })).data
  const recorded = await make('Recorded completion', 'Done')
  const legacy = await make('Legacy completed item', 'Done')
  const reopened = await make('Reopened item', 'In progress')
  await db.execute("UPDATE items SET updated='2026-12-02T12:00:00.000Z'")
  await db.execute('INSERT INTO events(item_id,kind,actor,body,minutes,at) VALUES(?,?,?,?,?,?)', [recorded.id, 'Updated', 'QA', 'Status: In review → Done', 0, '2026-11-20T12:00:00.000Z'])
  await db.execute('INSERT INTO events(item_id,kind,actor,body,minutes,at) VALUES(?,?,?,?,?,?)', [recorded.id, 'Updated', 'QA', 'Status: In progress → Done', 0, '2026-11-25T12:00:00.000Z'])
  await db.execute('INSERT INTO events(item_id,kind,actor,body,minutes,at) VALUES(?,?,?,?,?,?)', [recorded.id, 'Comment', 'QA', 'Status: In progress → Done', 0, '2026-12-01T12:00:00.000Z'])
  await db.execute('ALTER TABLE items DROP COLUMN completed_at')
  const sql = readFileSync(new URL('./prisma/migrations/20261203000100_completion_archive/migration.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '')
  for (const statement of sql.split(';').filter(statement => statement.trim())) await db.execute(statement)
  assert.equal((await db.one('SELECT completed_at FROM items WHERE id=?', [recorded.id])).completed_at, '2026-11-25T12:00:00.000Z')
  assert.equal((await db.one('SELECT completed_at FROM items WHERE id=?', [legacy.id])).completed_at, '2026-12-02T12:00:00.000Z')
  assert.equal((await db.one('SELECT completed_at FROM items WHERE id=?', [reopened.id])).completed_at, null)
})

test('Done items archive after seven days, preserve history and reopen with a fresh completion clock', mysqlTests, async t => {
  const config = await testDatabase(t)
  let time = new Date('2026-12-01T12:00:00.000Z')
  const app = await start(config, { clock: () => time })
  t.after(() => app.close())
  const created = await app.request('/api/items', 'POST', { title: 'Archive lifecycle', project: 'Billing', resolution: 'Verified' })
  const path = '/api/items/' + created.data.id
  assert.equal(created.data.completed_at, null)
  const done = await app.request(path + '/status?summary=1', 'PATCH', { status: 'Done', version: created.data.version })
  assert.equal(done.status, 200)
  assert.equal(done.data.completed_at, time.toISOString())
  time = new Date('2026-12-07T12:00:00.000Z')
  assert.equal((await app.request(path + '/events', 'POST', { kind: 'Comment', body: 'Follow-up after completion' })).status, 201)
  assert.equal((await app.request(path)).data.archived, false)
  time = new Date('2026-12-08T12:00:00.000Z')
  const archived = (await app.request(path)).data
  assert.equal(archived.archived, true)
  assert.equal(archived.completed_at, done.data.completed_at)
  assert.ok(archived.events.some(event => event.body === 'Follow-up after completion'))
  assert.equal((await app.request('/api/workspace')).data.items.find(item => item.id === archived.id).archived, true)
  const reopened = await app.request(path + '/status?summary=1', 'PATCH', { status: 'In progress', version: archived.version })
  assert.equal(reopened.status, 200)
  assert.equal(reopened.data.completed_at, null)
  assert.equal(reopened.data.archived, false)
  const finishedAgain = await app.request(path, 'PATCH', { ...reopened.data, status: 'Done' })
  assert.equal(finishedAgain.status, 200)
  assert.equal(finishedAgain.data.completed_at, time.toISOString())
  assert.equal(finishedAgain.data.archived, false)
  time = new Date('2026-12-09T12:00:00.000Z')
  const edited = await app.request(path, 'PATCH', { ...finishedAgain.data, description: 'Added final notes' })
  assert.equal(edited.status, 200)
  assert.equal(edited.data.completed_at, finishedAgain.data.completed_at)
  const createdDone = await app.request('/api/items', 'POST', { title: 'Created done', project: 'Billing', status: 'Done', resolution: 'Verified' })
  assert.equal(createdDone.status, 201)
  assert.equal(createdDone.data.completed_at, time.toISOString())
  assert.equal(createdDone.data.archived, false)
})

test('subtasks preserve assignment, dependencies and independent progress', mysqlTests, async t => {
  const config = await testDatabase(t)
  const app = await start(config)
  t.after(() => app.close())
  const create = async value => app.request('/api/items', 'POST', { project: 'Billing', ...value })
  const parent = (await create({ title: 'Release integration' })).data
  const a = (await create({ title: 'Backend endpoint', parentId: parent.id, owner: 'QA Admin', team: 'Backend', due: '2026-12-01' })).data
  const b = (await create({ title: 'UI integration', parentId: parent.id, team: 'Frontend', dependencyIds: [a.id] })).data
  assert.equal(b.parent_id, parent.id)
  assert.deepEqual(b.dependencyIds, [a.id])
  assert.equal(b.dependencies[0].id, a.id)
  assert.equal(b.dependencies[0].title, a.title)
  const path = id => '/api/items/' + id
  let detail = (await app.request(path(parent.id))).data
  assert.equal(detail.subtasks.length, 2)
  assert.equal(detail.subtasks[0].team, 'Backend')
  assert.equal(detail.subtasks[0].owner, 'QA Admin')
  assert.deepEqual(detail.subtasks[1].dependencyIds, [a.id])
  assert.equal((await app.request(path(a.id), 'PATCH', { ...a, dependencyIds: [b.id] })).status, 400)
  assert.equal((await app.request(path(a.id), 'PATCH', { ...a, dependencyIds: [a.id] })).status, 400)
  const other = (await create({ title: 'Other release' })).data
  const foreign = (await create({ title: 'Other task', parentId: other.id })).data
  assert.equal((await app.request(path(a.id), 'PATCH', { ...a, dependencyIds: [foreign.id] })).status, 400)
  assert.equal((await create({ title: 'Bad dependency', parentId: parent.id, dependencyIds: [999999] })).status, 400)
  assert.equal((await create({ title: 'Missing parent', parentId: 999999 })).status, 404)
  const completed = await app.request(path(a.id), 'PATCH', { ...a, status: 'Done', resolution: 'API verified' })
  assert.equal(completed.status, 200)
  assert.equal((await app.request(path(a.id), 'PATCH', { ...a, team: 'Updated' })).status, 409)
  detail = (await app.request(path(parent.id))).data
  assert.equal(detail.subtasks[0].status, 'Done')
  assert.equal(detail.status, 'To do')
  assert.equal(detail.version, parent.version)
  const workspace = (await app.request('/api/workspace')).data
  const summary = workspace.items.find(item => item.id === parent.id)
  assert.equal(summary.subtask_count, 2)
  assert.equal(summary.subtask_done, 1)
  assert.equal(workspace.items.find(item => item.id === b.id).parent_id, parent.id)
  const saved = await app.request(path(b.id), 'PATCH', { ...b, dependencyIds: [], owner: 'QA Admin' })
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.data.dependencyIds, [])
  assert.match(saved.data.events[0].body, /dependencies/)
  const racingDependencies = await Promise.all([
    app.request(path(a.id), 'PATCH', { ...completed.data, dependencyIds: [b.id] }),
    app.request(path(b.id), 'PATCH', { ...saved.data, dependencyIds: [a.id] }),
  ])
  assert.deepEqual(racingDependencies.map(result => result.status).sort(), [200, 400])
})

test('nested subtask creation is rejected for sessions and API keys without saving an item', mysqlTests, async t => {
  const app = await start(await testDatabase(t))
  t.after(() => app.close())
  const parent = (await app.request('/api/items', 'POST', { title: 'Parent', project: 'Billing' })).data
  const child = (await app.request('/api/items', 'POST', { title: 'Child', project: 'Billing', parentId: parent.id })).data
  const body = { title: 'Forbidden nested task', project: 'Billing', parentId: child.id }
  const rejected = await app.request('/api/items', 'POST', body)
  assert.equal(rejected.status, 400)
  assert.match(rejected.data.error, /Subtasks cannot contain other subtasks/)
  const key = (await app.request('/api/keys', 'POST', { name: 'Nested task regression', scope: 'write' })).data.key
  const response = await fetch(app.origin + '/api/items', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal(response.status, 400)
  assert.match((await response.json()).error, /Subtasks cannot contain other subtasks/)
  const workspace = (await app.request('/api/workspace')).data
  assert.equal(workspace.items.length, 2)
  const detail = (await app.request('/api/items/' + child.id)).data
  assert.equal(detail.parent_id, parent.id)
  assert.equal(detail.subtasks.length, 0)
  assert.equal(detail.events.length, 1)
  assert.equal((await app.request('/api/items/' + child.id, 'PATCH', { ...detail, title: 'Editable subtask' })).status, 200)
})

test('review blocks pending subtasks through board, form and key API without changing data', mysqlTests, async t => {
  const app = await start(await testDatabase(t))
  t.after(() => app.close())
  const create = async value => (await app.request('/api/items', 'POST', { project: 'Billing', ...value })).data
  const parent = await create({ title: 'Review gate', resolution: 'Verified work' })
  const child = await create({ title: 'Pending child', parentId: parent.id, status: 'In progress' })
  const reviewing = await create({ title: 'Reviewing child', parentId: parent.id, status: 'In review', resolution: 'Verified' })
  const done = await create({ title: 'Done child', parentId: parent.id, status: 'Done', resolution: 'Verified' })
  const path = '/api/items/' + parent.id
  const key = (await app.request('/api/keys', 'POST', { name: 'Review gate test', scope: 'write' })).data.key
  const keyPatch = async body => {
    const response = await fetch(app.origin + path, { method: 'PATCH', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: response.status, data: await response.json() }
  }
  for (const result of [
    await app.request(path + '/status?summary=1', 'PATCH', { version: parent.version, status: 'In review' }),
    await app.request(path + '/status', 'PATCH', { version: parent.version, status: 'In review' }),
    await app.request(path, 'PATCH', { ...parent, status: 'In review', update: { kind: 'Comment', body: 'Must not be posted' } }),
    await keyPatch({ version: parent.version, status: 'In review' }),
  ]) {
    assert.equal(result.status, 400)
    assert.equal(result.data.code, 'PENDING_SUBTASKS')
    assert.deepEqual(result.data.pendingSubtaskIds, [child.id, reviewing.id])
    assert.ok(!result.data.pendingSubtaskIds.includes(done.id))
  }
  let current = (await app.request(path)).data
  assert.equal(current.version, parent.version)
  assert.equal(current.status, 'To do')
  assert.equal(current.events.length, 4)
  for (const task of [child, reviewing]) assert.equal((await app.request('/api/items/' + task.id, 'PATCH', { ...task, status: 'Done', resolution: 'Verified' })).status, 200)
  for (const suffix of ['/status?summary=1', '/status', '']) {
    const result = await app.request(path + suffix, 'PATCH', { ...current, status: 'In review' })
    assert.equal(result.status, 200)
    current = (await app.request(path)).data
    assert.equal(current.status, 'In review')
    current = (await app.request(path, 'PATCH', { ...current, status: 'In progress' })).data
  }
  assert.equal((await keyPatch({ version: current.version, status: 'In review' })).status, 200)
})

test('only admins can change existing item projects, including subtasks, without changing links', mysqlTests, async t => {
  const app = await start(await testDatabase(t))
  t.after(() => app.close())
  const parent = (await app.request('/api/items', 'POST', { title: 'Parent', project: 'Billing' })).data
  const sibling = (await app.request('/api/items', 'POST', { title: 'Dependency', project: 'Billing', parentId: parent.id })).data
  const child = (await app.request('/api/items', 'POST', { title: 'Child', project: 'Billing', parentId: parent.id, dependencyIds: [sibling.id], description: 'Keep description' })).data
  const moved = await app.request('/api/items/' + child.id, 'PATCH', { ...child, project: 'Platform' })
  assert.equal(moved.status, 200)
  assert.equal(moved.data.project, 'Platform')
  assert.equal(moved.data.parent_id, parent.id)
  assert.deepEqual(moved.data.dependencyIds, [sibling.id])
  assert.equal(moved.data.description, child.description)
  assert.match(moved.data.events[0].body, /Project: Billing → Platform/)
  assert.equal((await app.request('/api/items/' + parent.id)).data.project, 'Billing')
  assert.equal((await app.request('/api/items/' + child.id, 'PATCH', { ...moved.data, project: 'Missing' })).status, 400)
  assert.equal((await app.request('/api/items/' + child.id, 'PATCH', { ...child, project: 'Design' })).status, 409)
  const teammate = { username: 'project-member', name: 'Project Member', password: 'temporary project test password' }
  await app.request('/api/users', 'POST', teammate)
  const member = app.client()
  await member.request('/api/session', 'POST', teammate)
  await member.request('/api/password', 'POST', { currentPassword: teammate.password, password: 'replacement project test password' })
  assert.equal((await member.request('/api/items/' + child.id, 'PATCH', { ...moved.data, project: 'Design' })).status, 403)
  const edited = await member.request('/api/items/' + child.id, 'PATCH', { ...moved.data, title: 'Member edit' })
  assert.equal(edited.status, 200)
  assert.equal(edited.data.project, 'Platform')
  const movedParent = await app.request('/api/items/' + parent.id, 'PATCH', { ...parent, project: 'Design' })
  assert.equal(movedParent.status, 200)
  assert.equal((await app.request('/api/items/' + child.id)).data.project, 'Platform')
})

test('an issue preserves discussion, time, resolution and history across restart', mysqlTests, async t => {
  const config = await testDatabase(t)
  let app = await start(config)
  t.after(() => app.close())
  assert.match((await app.request('/')).data, /Trackline/)
  const created = await app.request('/api/items', 'POST', { title: 'Fix invoice', project: 'Billing', type: 'Bug' })
  assert.equal(created.status, 201)
  const { id } = created.data
  const path = '/api/items/' + id
  assert.equal((await app.request(path + '/events', 'POST', { kind: 'Comment', body: 'Reproduced the issue.' })).status, 201)
  assert.equal((await app.request(path + '/events', 'POST', { kind: 'Work log', body: 'Reviewed invoice samples.', minutes: 25 })).status, 201)
  assert.equal((await app.request(path + '/events', 'POST', { kind: 'Work log', body: 'Invalid log', minutes: 0 })).status, 400)
  assert.equal((await app.request(path, 'PATCH', { ...created.data, status: 'Done' })).status, 400)
  const edits = await Promise.all([1, 2].map(() => app.request(path, 'PATCH', { ...created.data, status: 'Done', resolution: 'Verified invoice totals.' })))
  assert.deepEqual(edits.map(edit => edit.status).sort(), [200, 409])
  assert.equal((await app.request(path, 'PATCH', { ...created.data, owner: 'Another editor' })).status, 409)
  await app.close()
  app = await start(config, { seed: false })
  const reopened = (await app.request(path)).data
  assert.equal(reopened.status, 'Done')
  assert.equal(reopened.resolution, 'Verified invoice totals.')
  assert.deepEqual(reopened.events.map(event => event.kind), ['Updated', 'Work log', 'Comment', 'Created'])
  assert.equal(reopened.events[1].minutes, 25)
  assert.match(reopened.events[0].body, /To do → Done/)
})

function csvRows() {
  return parseImport('\uFEFFTitle,Project,Type,Description\r\n"Review ""A"", then B",Platform,bug,"Line 1\r\nLine 2"\r\n')
}

test('CSV parses Excel quoting and escapes formula cells', () => {
  const rows = csvRows()
  assert.equal(rows[0].title, 'Review "A", then B')
  assert.equal(rows[0].type, 'Bug')
  assert.equal(rows[0].description, 'Line 1\r\nLine 2')
  assert.throws(() => parseImport('Title,Project\n"Unclosed,Project'))
  assert.match(encodeCSV([['=2+2']]), /^"'=/)
})

test('CSV import rejects a bad batch before saving any rows', mysqlTests, async t => {
  const app = await start(await testDatabase(t))
  t.after(() => app.close())
  const rows = csvRows()
  const badBatch = await app.request('/api/import', 'POST', [...rows, { title: 'Invalid due date', project: 'Platform', due: '2026-02-30' }])
  assert.equal(badBatch.status, 400)
  assert.match(badBatch.data.error, /Record 2/)
  assert.equal((await app.request('/api/workspace')).data.items.length, 0)
  assert.deepEqual(await app.request('/api/import', 'POST', rows), { status: 201, data: { count: 1 } })
  const added = (await app.request('/api/workspace')).data
  assert.equal(added.items[0].title, rows[0].title)
  assert.equal(added.activity[0].kind, 'Imported')
})

test('a single super admin provisions team accounts and members must replace temporary passwords', mysqlTests, async t => {
  const app = await start(await testDatabase(t), { signIn: false })
  t.after(() => app.close())
  assert.equal((await app.request('/')).status, 200)
  assert.equal((await app.request('/api/workspace')).status, 401)
  assert.equal((await app.request('/api/session', 'POST', admin, { origin: 'https://unrelated.example' })).status, 415)
  assert.equal((await app.request('/api/session', 'POST', { ...admin, password: 'wrong' })).status, 401)
  assert.equal((await app.request('/api/session', 'POST', admin)).status, 200)
  assert.deepEqual((await app.request('/api/workspace')).data.items, [])
  const teammate = { username: 'QA-Member', name: 'QA Member', password: 'temporary member test password', role: 'admin' }
  assert.deepEqual(await app.request('/api/users', 'POST', teammate), {
    status: 201, data: { username: 'qa-member', name: 'QA Member', role: 'member', mustChangePassword: true },
  })
  assert.equal((await app.request('/api/users', 'POST', teammate)).status, 409)
  const member = app.client()
  assert.equal((await member.request('/api/session', 'POST', teammate)).data.mustChangePassword, true)
  const firstSession = member.cookie()
  assert.equal((await member.request('/api/workspace')).status, 403)
  assert.equal((await member.request('/api/password', 'POST', { currentPassword: teammate.password, password: teammate.password })).status, 400)
  const password = 'replacement member test password'
  assert.equal((await member.request('/api/password', 'POST', { currentPassword: teammate.password, password })).data.mustChangePassword, false)
  assert.equal((await member.request('/api/session', 'GET', undefined, { cookie: firstSession })).status, 401)
  assert.equal((await member.request('/api/users')).status, 403)
  assert.equal((await member.request('/api/users', 'POST', teammate)).status, 403)
  assert.equal((await member.request('/api/projects', 'POST', { name: 'Another project' })).status, 403)
  const created = await member.request('/api/items', 'POST', { title: 'Test', project: 'Billing' })
  assert.equal(created.status, 201)
  assert.equal(created.data.events[0].actor, 'QA Member (@qa-member)')
  assert.equal((await app.request('/api/workspace')).data.items[0].id, created.data.id)
  assert.equal((await app.request('/api/users/qa-admin/password', 'POST', { password })).status, 404)
  assert.equal((await app.request('/api/users/qa-member/password', 'POST', { password: teammate.password })).status, 200)
  assert.equal((await member.request('/api/workspace')).status, 401)
  assert.equal((await member.request('/api/session', 'POST', { ...teammate, password })).status, 401)
  assert.equal((await member.request('/api/session', 'POST', teammate)).data.mustChangePassword, true)
  assert.equal((await app.request('/api/session', 'DELETE', {})).status, 200)
  assert.equal((await app.request('/api/workspace')).status, 401)
})

test('projects are managed centrally and board status moves preserve ticket details and history', mysqlTests, async t => {
  const app = await start(await testDatabase(t), { projectNames: [] })
  t.after(() => app.close())
  assert.deepEqual((await app.request('/api/workspace')).data.projects, [])
  const draft = { title: 'Fix invoice', project: 'Billing', type: 'Bug', description: 'Existing description' }
  assert.equal((await app.request('/api/items', 'POST', draft)).status, 400)
  assert.equal((await app.request('/api/projects', 'POST', { name: ' Billing ' })).status, 201)
  assert.equal((await app.request('/api/projects', 'POST', { name: 'billing' })).status, 409)
  assert.deepEqual((await app.request('/api/workspace')).data.projects, ['Billing'])
  assert.equal((await app.request('/api/import', 'POST', [draft, { ...draft, project: 'Missing' }])).status, 400)
  assert.deepEqual((await app.request('/api/workspace')).data.items, [])
  const created = await app.request('/api/items', 'POST', { ...draft, project: 'billing' })
  assert.equal(created.status, 201)
  assert.equal(created.data.project, 'Billing')
  const path = '/api/items/' + created.data.id
  const moved = await app.request(path + '/status', 'PATCH', { status: 'In progress', version: created.data.version, description: 'Ignored' })
  assert.equal(moved.status, 200)
  assert.equal(moved.data.status, 'In progress')
  assert.equal(moved.data.description, draft.description)
  assert.match(moved.data.events[0].body, /To do → In progress/)
  assert.equal((await app.request(path + '/status', 'PATCH', { status: 'Blocked', version: created.data.version })).status, 409)
  const compact = await app.request(path + '/status?summary=1', 'PATCH', { status: 'Blocked', version: moved.data.version })
  assert.equal(compact.status, 200)
  assert.equal(compact.data.status, 'Blocked')
  assert.equal(compact.data.version, moved.data.version + 1)
  assert.equal(compact.data.events, undefined)
  assert.equal(compact.data.images, undefined)
  assert.equal(compact.data.description, draft.description)
  assert.equal((await app.request(path + '/status?summary=1', 'PATCH', { status: 'In review', version: moved.data.version })).status, 409)
  const history = (await app.request(path)).data
  assert.match(history.events[0].body, /In progress → Blocked/)
  assert.equal((await app.request(path + '/status', 'PATCH', { status: 'Done', version: compact.data.version })).status, 400)
  assert.equal((await app.request(path + '/status?summary=1', 'PATCH', { status: 'Done', version: compact.data.version })).status, 400)
  assert.equal((await app.request(path + '/status', 'PATCH', { status: 'In review', version: compact.data.version })).status, 400)
  assert.equal((await app.request(path + '/status?summary=1', 'PATCH', { status: 'In review', version: compact.data.version })).status, 400)
  assert.equal((await app.request(path, 'PATCH', { ...compact.data, status: 'In review', resolution: '   ' })).status, 400)
  const reviewed = await app.request(path, 'PATCH', { ...compact.data, status: 'In review', resolution: 'Ready for verification' })
  assert.equal(reviewed.status, 200)
  assert.equal(reviewed.data.status, 'In review')
  assert.equal(reviewed.data.review_since, reviewed.data.updated)
  assert.equal((await app.request('/api/workspace')).data.items.find(item => item.id === reviewed.data.id).review_since, reviewed.data.review_since)
  assert.equal((await app.request(path, 'PATCH', { ...reviewed.data, status: 'Done', resolution: 'Verified' })).status, 200)
})

test('deployed HTTPS origin issues a secure same-origin session', mysqlTests, async t => {
  const config = await testDatabase(t)
  const app = await start(config, { publicOrigin: 'https://tracker.example.com', signIn: false })
  t.after(() => app.close())
  const db = connectDatabase(config)
  try {
    await assert.rejects(createAuth(db).initializeAdmin({ ...admin, username: 'another-admin' }), { status: 409 })
  } finally { await db.close() }
  assert.equal((await app.request('/api/session', 'POST', admin, { origin: 'https://other.example.com' })).status, 415)
  assert.equal((await app.request('/api/session', 'POST', admin)).status, 200)
  assert.match(app.cookie(), /^__Host-trackline=/)
  assert.deepEqual((await app.request('/api/workspace')).data.items, [])
})

test('creating a work item with description images stores and serves images', mysqlTests, async t => {
  const app = await start(await testDatabase(t))
  t.after(() => app.close())
  const sampleImage = {
    filename: 'screenshot.png',
    mimeType: 'image/png',
    data: Buffer.from('fake-png-data').toString('base64'),
  }
  const created = await app.request('/api/items', 'POST', {
    title: 'Item with screenshot',
    project: 'Design',
    description: 'See the attached screenshot',
    images: [sampleImage],
  })
  assert.equal(created.status, 201)
  assert.equal(created.data.images.length, 1)
  assert.equal(created.data.images[0].filename, 'screenshot.png')
  const imageId = created.data.images[0].id
  const imgRes = await app.request(`/api/images/${imageId}`)
  assert.equal(imgRes.status, 200)
  assert.equal(imgRes.data, 'fake-png-data')
})

test('large images upload in small retryable parts and save atomically with a comment', mysqlTests, async t => {
  const config = await testDatabase(t)
  const app = await start(config)
  t.after(() => app.close())
  const db = connectDatabase(config)
  t.after(() => db.close())
  const created = (await app.request('/api/items', 'POST', { title: 'Upload regression', project: 'Design' })).data
  const original = Buffer.alloc(6_000_000, 23)
  const encoded = original.toString('base64')
  const uploadId = randomUUID()
  const parts = Math.ceil(encoded.length / 524288)
  const path = '/api/items/' + created.id
  const data = encoded.slice(0, 524288)
  assert.equal((await app.request('/api/uploads/' + uploadId + '/0', 'PUT', { data })).status, 200)
  assert.equal((await app.request('/api/uploads/' + uploadId + '/0', 'PUT', { data })).status, 200)
  const payload = {
    ...created,
    newImages: [{ uploadId, parts, filename: 'large.png', mimeType: 'image/png' }],
    update: { kind: 'Comment', body: 'Verified the attached invoice screenshots.' },
  }
  assert.equal((await app.request(path, 'PATCH', payload)).status, 400)
  const unchanged = (await app.request(path)).data
  assert.equal(unchanged.images.length, 0)
  assert.equal(unchanged.events.length, 1)
  for (let part = 1; part < parts; part++) {
    assert.equal((await app.request('/api/uploads/' + uploadId + '/' + part, 'PUT',
      { data: encoded.slice(part * 524288, (part + 1) * 524288) })).status, 200)
  }
  assert.equal((await app.request(path, 'PATCH', { ...payload, version: 0 })).status, 409)
  const saved = await app.request(path, 'PATCH', payload)
  assert.equal(saved.status, 200)
  assert.equal(saved.data.images.length, 1)
  assert.equal(saved.data.images[0].size, original.length)
  assert.equal(saved.data.events[0].body, payload.update.body)
  const image = await db.one('SELECT data FROM item_images WHERE item_id=?', [created.id])
  assert.deepEqual(Buffer.from(image.data), original)
  assert.equal((await db.one('SELECT COUNT(*) AS total FROM image_uploads')).total, 0)
})

