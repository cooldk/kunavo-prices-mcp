// Manual, credential-free smoke test for the exact v0.1.1 client command.
// POSIX Node 22+ with npx installed alongside node. No model requests.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'

const source = 'https://kunavo.com/pricing.json'
const commit = 'dc1e10307949e276fc8717fd13ab566ed838f4ff'
const archive = 'https://codeload.github.com/cooldk/kunavo-prices-mcp/tar.gz/' + commit
const args = ['--yes', '--ignore-scripts', archive]
const started = new Date().toISOString()
let step = 'public feed'
const home = await mkdtemp(join(tmpdir(), 'kunavo-public-prices-'))
let child
try {
  console.log(started, process.version, process.platform, process.arch)
  const response = await fetch(source, {
    headers: { Accept: 'application/json' }, method: 'GET', redirect: 'error',
    credentials: 'omit', signal: AbortSignal.timeout(10000)
  })
  assert.equal(response.status, 200)
  assert.ok(response.headers.get('content-type')?.includes('application/json'))
  const data = await response.json()
  assert.equal(data.object, 'pricing')
  assert.equal(data.currency, 'USD')
  assert.ok(Array.isArray(data.models) && data.models.length >= 2)
  console.log('GET', source, response.status, data.models.length, 'public price entries')
  step = 'install and initialize'
  const bin = dirname(process.execPath)
  console.log('npx', ...args)
  child = spawn(join(bin, 'npx'), args, {
    cwd: home, timeout: 60000, stdio: ['pipe', 'pipe', 'ignore'],
    env: { PATH: bin + ':/usr/bin:/bin', HOME: home, npm_config_update_notifier: 'false', npm_config_audit: 'false' }
  })
  const exit = once(child, 'close').catch(() => [1])
  child.stdin.on('error', () => {})
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const send = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  let sequence = 0
  async function call(method, params) {
    const id = ++sequence
    send({ id, method, params })
    const reply = await replies.next()
    assert.ok(!reply.done)
    const rpc = JSON.parse(reply.value)
    assert.ok(rpc.jsonrpc === '2.0' && rpc.id === id && !rpc.error && !rpc.result.isError)
    return rpc.result
  }
  const session = await call('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'price-feed-check', version: '1' }
  })
  assert.equal(session.serverInfo.name, 'kunavo-prices-mcp')
  assert.equal(session.serverInfo.version, '0.1.1')
  send({ method: 'notifications/initialized' })
  step = 'tool list'
  const listing = await call('tools/list', {})
  assert.deepEqual(listing.tools.map(t => t.name), ['list_prices', 'compare_prices'])
  assert.ok(listing.tools.every(t => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false))
  console.log('MCP', session.protocolVersion, 'v0.1.1, two read-only tools')
  async function prices(name, args) {
    step = name
    const result = await call('tools/call', { name, arguments: args })
    const doc = JSON.parse(result.content[0].text)
    assert.equal(doc.currency, 'USD')
    assert.equal(doc.source, source)
    assert.ok(doc.models.every(m => m.category === 'text' && m.pricing.unit === 'per_1m_tokens' &&
      Number.isFinite(m.pricing.input) && Number.isFinite(m.pricing.output)))
    return doc
  }
  const list = await prices('list_prices', { category: 'text' })
  assert.ok(list.models.length >= 2 && list.models.length <= 8)
  console.log('list_prices passed.', list.models.length, 'rows on first page of', list.total, 'text models')
  const ids = list.models.slice(0, 2).map(m => m.id)
  const both = await prices('compare_prices', { ids })
  assert.deepEqual(both.models.map(m => m.id), ids)
  assert.deepEqual(both.missing, [])
  console.log('compare_prices passed. Both selected IDs returned in order with USD token rates.')
  child.stdin.end()
  assert.equal((await exit)[0], 0)
  console.log('Public read completed at', new Date().toISOString())
} catch (error) {
  console.error('Check failed at', step, error.cause?.code || error.code || error.name)
  process.exitCode = 1
} finally {
  if (child && child.exitCode === null) child.kill()
  await rm(home, { recursive: true, force: false })
}
