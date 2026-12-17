import test from 'node:test'
import assert from 'node:assert/strict'

import {
  agentToolPermissionAction,
  isNavigationKeyPress,
  resolveAgentToolMutation,
  summarizeAgentToolArguments,
} from '../renderer/src/lib/agent/permission-policy.ts'

test('read-only 拒绝一切业务写入，但放行只读', () => {
  assert.equal(agentToolPermissionAction('read-only', 'none'), 'allow')
  assert.equal(agentToolPermissionAction('read-only', 'commits-directly'), 'forbid')
  assert.equal(agentToolPermissionAction('read-only', 'undoable-batch'), 'forbid')
  assert.equal(agentToolPermissionAction('read-only', 'user-confirmed'), 'forbid')
})

test('confirm 档：自带确认的工具不再叠加第二张卡，其余写入先问', () => {
  assert.equal(agentToolPermissionAction('confirm', 'none'), 'allow')
  assert.equal(agentToolPermissionAction('confirm', 'user-confirmed'), 'self-confirmed')
  assert.equal(agentToolPermissionAction('confirm', 'commits-directly'), 'ask')
  assert.equal(agentToolPermissionAction('confirm', 'undoable-batch'), 'ask')
})

test('full-access 放行所有已登记变更', () => {
  for (const mutation of ['none', 'commits-directly', 'undoable-batch', 'user-confirmed']) {
    assert.equal(agentToolPermissionAction('full-access', mutation), 'allow', mutation)
  }
})

test('纯导航按键不算写入，带修饰键的键盘操作仍按写入处理', () => {
  assert.equal(isNavigationKeyPress({ key: 'ArrowDown' }), true)
  assert.equal(isNavigationKeyPress({ key: 'PageUp', shiftKey: true }), true)
  assert.equal(isNavigationKeyPress({ key: 'ArrowDown', ctrlKey: true }), false)
  assert.equal(isNavigationKeyPress({ key: 'Backspace' }), false)
  assert.equal(isNavigationKeyPress({ key: 'Enter' }), false)
  assert.equal(isNavigationKeyPress({ key: 'a' }), false)

  assert.equal(resolveAgentToolMutation('editor_press_key', { key: 'ArrowLeft' }, 'commits-directly'), 'none')
  assert.equal(resolveAgentToolMutation('editor_press_key', { key: 'Backspace' }, 'commits-directly'), 'commits-directly')
  assert.equal(resolveAgentToolMutation('editor_apply_format', {}, 'commits-directly'), 'commits-directly')
})

test('审批摘要截断长文本并报原长', () => {
  const long = 'a'.repeat(300)
  const summary = summarizeAgentToolArguments('editor_set_content', { content: long })
  assert.match(summary, /共 300 字符/)
  assert.ok(summary.length < long.length)
})

test('zine 提交按操作数量与类型摘要', () => {
  const summary = summarizeAgentToolArguments('zine_submit_operations', {
    baseRevision: 'r1',
    operations: [{ type: 'insert_text' }, { type: 'move_element' }],
  })
  assert.match(summary, /即将提交 2 项跨页操作/)
  assert.match(summary, /insert_text、move_element/)
})

test('对象参数只报字段数，不倾倒正文', () => {
  assert.equal(summarizeAgentToolArguments('x', { a: 1, b: 2 }), 'a: 1 · b: 2')
  assert.match(summarizeAgentToolArguments('x', { payload: { a: 1, b: 2 } }), /payload: 2 个字段/)
})
