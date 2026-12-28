import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import test from 'node:test'
import { http } from 'viem'
import { fetchRead, isReadMethod } from '../site/read-fetch.js'

const url = 'https://rpc.invalid/'
const rpc = (method = 'eth_chainId', id = 0) => ({ jsonrpc: '2.0', method, id })
const init = (body = rpc(), options) => ({
  method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  credentials: 'omit', redirect: 'error', ...options,
})
const transient = (status, after) => new Response('provider reply', {
  status, headers: after === undefined ? {} : { 'Retry-After': after },
})

function clock(t) {
  const delays = []
  const original = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    if (ms < 500 || ms > 3000) return original(fn, ms, ...args)
    delays.push(ms)
    return original(fn, 0, ...args)
  })
  return delays
}

test('the entire viem batch is replayed unchanged and only discarded bodies are cancelled', async t => {
  const delays = clock(t)
  const discarded = [transient(408), transient(503)]
  let last
  const fetch = t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const index = fetch.mock.callCount()
    if (index < 2) return discarded[index]
    last = Response.json(JSON.parse(body).map(({ id, method }) => ({
      jsonrpc: '2.0', id, result: method === 'eth_chainId' ? '0x133a4' : '0x1',
    })))
    return last
  })
  const transport = http(url, { fetchFn: fetchRead, retryCount: 0, batch: { batchSize: 8 },
    fetchOptions: { redirect: 'error', credentials: 'omit' } })({})
  assert.deepEqual(await Promise.all([
    transport.request({ method: 'eth_chainId' }),
    transport.request({ method: 'eth_gasPrice', params: [] }),
  ]), ['0x133a4', '0x1'])
  assert.equal(fetch.mock.callCount(), 3)
  assert.deepEqual(delays, [500, 1000])
  assert.ok(discarded.every(r => r.bodyUsed))
  assert.ok(last.bodyUsed)
  const first = fetch.mock.calls[0].arguments[1]
  assert.equal(JSON.parse(first.body).length, 2)
  assert.ok(first.signal)
  for (const { arguments: [endpoint, options] } of fetch.mock.calls) {
    assert.equal(endpoint, url)
    assert.equal(options.signal, first.signal)
    assert.equal(options.body, first.body)
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
  }
})

test('limits attempts even on persistent 5xx and keeps the last response readable', async t => {
  const delays = clock(t)
  const responses = [transient(500), transient(502), transient(504)]
  const fetch = t.mock.method(globalThis, 'fetch', async () => responses[fetch.mock.callCount()])
  const controller = new AbortController()
  const result = await fetchRead(url, init(rpc(), { signal: controller.signal }))
  assert.equal(result, responses[2])
  assert.equal(result.status, 504)
  assert.equal(await result.text(), 'provider reply')
  assert.ok(responses.slice(0, 2).every(r => r.bodyUsed))
  assert.deepEqual(delays, [500, 1000])
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})

test('honors delta seconds and HTTP dates without exceeding the aggregate delay budget', async t => {
  const delays = clock(t)
  const now = Date.UTC(2026, 0, 1)
  t.mock.method(Date, 'now', () => now)
  const responses = [
    transient(429, '1'), transient(503, new Date(now + 2000).toUTCString()), new Response('ok'),
    transient(429, '2'), transient(429, '2'),
    transient(429, '4'), transient(429, new Date(now + 4000).toUTCString()), transient(429, 'later'),
  ]
  const fetch = t.mock.method(globalThis, 'fetch', async () => responses[fetch.mock.callCount()])
  assert.equal(await fetchRead(url, init()), responses[2])
  assert.deepEqual(delays, [1000, 2000])
  for (const index of [4, 5, 6, 7]) {
    const response = await fetchRead(url, init())
    assert.equal(response, responses[index])
    assert.equal(response.bodyUsed, false)
  }
  assert.deepEqual(delays, [1000, 2000, 2000])
  assert.equal(fetch.mock.callCount(), responses.length)
})

test('all seven approved methods are eligible and no mixed batch, write or malformed envelope is replayed', async t => {
  const delays = clock(t)
  const allowed = ['eth_chainId', 'eth_getBlockByNumber', 'eth_getTransactionReceipt', 'eth_gasPrice',
    'eth_getBalance', 'eth_call', 'eth_estimateGas']
  assert.ok(allowed.every(isReadMethod))
  let ok = false
  const fetch = t.mock.method(globalThis, 'fetch', async () => ok ? new Response('ok') : transient(429))
  fetch.mock.mockImplementationOnce(async () => {
    ok = true
    return transient(429)
  })
  const batch = allowed.map((method, index) => ({ ...rpc(method, 'read-' + index), params: [] }))
  assert.equal((await fetchRead(url, init(batch))).status, 200)
  ok = false
  const excluded = ['eth_sendRawTransaction', 'eth_sendTransaction', 'wallet_switchEthereumChain',
    'personal_sign', 'eth_getLogs', 'eth_blockNumber']
  assert.ok(excluded.every(method => !isReadMethod(method)))
  const invalid = [
    ...excluded.map(m => init(rpc(m))), init([rpc(), rpc('eth_sendTransaction', 1)]), init([]),
    init([rpc(), rpc()]), init([...batch, rpc('eth_gasPrice', 100), rpc('eth_call', 101)]),
    init({ ...rpc(), jsonrpc: '1.0' }), init({ ...rpc(), id: null }), init({ ...rpc(), params: null }),
    init({ ...rpc(), rpc: 'https://other.invalid' }), init(null), init(null, { body: '{' }),
    init(null, { body: new Uint8Array(2) }), init(null, { method: 'GET' }), init(rpc(), { method: 'PUT' }),
    init(rpc(), { headers: { 'content-type': 'text/plain' } }),
  ]
  for (const options of invalid) assert.equal((await fetchRead(url, options)).status, 429)
  assert.equal(fetch.mock.callCount(), invalid.length + 2)
  assert.deepEqual(delays, [500])
})

test('does not retry 403, client errors, invalid JSON, RPC errors or fetch exceptions', async t => {
  const delays = clock(t)
  let reply
  const failure = new TypeError('network error')
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    if (!reply) throw failure
    return reply
  })
  const responses = [transient(400), transient(403), transient(404), new Response('invalid JSON'),
    Response.json({ jsonrpc: '2.0', id: 0, error: { code: -32602, message: 'bad params' } })]
  for (reply of responses) {
    assert.equal(await fetchRead(url, init()), reply)
    assert.equal(reply.bodyUsed, false)
  }
  reply = null
  await assert.rejects(fetchRead(url, init()), error => error === failure)
  assert.equal(fetch.mock.callCount(), responses.length + 1)
  assert.deepEqual(delays, [])
})

test('an unusable response is never a reason to replay an HTTP request', async t => {
  const delays = clock(t)
  const used = transient(503)
  await used.text()
  const invalid = [{ status: 503 }, used]
  const fetch = t.mock.method(globalThis, 'fetch', async () => invalid[fetch.mock.callCount()])
  for (const value of invalid) assert.equal(await fetchRead(url, init()), value)
  assert.equal(fetch.mock.callCount(), 2)
  assert.deepEqual(delays, [])
})

test('aborting when headers arrive discards the response even if the fetch itself has already resolved', async t => {
  const controller = new AbortController()
  const response = new Response('in flight')
  const fetch = t.mock.method(globalThis, 'fetch', async (_, options) => {
    assert.equal(options.signal, controller.signal)
    controller.abort()
    return response
  })
  await assert.rejects(fetchRead(url, init(rpc(), { signal: controller.signal })), { name: 'AbortError' })
  assert.equal(response.bodyUsed, true)
  assert.equal(fetch.mock.callCount(), 1)
})

test('aborting before or during the delay prevents another fetch and clears the listener', async t => {
  const reason = new DOMException('Stopped', 'AbortError')
  const controller = new AbortController()
  let cancelled
  const discarded = new Promise(resolve => { cancelled = resolve })
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(
    new ReadableStream({ cancel: cancelled }), { status: 429, headers: { 'Retry-After': '3' } },
  ))
  await assert.rejects(fetchRead(url, init(rpc(), { signal: AbortSignal.abort(reason) })), error => error === reason)
  assert.equal(fetch.mock.callCount(), 0)
  const pending = fetchRead(url, init(rpc(), { signal: controller.signal }))
  await discarded
  controller.abort(reason)
  await assert.rejects(pending, error => error === reason)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  assert.equal(fetch.mock.callCount(), 1)
})
