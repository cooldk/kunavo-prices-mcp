import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { data, mock, requests } from './fixture.mjs'
import { lookup } from '../prices.mjs'
const unsupported = [
  'list_models', 'chat', 'generate_image', 'edit_image', 'generate_video', 'generate_music',
  'get_task', 'get_usage', 'get_balance', 'read_file', 'fetch', 'constructor', '__proto__'
]

test('invalid calls make zero requests, even with file or URL parameters', async () => {
  mock()
  for (const name of unsupported) await assert.rejects(lookup(name, {}))
  for (const args of [null, [], { offset: -1 }, { offset: 0.5 }, { offset: '0' }, { category: 'other' },
    { file: 'synthetic-file' }, { url: 'https://example.invalid' }, { prompt: 'synthetic' },
    JSON.parse('{"__proto__":{}}')]) await assert.rejects(lookup('list_prices', args))
  for (const args of [{}, { ids: [] }, { ids: ['a', 'a'] }, { ids: [1] }, { ids: [''] },
    { ids: ['a', 'b', 'c', 'd', 'e'] }, { ids: ['a'], path: 'x' }]) await assert.rejects(lookup('compare_prices', args))
  assert.equal(requests, 0)
})

test('one fixed GET per valid query, pagination and local filtering', async () => {
  mock()
  const first = await lookup('list_prices', { category: 'text' })
  assert.equal(first.total, 9)
  assert.equal(first.models.length, 8)
  assert.equal(first.models[0].pricing.input, 0)
  assert.equal(first.next_offset, 8)
  const last = await lookup('list_prices', { category: 'text', offset: first.next_offset })
  assert.equal(last.models[0].id, 'example-8')
  assert.equal(last.next_offset, null)
  assert.equal(requests, 2)
})

test('compares in caller order, including context, media units and missing IDs', async () => {
  mock()
  const result = await lookup('compare_prices', { ids: ['clip', 'example-1', 'photo', 'unknown'] })
  assert.deepEqual(result.models.map(x => x.id), ['clip', 'example-1', 'photo'])
  assert.equal(result.models[0].pricing.duration_seconds.max, 10)
  assert.equal(result.models[1].pricing.long_context.above_input_tokens, 100000)
  assert.equal(result.models[2].pricing.tiers.default, '1K')
  assert.deepEqual(result.missing, ['unknown'])
  assert.ok(!JSON.stringify(result).includes('unrelated-data'))
  assert.equal(requests, 1)
})

test('rejects redirects, bad data, errors, oversized responses and ambiguous prices', async () => {
  for (const code of [301, 302, 307, 308, 401, 500]) {
    mock(data, code)
    await assert.rejects(lookup('list_prices', {}))
    assert.equal(requests, 1)
  }
  for (const bad of ['not json', 'x'.repeat(1024 * 1024 + 1), {}, { ...data, currency: 'EUR' },
    { ...data, models: [data.models[0], data.models[0]] },
    { ...data, models: [{ ...data.models[0], pricing: { ...data.models[0].pricing, input: -1 } }] }]) {
    mock(bad)
    await assert.rejects(lookup('list_prices', {}))
  }
})

test('stdio rejects every full-server tool even if a synthetic key is present', () => {
  const init = { method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }
  const messages = [init, { method: 'notifications/initialized' }, { method: 'tools/list' },
    ...unsupported.map(name => ({ method: 'tools/call', params: { name, arguments: { file: 'synthetic-file' } } })),
    { method: 'tools/call', params: { name: 'compare_prices', arguments: { ids: ['example-1'] } } },
    { method: 'tools/call', params: { name: 'list_prices', arguments: { path: 'synthetic-file' } } },
    { method: 'resources/read', params: { uri: 'file:///nonexistent' } }, { method: 'ping' }]
  const input = messages.map((msg, id) => JSON.stringify({ jsonrpc: '2.0', id: id === 1 ? undefined : id, ...msg })).join('\n') + '\n'
  for (const present of [false, true]) {
    const child = spawnSync(process.execPath, ['--import', './test/fixture.mjs', './server.mjs'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), input, encoding: 'utf8', timeout: 10000,
      env: present ? { KUNAVO_API_KEY: 'fixture-no-value', KUNAVO_BASE_URL: 'https://example.invalid' } : {}
    })
    assert.equal(child.status, 0)
    assert.equal(child.stderr, '')
    assert.doesNotMatch(child.stdout, /fixture-no-value|synthetic-file|unrelated-data/)
    const out = child.stdout.trim().split('\n').map(line => JSON.parse(line))
    assert.equal(out.length, messages.length - 1)
    assert.deepEqual(out[1].result.tools.map(t => t.name), ['list_prices', 'compare_prices'])
    assert.ok(out[1].result.tools.every(t => t.annotations.readOnlyHint))
    for (const item of out.slice(2, -4)) assert.equal(item.error.code, -32602)
    assert.equal(JSON.parse(out.at(-4).result.content[0].text).models[0].id, 'example-1')
    assert.equal(out.at(-3).error.code, -32602)
    assert.equal(out.at(-2).error.code, -32601)
    assert.deepEqual(out.at(-1).result, {})
  }
})

test('rejects inconsistent units, duplicate tiers, incorrect defaults and fractional token boundaries', async () => {
  const image = data.models.find(m => m.category === 'image')
  const text = data.models[0]
  const tiers = image.pricing.tiers
  for (const row of [
    { ...text, pricing: image.pricing },
    { ...image, pricing: { ...image.pricing, per_unit: 0.05 } },
    { ...image, pricing: { ...image.pricing, tiers: { ...tiers, options: [...tiers.options, { id: '1K', price_usd: 0.05 }] } } },
    { ...text, pricing: { ...text.pricing, long_context: { ...text.pricing.long_context, above_input_tokens: 1.5 } } }
  ]) {
    mock({ ...data, models: [row] })
    await assert.rejects(lookup('list_prices', {}))
  }
})

test('preserves additional time and character units and warns about zero-rate conditions', async () => {
  mock({ ...data, models: [
    { id: 'spoken', category: 'audio', pricing: { unit: 'per_minute', per_unit: 0.01 } },
    { id: 'speech', category: 'audio', pricing: { unit: 'per_character', per_unit: 0.00001 } },
    data.models[0]
  ] })
  const result = await lookup('list_prices', {})
  assert.equal(result.models[0].pricing.unit, 'per_minute')
  assert.equal(result.models[1].pricing.per_unit, 0.00001)
  assert.match(result.models[2].eligibility, /limits/)
})
