const source = 'https://kunavo.com/pricing.json'
const categories = ['text', 'image', 'video', 'audio']
const pageSize = 8
const idPattern = '^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$'
const idRegex = new RegExp(idPattern)
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }

export const tools = [
  {
    name: 'list_prices',
    description: 'Read public USD list prices for up to eight models, optionally by category. Pass next_offset as offset for another page. No account or billing data.',
    annotations,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        category: { type: 'string', enum: categories },
        offset: { type: 'integer', minimum: 0, maximum: 100000 }
      }
    }
  },
  {
    name: 'compare_prices',
    description: 'Look up one to four exact IDs from list_prices in the same public catalog snapshot. Compare only like billing units. Missing IDs are reported separately.',
    annotations,
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['ids'],
      properties: {
        ids: { type: 'array', minItems: 1, maxItems: 4, uniqueItems: true, items: { type: 'string', pattern: idPattern } }
      }
    }
  }
]

function object(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function valid(name, args) {
  if (!object(args)) return false
  if (name === 'list_prices') {
    return Object.keys(args).every(key => key === 'category' || key === 'offset') &&
      (args.category === undefined || categories.includes(args.category)) &&
      (args.offset === undefined || (Number.isSafeInteger(args.offset) && args.offset >= 0 && args.offset <= 100000))
  }
  if (name !== 'compare_prices' || Object.keys(args).length !== 1) return false
  const ids = args.ids
  return Array.isArray(ids) && ids.length > 0 && ids.length <= 4 &&
    new Set(ids).size === ids.length && ids.every(id => typeof id === 'string' && idRegex.test(id))
}

function amount(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw Error('Invalid price')
  return n
}

function textRate(r) {
  return {
    input: amount(r.input), output: amount(r.output),
    cache_read: r.cache_read == null ? null : amount(r.cache_read),
    cache_write: r.cache_write == null ? null : amount(r.cache_write)
  }
}

const units = {
  text: ['per_1m_tokens'],
  image: ['per_image', 'per_call'],
  video: ['per_call', 'per_second', 'per_minute'],
  audio: ['per_call', 'per_second', 'per_minute', 'per_character']
}

function price(p, category) {
  if (!units[category].includes(p.unit)) throw Error('Unexpected billing unit')
  if (p.unit === 'per_1m_tokens') {
    const t = p.long_context
    if (t != null && (!Number.isSafeInteger(t.above_input_tokens) || t.above_input_tokens < 1)) {
      throw Error('Invalid token threshold')
    }
    const tier = t == null ? null : { above_input_tokens: amount(t.above_input_tokens), ...textRate(t) }
    return { unit: p.unit, ...textRate(p), long_context: tier }
  }
  const t = p.tiers
  let tiers = null
  if (t != null) {
    if (!['resolution', 'rendering_speed'].includes(t.parameter) ||
        !Array.isArray(t.options) || !t.options.length || t.options.length > 64) throw Error('Invalid tiers')
    const options = t.options.map(option => {
      if (typeof option.id !== 'string' || !idRegex.test(option.id)) throw Error('Invalid tier')
      return { id: option.id, price_usd: amount(option.price_usd) }
    })
    if (new Set(options.map(o => o.id)).size !== options.length) throw Error('Duplicate tier')
    const selected = options.find(o => o.id === t.default)
    if (!selected || selected.price_usd !== p.per_unit) throw Error('Invalid default tier price')
    tiers = { parameter: t.parameter, default: t.default, options }
  }
  const d = p.duration_seconds
  const duration = d == null ? null : { min: amount(d.min), max: amount(d.max), default: amount(d.default) }
  if (duration && (duration.min > duration.default || duration.default > duration.max)) throw Error('Invalid duration')
  return { unit: p.unit, per_unit: amount(p.per_unit), tiers, duration_seconds: duration }
}

// All network access is here. Call arguments never enter the request.
async function catalog() {
  const response = await fetch(source, {
    method: 'GET', redirect: 'error', credentials: 'omit',
    headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000)
  })
  if (response.status !== 200 || !response.body) throw Error('Price catalog unavailable')
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 1024 * 1024) throw Error('Response too large')
    chunks.push(chunk)
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (data?.object !== 'pricing' || data.currency !== 'USD' || !Array.isArray(data.models) || !data.models.length) {
    throw Error('Unexpected price catalog')
  }
  const map = new Map()
  for (const m of data.models) {
    if (typeof m.id !== 'string' || !idRegex.test(m.id) || map.has(m.id) ||
        !categories.includes(m.category)) throw Error('Invalid model')
    const pricing = price(m.pricing, m.category)
    const row = { id: m.id, category: m.category, pricing }
    if (m.free != null || pricing.input === 0 || pricing.output === 0 || pricing.per_unit === 0) {
      row.eligibility = 'Check the source for conditions and usage limits. A zero rate does not imply unlimited access.'
    }
    map.set(m.id, row)
  }
  return map
}

export async function lookup(name, args) {
  if (!valid(name, args)) throw new TypeError('Invalid tool or arguments')
  const byId = await catalog()
  const common = { source, currency: 'USD', fetched_at: new Date().toISOString(),
    scope: 'Public USD list prices, possibly cached. Compare like units only. A long-context tier applies to the whole request above its threshold. Actual charges may be higher.' }
  if (name === 'list_prices') {
    const all = [...byId.values()].filter(m => !args.category || m.category === args.category)
    const offset = args.offset ?? 0
    const page = all.slice(offset, offset + pageSize)
    const next = offset + page.length
    return { ...common, total: all.length, next_offset: next < all.length ? next : null, models: page }
  }
  return { ...common, models: args.ids.filter(id => byId.has(id)).map(id => byId.get(id)),
    missing: args.ids.filter(id => !byId.has(id)) }
}
