// selectTools：静态白名单 → 只留名单内的；空名单 → 整台 server 放行（动态目录）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { requireTools, selectTools } from '../dist/mcp/select-tools.js'

test('keeps only the tools named in a static whitelist', () => {
  const tools = {
    emission_zine_read_spread: { id: 1 },
    emission_zine_submit_operations: { id: 2 },
    emission_desktop_page_read_context: { id: 3 },
  }
  const selected = selectTools(tools, [
    { name: 'emission', tools: ['zine_read_spread'] },
    { name: 'emission_desktop', tools: ['page_read_context'] },
  ])
  assert.deepEqual(Object.keys(selected), ['emission_zine_read_spread', 'emission_desktop_page_read_context'])
})

test('an empty whitelist means the whole server, not nothing', () => {
  const tools = {
    extensions_list_agent_skills: { id: 1 },
    extensions_mcp_srv1_search_notes: { id: 2 },
    emission_zine_read_spread: { id: 3 },
  }
  const selected = selectTools(tools, [
    { name: 'extensions', tools: [] },
    { name: 'emission', tools: ['zine_read_spread'] },
  ])
  assert.deepEqual(Object.keys(selected), [
    'extensions_list_agent_skills',
    'extensions_mcp_srv1_search_notes',
    'emission_zine_read_spread',
  ])
})

test('longest server name wins when prefixes overlap', () => {
  const tools = {
    a_b_tool: { from: 'a_b' },
    a_c_tool: { from: 'a' },
  }
  const selected = selectTools(tools, [
    { name: 'a', tools: ['c_tool'] },
    { name: 'a_b', tools: ['tool'] },
  ])
  assert.deepEqual(Object.keys(selected), ['a_b_tool', 'a_c_tool'])
})

test('tools from unknown servers are dropped', () => {
  const tools = { other_tool: {}, emission_zine_read_spread: {} }
  const selected = selectTools(tools, [{ name: 'emission', tools: ['zine_read_spread'] }])
  assert.deepEqual(Object.keys(selected), ['emission_zine_read_spread'])
})

test('required tools are checked against discovery after whitelist filtering', () => {
  const servers = [{ name: 'emulsion_desktop', tools: ['photos_context'] }]
  const tools = selectTools({ emulsion_desktop_photos_context: {}, emulsion_desktop_run_command: {} }, servers)
  assert.doesNotThrow(() => requireTools(tools, servers.map(server => server.name), ['photos_context']))
  assert.throws(() => requireTools(tools, ['emulsion_desktop'], ['run_command']), /run_command/)
  assert.throws(() => requireTools({}, ['emulsion_desktop'], ['photos_context']), /photos_context/)
})

test('required tools retain dynamic MCP namespaces with overlapping server names', () => {
  const tools = { a_b_mcp_notes_search: {} }
  assert.doesNotThrow(() => requireTools(tools, ['a', 'a_b'], ['mcp_notes_search']))
  assert.throws(() => requireTools(tools, ['a', 'a_b'], ['b_mcp_notes_search']), /b_mcp_notes_search/)
})
