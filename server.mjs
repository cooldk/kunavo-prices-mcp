#!/usr/bin/env node
import { once } from 'node:events'
import { lookup, tools } from './prices.mjs'

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })
const invalid = id => fail(id, -32602, 'Invalid parameters')
let initialized = false

async function handle(msg) {
  if (!object(msg) || msg.jsonrpc !== '2.0') return fail(null, -32600, 'Invalid request')
  if (!('method' in msg) && ('result' in msg || 'error' in msg)) return
  if (typeof msg.method !== 'string') return fail(null, -32600, 'Invalid request')
  if (!Object.hasOwn(msg, 'id')) return
  const { id, method, params = {} } = msg
  if (!Number.isSafeInteger(id) && typeof id !== 'string') return fail(null, -32600, 'Invalid request')
  if (!object(params)) return invalid(id)
  const success = result => ({ jsonrpc: '2.0', id, result })
  if (method === 'ping') return success({})
  if (method === 'initialize') {
    if (typeof params.protocolVersion !== 'string') return invalid(id)
    initialized = true
    return success({
      protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'kunavo-prices-mcp', version: '0.1.1' }
    })
  }
  if (!initialized) return fail(id, -32002, 'Initialize first')
  if (method === 'tools/list') return success({ tools })
  if (method !== 'tools/call') return fail(id, -32601, 'Method not found')
  if (!tools.some(t => t.name === params.name) ||
      !Object.keys(params).every(k => ['name', 'arguments', '_meta'].includes(k))) return invalid(id)
  try {
    const result = await lookup(params.name, Object.hasOwn(params, 'arguments') ? params.arguments : {})
    return success({ content: [{ type: 'text', text: JSON.stringify(result) }] })
  } catch (e) {
    if (e instanceof TypeError && e.message === 'Invalid tool or arguments') return invalid(id)
    return success({ isError: true, content: [{ type: 'text', text: 'Public pricing is unavailable or has an unsupported format.' }] })
  }
}

// Bound retained input even when a client never sends a newline.
async function* lines() {
  let line = ''
  let oversized = false
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf('\n', start)
      if (!oversized) line += chunk.slice(start, end === -1 ? chunk.length : end)
      if (line.length > 65536) { oversized = true; line = '' }
      if (end === -1) break
      if (oversized || line.trim()) yield oversized ? null : line
      line = ''
      oversized = false
      start = end + 1
    }
  }
}

for await (const line of lines()) {
  let reply
  try {
    reply = line === null ? fail(null, -32600, 'Frame too large') : await handle(JSON.parse(line))
  } catch {
    reply = fail(null, -32700, 'Parse error')
  }
  if (reply && !process.stdout.write(JSON.stringify(reply) + '\n')) await once(process.stdout, 'drain')
}
