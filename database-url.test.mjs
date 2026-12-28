import assert from 'node:assert/strict'
import test from 'node:test'
import { databaseUrl } from './database-url.mjs'
import { mysqlConfig } from './database.mjs'

const base = 'mysql://test_user:placeholder@localhost:3306/test_schema?connection_limit=4'

test('raw database passwords round-trip through the migration URL and runtime driver without double encoding', async () => {
  const passwords = [
    'synthetic_#plus+cash$end', 'at@colon:slash/back\\question?hash#',
    'literal%23and%25', '100%literal', ' spaces at both ends ',
    `quotes'"and!()*[]{};=`, 'Unicode-密碼-é', '',
  ]
  for (const password of passwords) {
    const env = { DATABASE_URL: base, DATABASE_PASSWORD: password }
    const url = new URL(databaseUrl(env))
    assert.equal(decodeURIComponent(url.password), password)
    assert.equal(url.hostname, 'localhost')
    assert.equal(url.pathname, '/test_schema')
    assert.equal(url.searchParams.get('connection_limit'), '4')
    assert.equal((await mysqlConfig(env)).password, password)
    assert.equal((await mysqlConfig({ DATABASE_URL: url.href })).password, password)
  }
})

test('already encoded URL credentials decode once and keep plus signs literal', async () => {
  const env = { DATABASE_URL: 'mysql://test%40user:synthetic%23%2B%24%25%5C@localhost/test_schema' }
  const config = await mysqlConfig(env)
  assert.equal(config.user, 'test@user')
  assert.equal(config.password, 'synthetic#+$%\\')
  assert.equal((await mysqlConfig({ DATABASE_URL: 'mysql://test:plus+sign@localhost/test_schema' })).password, 'plus+sign')
})

test('invalid URLs and credential encodings fail with errors that do not contain credentials', () => {
  for (const value of ['mysql://test:private#fragment@localhost/test_schema', 'mysql://test:private%oops@localhost/test_schema', 'not-a-url-private']) {
    assert.throws(() => databaseUrl({ DATABASE_URL: value }), error => {
      assert.doesNotMatch(error.message, /private/)
      return true
    })
  }
})
