import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

const source = readFileSync(new URL('./public/theme.js', import.meta.url), 'utf8')
function browser({ dark = false, saved = null, unavailable = false } = {}) {
  const handlers = {}
  const svg = {}, toggle = {
    attributes: {}, querySelector: () => svg,
    setAttribute(name, value) { this.attributes[name] = value },
    addEventListener(name, callback) { this[name] = callback },
  }
  const root = { dataset: {}, style: {} }
  const media = { matches: dark, addEventListener: (name, callback) => { handlers.media = callback } }
  let stored = saved
  const state = {
    document: {
      documentElement: root,
      getElementById: id => id === 'theme-toggle' ? toggle : null,
      querySelector: () => ({ setAttribute() {} }),
      addEventListener: (name, callback) => { handlers[name] = callback },
    },
    window: {
      matchMedia: () => media,
      addEventListener: (name, callback) => { handlers[name] = callback },
    },
    localStorage: {
      getItem() { if (unavailable) throw new Error('Storage disabled'); return stored },
      setItem(key, value) { if (unavailable) throw new Error('Storage disabled'); stored = value },
    },
  }
  runInNewContext(source, state)
  return { root, media, toggle, handlers, stored: () => stored, setStored: value => { stored = value } }
}

test('appearance defaults to the system before page initialization and tracks system changes', () => {
  const app = browser({ dark: true })
  assert.equal(app.root.dataset.theme, 'dark')
  assert.equal(app.root.style.colorScheme, 'dark')
  app.handlers.DOMContentLoaded()
  assert.equal(app.toggle.attributes['aria-checked'], 'true')
  app.media.matches = false
  app.handlers.media()
  assert.equal(app.root.dataset.theme, 'light')
})

test('one click toggles themes, saves the override and keeps switch state accessible', () => {
  const app = browser({ dark: false })
  app.handlers.DOMContentLoaded()
  app.toggle.click()
  assert.equal(app.root.dataset.theme, 'dark')
  assert.equal(app.stored(), 'dark')
  assert.equal(app.toggle.attributes['aria-checked'], 'true')
  assert.equal(app.toggle.title, 'Switch to light theme')
  app.handlers.media()
  assert.equal(app.root.dataset.theme, 'dark')
  app.toggle.click()
  assert.equal(app.root.dataset.theme, 'light')
  app.media.matches = true
  app.handlers.media()
  assert.equal(app.root.dataset.theme, 'light')
  assert.equal(app.toggle.attributes['aria-checked'], 'false')
  assert.equal(app.stored(), 'light')
  assert.equal(browser({ dark: true, saved: 'light' }).root.dataset.theme, 'light')
})

test('themes handle unavailable storage, invalid preferences, cross-tab changes and storage clearing', () => {
  const restricted = browser({ dark: true, unavailable: true })
  restricted.handlers.DOMContentLoaded()
  restricted.toggle.click()
  assert.equal(restricted.root.dataset.theme, 'light')
  const app = browser({ saved: 'invalid', dark: true })
  assert.equal(app.root.dataset.theme, 'dark')
  app.setStored('light')
  app.handlers.storage({ key: 'trackline.theme' })
  assert.equal(app.root.dataset.theme, 'light')
  app.setStored(null)
  app.handlers.storage({ key: null })
  assert.equal(app.root.dataset.theme, 'dark')
})
