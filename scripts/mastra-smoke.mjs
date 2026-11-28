import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'

const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII='
const toolText = 'bundled MCP tool executed'

export async function checkMastraTurns(baseURL, token, node) {
  let calls = 0
  let toolResults = 0
  let modelError
  const model = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/v1/chat/completions')
      let body = ''
      for await (const chunk of request) body += chunk
      const payload = JSON.parse(body)
      assert.equal(payload.model, 'packaging-check')
      assert.equal(payload.stream, true)
      calls++
      const toolResult = payload.messages.find((message) => message.role === 'tool')
      const tool = payload.tools?.find((entry) => entry.function.name === 'fixture_echo')
      let delta = { role: 'assistant', content: 'Bundled model response' }
      let reason = 'stop'
      if (toolResult) {
        assert.ok(JSON.stringify(toolResult.content).includes(`MCP result: ${toolText}`))
        toolResults++
        delta = { role: 'assistant', content: 'Bundled tool response' }
      } else if (tool) {
        assert.ok(JSON.stringify(payload.messages).includes(`data:image/png;base64,${image}`))
        delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'call_packaging', type: 'function', function: { name: tool.function.name, arguments: JSON.stringify({ text: toolText }) } }] }
        reason = 'tool_calls'
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunk = (choices, usage) => ({ id: `packaging-${calls}`, object: 'chat.completion.chunk', created: 1, model: payload.model, choices, ...(usage && { usage }) })
      for (const data of [
        chunk([{ index: 0, delta, finish_reason: null }]),
        chunk([{ index: 0, delta: {}, finish_reason: reason }]),
        chunk([], { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }),
      ]) response.write(`data: ${JSON.stringify(data)}\n\n`)
      response.end('data: [DONE]\n\n')
    } catch (error) {
      modelError = error
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: error.message } }))
    }
  })
  await new Promise((resolve, reject) => {
    model.once('error', reject)
    model.listen(0, '127.0.0.1', resolve)
  })
  const headers = { Authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  async function run(extra = {}) {
    const response = await fetch(`${baseURL}/run`, {
      method: 'POST', headers, signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({ version: 1, baseURL: `http://127.0.0.1:${model.address().port}/v1`, model: 'packaging-check', task: 'Run the packaging check', maxSteps: 3, ...extra }),
    })
    assert.equal(response.status, 200)
    const events = (await response.text()).split(/\r?\n/).filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)))
    if (modelError) throw modelError
    return events
  }
  try {
    const plain = await run()
    assert.ok(plain.some((event) => event.kind === 'message_final' && event.text === 'Bundled model response'), JSON.stringify(plain))
    assert.equal(plain.at(-1).stopReason, 'completed')
    const events = await run({
      images: [{ mediaType: 'image/png', data: image }],
      requiredTools: ['echo'],
      mcpServers: [{ name: 'fixture', command: node, args: [fileURLToPath(new URL('./fixtures/mastra-mcp.cjs', import.meta.url))], env: {}, tools: ['echo'] }],
    })
    assert.ok(events.some((event) => event.kind === 'tool_call'), JSON.stringify(events))
    assert.ok(events.some((event) => event.kind === 'message_final' && event.text === 'Bundled tool response'), JSON.stringify(events))
    assert.equal(events.at(-1).stopReason, 'completed')
    assert.equal(toolResults, 1)
    assert.equal(calls, 3)
    const missing = await run({ requiredTools: ['missing_tool'] })
    assert.ok(missing.some((event) => event.kind === 'error' && event.error.includes('missing_tool')))
    assert.equal(calls, 3, '必需工具缺失时不得调用模型')
  } finally {
    try {
      const response = await fetch(`${baseURL}/mcp/reload`, { method: 'POST', headers, signal: AbortSignal.timeout(5000) })
      assert.equal(response.status, 200)
      await response.arrayBuffer()
    } finally {
      model.closeAllConnections()
      await new Promise((resolve) => model.close(resolve))
    }
  }
}
