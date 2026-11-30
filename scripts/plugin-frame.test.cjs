const test = require('node:test')
const assert = require('node:assert/strict')
const { blockPluginNavigation } = require('../electron/plugin-frame.cjs')
const isAppOrigin = raw => new URL(raw).origin === 'http://127.0.0.1:47901'
const plugin = { url: 'http://127.0.0.1:47901/__plugin-ui/text-preview/index.html' }
const app = { url: 'http://127.0.0.1:47901/' }

test('plugin documents cannot navigate themselves or redirect into a network-enabled document', () => {
  for (const fields of [{ frame: plugin }, { initiator: plugin }, { frame: plugin, url: 'data:text/html,hello' }, { frame: plugin, url: plugin.url }]) {
    let blocked = false
    blockPluginNavigation({ ...fields, preventDefault() { blocked = true } }, isAppOrigin)
    assert.equal(blocked, true)
  }
})

test('host can mount a new plugin frame and ordinary application navigation is unaffected', () => {
  for (const fields of [{ frame: null, initiator: app, url: plugin.url }, { frame: app, url: app.url }, { frame: { url: 'https://example.com/__plugin-ui/text-preview/index.html' } }]) {
    let blocked = false
    blockPluginNavigation({ ...fields, preventDefault() { blocked = true } }, isAppOrigin)
    assert.equal(blocked, false)
  }
})
