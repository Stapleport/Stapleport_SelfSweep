import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeFunctionData, encodeFunctionResult, getAddress, toHex, zeroAddress } from 'viem'
import gateway from '../site/gateway.js'
import { createReader, hubAbi, logAbi } from '../site/chain-read.js'
import { markets, testnet, availableAssets } from '../site/networks.js'

const origin = 'https://lab.invalid'
const networkPath = '/api/v1/network'
const channel = '/api/v1/channel'
const logs = '/api/v1/logs'
const treasury = '0x1111111111111111111111111111111111111111'
const chain = { jsonrpc: '2.0', id: 0, method: 'eth_chainId' }
const request = (route, body, options) => new Request(origin + route, {
  method: 'POST', headers: { origin, 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify(body), ...options,
})

async function read(input, status = 200, env) {
  const response = await gateway.fetch(input, env)
  assert.equal(response.status, status, input.url)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.match(response.headers.get('content-type'), /^application\/json/)
  assert.equal(response.headers.get('access-control-allow-origin'), null)
  return response.json()
}

function fixture(market) {
  const id = BigInt(market.chainId)
  const balance = 10n ** 24n + id
  const paid = 10n ** 21n + id
  return {
    path: toHex(id, { size: 32 }), address: getAddress(toHex(id, { size: 20 })),
    blockNumber: 9200000n + id, blockHash: toHex(1500000n + id, { size: 32 }),
    timestamp: 1700000000n + id, balance, paid, received: balance + paid, logId: 10n ** 20n + id,
  }
}

function offline(t, state = {}) {
  const endpoints = new Map(markets.map(market => [new URL(market.rpc).href, market]))
  if (state.override) endpoints.set(state.override, testnet)
  const pages = []
  const calls = []
  function answer(market, { id, method, params }) {
    const send = result => ({ jsonrpc: '2.0', id, result })
    const f = fixture(market)
    const height = toHex(f.blockNumber)
    calls.push({ chainId: market.chainId, method })
    if (method === 'eth_chainId') return send(toHex(state.wrongChain ? 999999 : market.chainId))
    if (method === 'eth_getBlockByNumber') {
      assert.ok(['finalized', height].includes(params[0]))
      assert.equal(params[1], false)
      const hash = state.reorg && params[0] === height ? f.path : f.blockHash
      return send({ number: height, hash, timestamp: toHex(f.timestamp) })
    }
    assert.equal(method, 'eth_call')
    const [{ to, data }, tag] = params
    assert.equal(tag, height)
    assert.ok([market.hub, market.logAddress].includes(to))
    const abi = to === market.hub ? hubAbi : logAbi
    const { functionName, args } = decodeFunctionData({ abi, data })
    const encode = result => send(encodeFunctionResult({ abi, functionName, result }))
    if (functionName === 'long_system_log') return encode(market.logAddress)
    if (functionName === 'treasuryView') {
      assert.deepEqual(args, [treasury])
      return encode([zeroAddress, zeroAddress, 0n, false, false, false, treasury, true, 0, 0])
    }
    if (functionName === 'gettokensreceiveds') {
      assert.deepEqual(args, [treasury, [{ token: market.token, paths: [f.path] }]])
      const row = { path: f.path, token: market.token, account: f.address, balance: f.balance,
        paid_total: f.paid, received: f.received }
      return encode([{ accountinfos: [row], total_received: f.received }])
    }
    assert.equal(functionName, 'getUserLogs')
    assert.deepEqual(args, [market.hub, treasury, args[2], 50n])
    pages.push({ chainId: market.chainId, offset: args[2] })
    if (state.logError) return { jsonrpc: '2.0', id, error: { code: -32000, message: 'provider details' } }
    const entry = {
      id: f.logId, timestamp: f.timestamp, user: treasury, actionId: 1n, kind: 'Collect_token',
      addresses: [{ subId: 1n, name: 'token', target: market.token }],
      uints: [{ subId: 2n, name: 'amount', amount: f.paid },
        { subId: 3n, name: 'paths8', amount: BigInt(f.path) << 224n }],
      datas: [],
    }
    return encode({ logs: state.empty || args[2] > 0n ? [] : [entry], totalCount: state.empty ? 0n : 1n, hasMore: false })
  }
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = new URL(url)
    if (target.origin === origin) return gateway.fetch(new Request(target, init))
    const market = endpoints.get(target.href)
    assert.ok(market)
    assert.equal(init.method, 'POST')
    assert.equal(init.redirect, 'manual')
    assert.equal(init.credentials, 'omit')
    const body = JSON.parse(init.body)
    const batch = Array.isArray(body)
    const responses = (batch ? body : [body]).map(item => answer(market, item))
    await new Promise(resolve => setTimeout(resolve, market.chainId % 3))
    return Response.json(batch ? responses.reverse() : responses[0])
  })
  return { fetch, calls, pages }
}

test('network discovery exposes the testnet default and only configured markets, without any upstream reads', async t => {
  const { fetch } = offline(t)
  const data = await read(new Request(origin + networkPath))
  assert.deepEqual(data, { ok: true, ...testnet, networks: markets, assets: availableAssets, channel, logs })
  assert.equal(data.chainId, 78756)
  assert.equal(data.readRpc, '/rpc')
  assert.deepEqual(data.networks.map(m => m.chainId).sort((a, b) => a - b), [1, 56, 8453, 42161, 78753, 78756])
  assert.equal(fetch.mock.callCount(), 0)
})

test('server-only RPC overrides stay per chain and out of all public responses', async t => {
  const override = 'https://own-node.invalid/dedicated'
  const env = { RPC_URL_78756: override }
  const { fetch } = offline(t, { override })
  const path = fixture(testnet).path
  const info = await read(new Request(origin + networkPath), 200, env)
  assert.equal(info.rpc, testnet.rpc)
  assert.deepEqual(info.networks, markets)
  for (const input of [request('/rpc', chain), request('/rpc/78756', chain),
    request(channel, { treasury, path }), request(logs, { treasury })]) {
    const data = await read(input, 200, env)
    assert.doesNotMatch(JSON.stringify(data), /own-node|dedicated/)
    assert.ok(fetch.mock.callCount() > 0)
    assert.ok(fetch.mock.calls.every(call => new URL(call.arguments[0]).href === override))
  }
  const other = markets.find(m => m.chainId === 56)
  await read(request(other.readRpc, chain), 200, env)
  assert.equal(new URL(fetch.mock.calls.at(-1).arguments[0]).href, new URL(other.rpc).href)
})

test('bad upstream settings stop reads before any request or fallback', async t => {
  const { fetch } = offline(t)
  for (const endpoint of ['', 'http://example.org', 'https://user@example.org', 'https://example.org/#fragment']) {
    const env = { RPC_URL_78756: endpoint }
    for (const input of [request('/rpc', chain), request(logs, { treasury })]) {
      assert.deepEqual(await read(input, 502, env), { ok: false, error: 'upstream-unavailable' })
    }
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('concurrent channel and log requests stay on their selected network and preserve exact decimal strings', async t => {
  const { pages } = offline(t)
  await Promise.all(markets.map(async market => {
    const f = fixture(market)
    const params = market === testnet ? { treasury } : { treasury, chainId: market.chainId }
    const [snapshot, history] = await Promise.all([
      read(request(channel, { ...params, path: f.path })), read(request(logs, params)),
    ])
    const common = {
      ok: true, ...market, treasury, blockNumber: String(f.blockNumber), blockHash: f.blockHash,
      timestamp: String(f.timestamp), logTotal: '1', hasMore: false, logError: null,
      logs: [{ id: String(f.logId), timestamp: String(f.timestamp), kind: 'Collect_token',
        token: market.token, amount: String(f.paid), paths: [f.path.slice(-8)] }],
    }
    assert.deepEqual(history, { ...common, offset: 0 })
    assert.deepEqual(snapshot, {
      ...common, path: f.path, address: f.address, balance: String(f.balance), paid: String(f.paid),
      received: String(f.received), eventSwitch: false, collectAuth: treasury, feeExempt: true,
    })
  }))
  for (const m of markets) assert.equal(pages.filter(p => p.chainId === m.chainId && p.offset === 0n).length, 2)
})

test('viem readers can query all same-origin RPC routes concurrently, including both testnet paths', async t => {
  const { calls } = offline(t)
  const routes = [...markets, { ...testnet, readRpc: '/rpc/78756' }]
  await Promise.all(routes.map(async market => {
    const reader = createReader(market, { viaWorker: true, origin })
    assert.equal(reader.url, origin + market.readRpc)
    const f = fixture(market)
    const snapshot = await reader.readPath(treasury, f.path)
    assert.equal(snapshot.received, f.received)
    assert.equal(snapshot.blockHash, f.blockHash)
    assert.equal(snapshot.logError, null)
    assert.equal(snapshot.logs[0].token, market.token)
    assert.equal(snapshot.logs[0].id, f.logId)
    const single = await read(request(market.readRpc, chain))
    assert.deepEqual(single, { jsonrpc: '2.0', id: 0, result: toHex(market.chainId) })
  }))
  assert.deepEqual(new Set(calls.map(c => c.chainId)), new Set(markets.map(m => m.chainId)))
})

test('empty pages, an empty treasury and unavailable logs have distinct API responses', async t => {
  const state = {}
  const { pages } = offline(t, state)
  const { path, balance } = fixture(testnet)
  const page = await read(request(logs, { treasury, offset: 50 }))
  assert.deepEqual(pages, [{ chainId: 78756, offset: 50n }])
  assert.equal(page.offset, 50)
  assert.equal(page.logTotal, '1')
  assert.equal(page.logError, null)
  assert.deepEqual(page.logs, [])
  state.empty = true
  for (const input of [request(channel, { treasury, path }), request(logs, { treasury })]) {
    const data = await read(input)
    assert.equal(data.logTotal, '0')
    assert.equal(data.logError, null)
    assert.deepEqual(data.logs, [])
    assert.equal(data.hasMore, false)
  }
  state.logError = true
  const snapshot = await read(request(channel, { treasury, path }))
  assert.equal(snapshot.balance, String(balance))
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.logTotal, null)
  assert.equal(snapshot.logError, 'logs-unavailable')
  assert.deepEqual(snapshot.logs, [])
  assert.doesNotMatch(JSON.stringify(snapshot), /provider details/)
  assert.deepEqual(await read(request(logs, { treasury }), 502), { ok: false, error: 'logs-unavailable' })
})

test('a wrong chain or a changed finalized hash cannot produce a successful API snapshot', async t => {
  const state = { wrongChain: true }
  offline(t, state)
  const { path } = fixture(testnet)
  for (const wrongChain of [true, false]) {
    Object.assign(state, { wrongChain, reorg: !wrongChain })
    for (const input of [request(channel, { treasury, path }), request(logs, { treasury })]) {
      assert.deepEqual(await read(input, 502), { ok: false, error: 'upstream-unavailable' })
    }
  }
})

async function denied(input, status, error) {
  assert.deepEqual(await read(input, status), { ok: false, error })
}

test('rejects unknown routes, query parameters, wrong methods, foreign origins and non-JSON requests locally', async t => {
  const { fetch } = offline(t)
  await denied(request(networkPath, {}), 405, 'method-not-allowed')
  await denied(new Request(origin + networkPath + '?rpc=https://example.invalid'), 400, 'no-query-parameters')
  for (const route of ['/api/v1/unknown', '/rpc/999', '/rpc/01', '/rpc/1/other', '/rpc/']) {
    await denied(request(route, chain), 404, 'not-found')
  }
  for (const route of [channel, logs, '/rpc', '/rpc/1']) {
    await denied(new Request(origin + route), 405, 'method-not-allowed')
    await denied(request(route + '?chainId=1', chain), 400, 'no-query-parameters')
    await denied(request(route, chain, { headers: { 'content-type': 'text/plain' } }), 415, 'expected-json')
    for (const source of ['null', 'https://other.invalid', origin + ':8443', 'http://lab.invalid']) {
      const headers = { origin: source, 'content-type': 'application/json' }
      await denied(request(route, chain, { headers }), 403, 'origin-mismatch')
    }
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('arbitrary upstreams, extra fields, invalid inputs, unsupported markets and writes never reach an RPC', async t => {
  const { fetch } = offline(t)
  const { path } = fixture(testnet)
  for (const route of [channel, logs]) {
    const body = route === channel ? { treasury, path } : { treasury }
    const expected = route === channel ? 'expected-treasury-and-path' : 'expected-treasury-and-offset'
    for (const chainId of [0, -1, 9001, '78756', null, false]) {
      await denied(request(route, { ...body, chainId }), 400, 'unsupported-network')
    }
    for (const extra of [{ rpc: 'https://other.invalid' }, { token: zeroAddress }, { headers: {} }, { order: 'local-only' }]) {
      await denied(request(route, { ...body, ...extra }), 400, expected)
    }
    await denied(request(route, []), 400, expected)
    await denied(request(route, { ...body, treasury: zeroAddress }), 400, 'invalid-address')
    await denied(request(route, null, { body: '{' }), 400, 'invalid-json')
    await denied(request(route, 'x'.repeat(1023)), 413, 'body-too-large')
  }
  await denied(request(channel, { treasury, path: '0x01' }), 400, 'invalid-path')
  await denied(request(channel, { treasury }), 400, 'invalid-path')
  for (const offset of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1', null]) {
    await denied(request(logs, { treasury, offset }), 400, 'invalid-offset')
  }
  for (const route of ['/rpc', '/rpc/78756', '/rpc/1']) {
    const extra = await read(request(route, { ...chain, rpc: 'https://other.invalid' }), 400)
    assert.equal(extra.error.code, -32600)
    const write = await read(request(route, { ...chain, method: 'eth_sendRawTransaction', params: [] }), 403)
    assert.equal(write.error.code, -32601)
  }
  assert.equal(fetch.mock.callCount(), 0)
})
