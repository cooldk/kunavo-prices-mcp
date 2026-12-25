// Test-only synthetic price response. This preload never opens a socket.
import assert from 'node:assert/strict'
export const data = {
  object: 'pricing', currency: 'USD', internal: 'unrelated-data',
  models: [
    ...Array.from({ length: 9 }, (_, n) => ({
      id: 'example-' + n, category: 'text', secret: 'unrelated-data',
      pricing: {
        unit: 'per_1m_tokens', input: n, output: 10, cache_read: 0.2, cache_write: null,
        long_context: { above_input_tokens: 100000, input: 2, output: 20, cache_read: 0.4 }
      }
    })),
    { id: 'photo', category: 'image', pricing: { unit: 'per_image', per_unit: 0.02,
      tiers: { parameter: 'resolution', default: '1K', options: [{ id: '1K', price_usd: 0.02 }] } } },
    { id: 'clip', category: 'video', pricing: { unit: 'per_second', per_unit: 0.04,
      duration_seconds: { min: 2, default: 5, max: 10 } } },
    { id: 'audio', category: 'audio', pricing: { unit: 'per_call', per_unit: 0.1 } }
  ]
}
export let requests = 0
export function mock(body = data, status = 200) {
  requests = 0
  globalThis.fetch = async (url, opts) => {
    requests++
    assert.equal(url, 'https://kunavo.com/pricing.json')
    assert.equal(opts.method, 'GET')
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.credentials, 'omit')
    assert.deepEqual(opts.headers, { Accept: 'application/json' })
    assert.equal(opts.body, undefined)
    assert.ok(opts.signal instanceof AbortSignal)
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  }
}
mock()
