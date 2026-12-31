import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeFunctionData, toHex, zeroAddress } from 'viem'
import { encodeImputationallCalldata, encodeLeanCollect } from '@stapleport/collect-kit'
import { CHAIN_ID, HUB, RPC, hubAbi, logAbi } from '../site/chain-read.js'
import { markets } from '../site/networks.js'
import { readJson, readRpc } from '../site/read-rpc.js'

const url = 'https://lab.invalid/rpc'
const lsl = '0x74F901C3ebBCDEdCe2A2E2716605Ef9998A21550'
const treasury = '0x1111111111111111111111111111111111111111'
const signer = '0x2222222222222222222222222222222222222222'
const token = '0x3333333333333333333333333333333333333333'
const path = '0x' + 'ab'.repeat(32)
const tasks = [{ token: zeroAddress, paths: [path] }]
const normal = encodeImputationallCalldata(treasury, tasks)
const lean = encodeLeanCollect(treasury, zeroAddress, [path])
const call = (method, params, id = 0) => ({ jsonrpc: '2.0', id, method, ...(params !== undefined && { params }) })
const chain = call('eth_chainId')
const data = (functionName, args = []) => encodeFunctionData({
  abi: functionName === 'getUserLogs' ? logAbi : hubAbi, functionName, args,
})
const view = (name, args, to = HUB) => call('eth_call', [{ to, data: data(name, args) }, '0x870'])
const logs = (limit = 50n, hub = HUB, to = lsl) => view('getUserLogs', [hub, treasury, 0n, limit], to)
const transaction = (payload, rest) => ({
  to: HUB, from: signer, data: payload, value: '0x0', gasPrice: '0x3e8', ...rest,
})
const estimate = (payload, rest) => call('eth_estimateGas', [transaction(payload, rest)])
const simulate = (payload, rest) => call('eth_call', [transaction(payload, { gas: '0x86470', ...rest }), 'latest'])
const batch = items => items.map((item, id) => ({ ...item, id }))
const post = (body, options) => new Request(url, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-local-only': 'local' },
  body: JSON.stringify(body), ...options,
})
const result = (item, chainId = CHAIN_ID) => ({
  jsonrpc: '2.0', id: item.id, result: item.method === 'eth_chainId' ? toHex(chainId) : '0x0',
})

function upstream(t, chainId) {
  return t.mock.method(globalThis, 'fetch', async (_, options) => {
    const body = JSON.parse(options.body)
    return Response.json(Array.isArray(body) ? body.map(item => result(item, chainId)).reverse() : result(body, chainId),
      { headers: { 'x-upstream-only': 'upstream' } })
  })
}

async function verify(response, status) {
  assert.equal(response.status, status)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-upstream-only'), null)
  assert.match(response.headers.get('content-type'), /^application\/json/)
  const body = await response.json()
  if (status !== 200) {
    assert.equal(body.jsonrpc, '2.0')
    assert.ok(Number.isInteger(body.error.code))
    assert.ok(body.error.message)
  }
  return body
}

test('readJson measures actual UTF-8 bytes across chunks and rejects incomplete or invalid data', async () => {
  const bytes = new TextEncoder().encode('{"name":"国库"}')
  const stream = () => new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, 10))
      controller.enqueue(bytes.slice(10))
      controller.close()
    },
  })
  const streamed = () => post(null, { body: stream(), duplex: 'half', headers: { 'content-length': '1' } })
  assert.deepEqual(await readJson(streamed(), bytes.length), { name: '国库' })
  await assert.rejects(readJson(streamed(), bytes.length - 1), { status: 413, code: 'body-too-large' })
  await assert.rejects(readJson(post(null, { body: new Uint8Array([34, 255, 34]) }), 100), { status: 400, code: 'invalid-json' })
  await assert.rejects(readJson(post(null, { body: '' }), 100), { status: 400, code: 'invalid-json' })
})

test('streaming cutoff cancels an oversized body before its end', async () => {
  let cancelled = false
  const stream = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(4096)) },
    cancel() { cancelled = true },
  })
  await verify(await readRpc(post(null, { body: stream, duplex: 'half' })), 413)
  assert.equal(cancelled, true)
})

test('accepts omitted params, viem batches and JSON string IDs without forwarding incoming headers', async t => {
  const fetch = upstream(t)
  assert.deepEqual(await verify(await readRpc(post(chain)), 200), result(chain))
  const calls = batch([
    call('eth_chainId', []), call('eth_gasPrice'), call('eth_getBlockByNumber', ['latest', false]),
    call('eth_getBlockByNumber', ['finalized', false]), call('eth_getBlockByNumber', ['0x870', true]),
    call('eth_getTransactionReceipt', [path]), call('eth_getBalance', [signer, 'pending']), call('eth_gasPrice', []),
  ])
  calls[7].id = 'price'
  const response = await verify(await readRpc(post(calls)), 200)
  assert.deepEqual(response, calls.map(item => result(item)).reverse())
  assert.equal(fetch.mock.callCount(), 2)
  const [endpoint, request] = fetch.mock.calls[1].arguments
  assert.equal(endpoint, RPC)
  assert.equal(request.method, 'POST')
  assert.equal(request.redirect, 'manual')
  assert.equal(request.credentials, 'omit')
  assert.deepEqual(request.headers, { 'content-type': 'application/json' })
  assert.deepEqual(JSON.parse(request.body), calls)
})

test('only the current Hub, treasury views, selected logic and scoped log page are accepted', async t => {
  const fetch = upstream(t)
  const calls = batch([
    view('getwalletadd', [treasury, path]), view('gettokensreceiveds', [treasury, tasks]),
    view('long_system_log'), view('treasuryView', [treasury]), view('systeminfo'),
    view('logicOf', [normal.slice(0, 10)]), view('logicOf', [lean.slice(0, 10)]), logs(),
  ])
  await verify(await readRpc(post(calls)), 200)
  await verify(await readRpc(post([logs(1n)])), 200)
  assert.equal(fetch.mock.callCount(), 2)
})

test('allows both single-path USDSP simulations and estimates with the exact wallet preview shape', async t => {
  const fetch = upstream(t)
  const calls = batch([simulate(normal), simulate(lean), estimate(normal), estimate(lean)])
  await verify(await readRpc(post(calls)), 200)
  assert.deepEqual(JSON.parse(fetch.mock.calls[0].arguments[1].body), calls)
})

test('ambiguous envelopes, out-of-scope methods and extra transaction fields stop the whole batch locally', async t => {
  const fetch = upstream(t)
  for (const body of [
    null, [], [chain, chain], batch(Array(9).fill(chain)), { ...chain, id: null }, { ...chain, id: 0.1 },
    { ...chain, jsonrpc: '1.0' }, { ...chain, rpc: 'https://other.invalid' }, { ...chain, headers: {} },
    call('eth_gasPrice', {}), call('eth_chainId', null), call('eth_getTransactionReceipt', ['0x01']),
    call('eth_getBlockByNumber', ['pending', true]), call('eth_getBlockByNumber', ['0x00', false]),
    call('eth_getBlockByNumber', ['latest', true]), call('eth_getBalance', [treasury, 'latest']),
    call('eth_call', [{ to: HUB, data: data('systeminfo') }, 'latest', {}]),
    simulate(lean, { chainId: '0x1' }), estimate(lean, { nonce: '0x0' }),
  ]) await verify(await readRpc(post(body)), 400)
  for (const method of ['eth_sendTransaction', 'eth_sendRawTransaction', 'eth_getLogs', 'wallet_switchEthereumChain']) {
    await verify(await readRpc(post(batch([chain, call(method, [])]))), 403)
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('rejects wrong targets, extra ABI words, token or path changes and nonzero lean parameters', async t => {
  const fetch = upstream(t)
  const wrongToken = [{ token, paths: [path] }]
  const many = [{ token: zeroAddress, paths: [path, path] }]
  for (const body of [
    logs(0n), logs(51n), logs(50n, signer), logs(50n, HUB, HUB), view('systeminfo', [], lsl),
    view('treasuryView', [zeroAddress]), view('logicOf', ['0xffffffff']), view('getwalletadd', [treasury, path], signer),
    view('gettokensreceiveds', [treasury, many]), view('gettokensreceiveds', [treasury, wrongToken]),
    view('gettokensreceiveds', [treasury, [...tasks, ...tasks]]),
    call('eth_call', [{ to: HUB, data: data('systeminfo') + '00'.repeat(32) }, 'latest']),
    call('eth_call', [{ to: HUB, data: '0x12345678' }, 'latest']), estimate(data('systeminfo')),
    estimate(encodeImputationallCalldata(treasury, wrongToken)), simulate(encodeImputationallCalldata(treasury, many)),
    estimate(encodeLeanCollect(treasury, token, [path])), simulate(encodeLeanCollect(treasury, zeroAddress, [path, path])),
    ...[[1n, 0n, 0n], [0n, 1n, 0n], [0n, 0n, 1n]].map(args =>
      simulate(data('collectLean', [treasury, zeroAddress, [path], ...args]))),
    simulate(normal, { from: zeroAddress }), simulate(lean, { value: '0x1' }), estimate(normal, { to: signer }),
    simulate(lean, { gas: '0x1' }), simulate(normal, { gas: toHex(6000001) }),
    simulate(lean, { gasPrice: toHex(50000000001n) }),
  ]) await verify(await readRpc(post(body)), 400)
  assert.equal(fetch.mock.callCount(), 0)
})

test('checks the HTTP envelope and request byte limit before contacting the RPC', async t => {
  const fetch = upstream(t)
  await verify(await readRpc(new Request(url)), 405)
  await verify(await readRpc(post(chain, { headers: { 'content-type': 'text/plain' } })), 415)
  await verify(await readRpc(post(chain, { headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' } })), 415)
  await verify(await readRpc(post(chain, { body: '{' })), 400)
  await verify(await readRpc(post(chain, { headers: { 'content-type': 'application/json', 'content-length': '16385' } })), 413)
  await verify(await readRpc(post('a'.repeat(16384))), 413)
  assert.equal(fetch.mock.callCount(), 0)
})

test('only server-selected network configuration can change upstream, chain and contract scope', async t => {
  const network = { chainId: 123, hub: signer, token, logAddress: lsl, rpc: 'https://fixture.invalid' }
  const fetch = upstream(t, network.chainId)
  await verify(await readRpc(post(chain), network), 200)
  const data = encodeLeanCollect(treasury, token, [path])
  await verify(await readRpc(post(estimate(data, { to: signer })), network), 200)
  await verify(await readRpc(post(logs(50n, signer)), network), 200)
  await verify(await readRpc(post(estimate(lean)), network), 400)
  await verify(await readRpc(post(logs()), network), 400)
  assert.equal(fetch.mock.callCount(), 3)
  assert.ok(fetch.mock.calls.every(entry => entry.arguments[0] === network.rpc))
})

test('each USDT and USDC market accepts only its own token for views, estimates and simulations', async t => {
  const fetch = upstream(t)
  const tokens = markets.filter(market => market.token !== zeroAddress)
  assert.ok(['USDT', 'USDC'].every(symbol => tokens.some(m => m.asset === symbol)))
  for (const market of tokens) {
    const endpoint = new URL(market.readRpc, url)
    const run = body => readRpc(new Request(endpoint, post(body)), market)
    const calls = token => {
      const tasks = [{ token, paths: [path] }]
      const normal = encodeImputationallCalldata(treasury, tasks)
      const lean = encodeLeanCollect(treasury, token, [path])
      const target = { to: market.hub }
      return [
        view('gettokensreceiveds', [treasury, tasks], market.hub),
        estimate(normal, target), simulate(normal, target), estimate(lean, target), simulate(lean, target),
      ]
    }
    await verify(await run(batch([...calls(market.token), logs(50n, market.hub, market.logAddress)])), 200)
    assert.equal(fetch.mock.calls.at(-1).arguments[0], market.rpc)
    const other = tokens.find(m => m.asset !== market.asset)
    for (const body of [...calls(other.token), ...calls(zeroAddress)]) await verify(await run(body), 400)
  }
  assert.equal(fetch.mock.callCount(), tokens.length)
})

test('does not expose upstream failures, wrong-chain data or malformed answer batches', async t => {
  let reply
  t.mock.method(globalThis, 'fetch', async () => reply)
  for (reply of [
    new Response('provider details', { status: 503 }), new Response('not JSON'),
    Response.json({ ...result(chain), id: 99 }), Response.json(result(chain, 1)),
    Response.json({ ...result(chain), error: { code: -1 } }), Response.json([result(chain)]),
    Response.json(result(chain), { headers: { 'content-length': '4194305' } }),
  ]) await verify(await readRpc(post(chain)), 502)
  reply = Response.json([result(chain), result(chain)])
  await verify(await readRpc(post(batch([chain, call('eth_gasPrice')]))), 502)
  reply = Response.json({ jsonrpc: '2.0', id: 0, error: { code: -32000, message: 'provider details' } })
  const response = await verify(await readRpc(post(chain)), 200)
  assert.equal(response.error.code, -32000)
  assert.doesNotMatch(response.error.message, /provider details/)
})

test('upstream timeout aborts the request and returns a non-cacheable 504', async t => {
  const original = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', fn => original(fn, 0))
  t.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  await verify(await readRpc(post(chain)), 504)
})
