const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { configureAppData } = require('../electron/app-data.cjs')

const scratch = path.resolve(__dirname, '../.tmp/app-data-tests')
fs.mkdirSync(scratch, { recursive: true })

function fixture() {
  const home = fs.mkdtempSync(path.join(scratch, 'profile-'))
  const paths = { appData: home }
  const app = {
    getPath: name => paths[name],
    setPath: (name, value) => { paths[name] = value },
    setAppLogsPath: value => { paths.logs = value },
  }
  return { home, paths, app }
}

test('Electron sessions and sidecar environment share the default Emulsion root', () => {
  const { home, paths, app } = fixture()
  const env = {}
  const root = configureAppData(app, env)
  assert.equal(root, path.join(home, 'Emulsion'))
  assert.equal(paths.userData, root)
  assert.equal(paths.sessionData, root)
  assert.equal(paths.logs, path.join(root, 'data', 'logs'))
  assert.equal(env.EMULSION_DATA_DIR, root)
  assert.equal(fs.statSync(root).isDirectory(), true)
})

test('an explicit root containing spaces and Unicode preserves existing profiles', () => {
  const { home, paths, app } = fixture()
  const root = path.join(home, '个人 数据')
  fs.mkdirSync(path.join(root, 'Partitions'), { recursive: true })
  const sentinel = path.join(root, 'Partitions', 'keep.txt')
  fs.writeFileSync(sentinel, 'existing profile')
  const env = { EMULSION_DATA_DIR: root }
  assert.equal(configureAppData(app, env), root)
  assert.equal(paths.sessionData, root)
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'existing profile')
})

test('invalid roots fail without selecting another location', () => {
  for (const root of ['', 'relative/profile', path.parse(scratch).root]) {
    const { home, app, paths } = fixture()
    assert.throws(() => configureAppData(app, { EMULSION_DATA_DIR: root }), /absolute|root|empty/i)
    assert.equal(paths.userData, undefined)
    assert.deepEqual(fs.readdirSync(home), [])
  }
  const { home, app } = fixture()
  const file = path.join(home, 'file')
  fs.writeFileSync(file, 'keep')
  assert.throws(() => configureAppData(app, { EMULSION_DATA_DIR: file }))
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep')
})

test('Windows current-drive paths are rejected before filesystem access', { skip: process.platform !== 'win32' }, t => {
  const { app, paths } = fixture()
  const mkdir = t.mock.method(fs, 'mkdirSync', () => {})
  for (const root of ['/profile', '\\profile']) {
    assert.throws(() => configureAppData(app, { EMULSION_DATA_DIR: root }), /absolute/i)
  }
  assert.equal(mkdir.mock.callCount(), 0)
  assert.equal(paths.userData, undefined)
})
