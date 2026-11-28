const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(path.join(__dirname, '../backend-src/app_platform_adapter_xiaohongshu.go'), 'utf8')
const expression = source.match(/const xhsLoginProfileExpr = `([\s\S]*?)`/)[1]
const signedIn = { guest: false, userId: 'user-fixture', redId: '123456789', nickname: '模拟账号', images: 'https://example.test/avatar.png' }

function profile(loggedIn, userInfo, hostname = 'www.xiaohongshu.com') {
  return JSON.parse(vm.runInNewContext(expression, {
    location: { hostname },
    window: { __INITIAL_STATE__: { user: { loggedIn: { value: loggedIn }, userInfo: { value: userInfo } } } },
  }))
}

test('游客有用户 ID 和 Cookie 也不能建号', () => {
  assert.deepEqual(profile(false, { userId: 'visitor-id', guest: true }), {})
  assert.deepEqual(profile(true, { ...signedIn, guest: true }), {})
  assert.deepEqual(profile(false, signedIn), {})
})

test('官网身份未就绪、资料缺字段或宿主不符时不建号', () => {
  for (const key of ['userId', 'nickname', 'redId']) {
    assert.deepEqual(profile(true, { ...signedIn, [key]: '' }), {})
    assert.deepEqual(profile(true, { ...signedIn, [key]: '  ' }), {})
  }
  assert.deepEqual(profile(true, { ...signedIn, guest: undefined }), {})
  assert.deepEqual(profile(undefined, undefined), {})
  assert.deepEqual(profile('true', signedIn), {})
  assert.deepEqual(profile(true, signedIn, 'creator.xiaohongshu.com'), {})
  assert.deepEqual(JSON.parse(vm.runInNewContext(expression, { location: { hostname: 'www.xiaohongshu.com' }, window: {} })), {})
})

test('官网明确登录且资料完整时提取小红书号', () => {
  assert.deepEqual(profile(true, signedIn), { name: '模拟账号', id: '123456789', avatar: signedIn.images })
})
