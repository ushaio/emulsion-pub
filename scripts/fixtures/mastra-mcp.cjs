const { createInterface } = require('node:readline')

const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  const request = JSON.parse(line)
  if (request.id === undefined) return
  let result
  switch (request.method) {
    case 'initialize':
      result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'packaging-check', version: '1.0.0' } }
      break
    case 'tools/list':
      result = { tools: [{ name: 'echo', description: 'Echo test input', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] }
      break
    case 'tools/call':
      if (request.params.name !== 'echo' || typeof request.params.arguments.text !== 'string') throw new Error('Invalid test tool call')
      result = { content: [{ type: 'text', text: `MCP result: ${request.params.arguments.text}` }] }
      break
    case 'ping':
      result = {}
      break
    default:
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } }) + '\n')
      return
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n')
})
