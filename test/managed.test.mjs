import assert from 'node:assert/strict'
import test from 'node:test'
import { getAddress, maxUint256, zeroAddress } from 'viem'
import { orderToPath } from '@stapleport/collect-kit'
import { markets, testnet, testToken } from '../site/networks.js'
import { prepareRegistration, registerChannel } from '../site/managed.js'

const api = 'https://api.stapleport.com/v1'
const channel = 'Shop_AbC-000001'
const snapshot = {
  treasury: getAddress('0x' + 'ab'.repeat(20)), address: getAddress('0x' + 'fe'.repeat(20)),
  order: channel, path: orderToPath(channel), collectAuth: zeroAddress,
  blockNumber: 88n, blockHash: '0x' + 'ef'.repeat(32), balance: 5n, paid: 12n, received: 17n,
}
const input = { network: testnet, snapshot }
const row = market => ({
  chain_id: market.chainId, source: 'builtin', status: 'active',
  env: market.testnet ? 'test' : market.chainId === 78753 ? null : 'main',
  contracts: { Imputations: market.hub.toLowerCase() },
  tokens: [{ address: market.token.toLowerCase(), symbol: market.asset, decimals: market.decimals }],
})
const config = { success: true, chains: markets.map(row) }
const record = market => ({
  id: 'opaqueABCD', kind: 'channel', chain_id: market.chainId, channel,
  treasury: snapshot.treasury.toLowerCase(), wallet_address: snapshot.address.toLowerCase(), path: snapshot.path,
  token: { ...row(market).tokens[0], is_native: market.token === zeroAddress },
  listed: false, expect_amount: '0', received_base: '17', status: 'pending', expires_at: null,
})
const created = order => Response.json({ success: true, order }, { status: 201 })
const existing = order => Response.json({ success: true, reused: true, order })
const service = t => {
  const calls = []
  const replies = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, ...options })
    const next = replies.shift()
    if (next instanceof Error) throw next
    return next instanceof Response || next instanceof Promise ? next : Response.json(next)
  })
  return { calls, replies }
}

test('SP testnet service recognizes the approved Test_usdt contract with its API symbol', async t => {
  const { calls, replies } = service(t)
  const sp = row(testnet)
  const order = record(testToken)
  order.token.symbol = 'Test_usdt'
  sp.tokens.push(order.token)
  const serviceConfig = { success: true, chains: [sp] }
  replies.push(serviceConfig, created(order))
  await registerChannel({ network: testToken, snapshot })
  assert.equal(JSON.parse(calls[1].body).token, testToken.token)
  const invalid = { ...sp, tokens: [{ ...order.token, address: zeroAddress }] }
  replies.push({ success: true, chains: [invalid] })
  await assert.rejects(registerChannel({ network: testToken, snapshot }), { code: 'managed-network' })
  assert.equal(calls.length, 3)
})

test('preview is local and immutable, with no secrets, balances or customer fields in the request', t => {
  const { calls } = service(t)
  const request = prepareRegistration({
    network: { ...testnet, url: 'https://not-a-service.invalid' },
    snapshot: { ...snapshot, customer: 'private', logs: [123n] },
  })
  assert.deepEqual(request, {
    url: api + '/orders', body: {
      kind: 'channel', chain_id: 78756, treasury: snapshot.treasury, channel, token: zeroAddress,
    },
  })
  assert.ok(Object.isFrozen(request) && Object.isFrozen(request.body))
  assert.equal(calls.length, 0)
})

test('each supported market checks the official list and posts only the exact reviewed channel once', async t => {
  const { calls, replies } = service(t)
  for (const network of markets) {
    const params = { network, snapshot }
    const preview = prepareRegistration(params)
    replies.push(config, created(record(network)))
    assert.deepEqual(await registerChannel(params), { reused: false, listed: false })
    assert.deepEqual(calls.map(c => [c.method, c.url]), [
      ['GET', api + '/chains?project=imputations'], ['POST', api + '/orders'],
    ])
    assert.equal(calls[0].body, undefined)
    assert.deepEqual(calls[1].headers, { 'Content-Type': 'application/json' })
    assert.deepEqual(JSON.parse(calls[1].body), preview.body)
    for (const call of calls.splice(0)) {
      assert.equal(call.referrerPolicy, 'no-referrer')
      assert.equal(call.credentials, 'omit')
      assert.equal(call.redirect, 'error')
      assert.equal(call.cache, 'no-store')
      assert.ok(call.signal instanceof AbortSignal)
    }
  }
})

test('fresh, used and previously registered channels report registration without claiming execution', async t => {
  const { replies } = service(t)
  const fresh = { ...snapshot, received: 0n, paid: 0n, balance: 0n }
  replies.push(config, created({ ...record(testnet), received_base: '0' }))
  assert.deepEqual(await registerChannel({ ...input, snapshot: fresh }), { reused: false, listed: false })
  for (const [status, listed] of [['pending', false], ['funded', false], ['funded', true]]) {
    replies.push(config, existing({ ...record(testnet), received_base: '0', status, listed }))
    assert.deepEqual(await registerChannel(input), { reused: true, listed })
  }
})

test('invalid markets, restricted treasuries, ambiguous identifiers and inconsistent reads never leave the browser', async t => {
  const { calls } = service(t)
  await assert.rejects(registerChannel(null), { code: 'managed-network' })
  await assert.rejects(registerChannel({ network: testnet }), { code: 'invalid-snapshot' })
  for (const patch of [
    { chainId: 31337 }, { chainId: '78756' }, { chainId: 78753 }, { hub: snapshot.address },
    { asset: 'ETH' }, { token: snapshot.address }, { decimals: 6 }, { testnet: false },
  ]) {
    await assert.rejects(registerChannel({ network: { ...testnet, ...patch }, snapshot }), { code: 'managed-network' })
  }
  for (const order of ['abc', 'a'.repeat(41), '  hello', 'hello ', '0x1234', 'my/order', '中文编号', 1234]) {
    await assert.rejects(registerChannel({ ...input, snapshot: { ...snapshot, order } }), { code: 'managed-channel' })
  }
  for (const collectAuth of [snapshot.treasury, snapshot.address, undefined, '0x']) {
    await assert.rejects(registerChannel({ ...input, snapshot: { ...snapshot, collectAuth } }), { code: 'managed-auth' })
  }
  for (const patch of [
    { treasury: zeroAddress }, { address: zeroAddress }, { address: snapshot.treasury }, { treasury: 'invalid' },
    { path: orderToPath(channel.toLowerCase()) }, { balance: 6n }, { received: '17' }, { paid: -1n },
    { blockHash: '0x12' }, { blockNumber: -1n }, { chainId: 1 }, { token: snapshot.address }, { hub: zeroAddress },
  ]) {
    await assert.rejects(registerChannel({ ...input, snapshot: { ...snapshot, ...patch } }), { code: 'invalid-snapshot' })
  }
  assert.equal(calls.length, 0)
})

test('missing, duplicated, changed or manual-only registry entries prevent submission', async t => {
  const { calls, replies } = service(t)
  const chain = row(testnet)
  const [asset] = chain.tokens
  for (const chains of [
    [], [chain, chain], [{ ...chain, contracts: {} }], [{ ...chain, env: 'main' }],
    [{ ...chain, source: 'community' }], [{ ...chain, status: 'disabled' }], [{ ...chain, tokens: [] }],
    [{ ...chain, tokens: [asset, asset] }],
    ...[{ symbol: 'BNB' }, { decimals: 6 }, { collection_mode: 'manual' }, { address: snapshot.address }]
      .map(patch => [{ ...chain, tokens: [{ ...asset, ...patch }] }]),
  ]) {
    replies.push({ success: true, chains })
    await assert.rejects(registerChannel(input), { code: 'managed-network' })
  }
  for (const reply of [new TypeError(), new Response('invalid'), new Response(null, { status: 503 }), { success: false }]) {
    replies.push(reply)
    await assert.rejects(registerChannel(input), { code: 'managed-unavailable' })
  }
  assert.ok(calls.every(c => c.method === 'GET'))
})

test('the hosted list must identify mainnets, with only SP chain 78753 allowing its legacy null environment', async t => {
  const { calls, replies } = service(t)
  for (const network of markets.filter(market => !market.testnet)) {
    const env = network.chainId === 78753 ? 'test' : null
    replies.push({ success: true, chains: [{ ...row(network), env }] })
    await assert.rejects(registerChannel({ network, snapshot }), { code: 'managed-network' })
  }
  assert.ok(calls.every(c => c.method === 'GET'))
})

test('registration fails closed on mismatched receipts, malformed replies and unknown post outcomes, without replay', async t => {
  const { calls, replies } = service(t)
  const order = record(testnet)
  const bad = [
    { kind: 'order' }, { id: '' }, { chain_id: 1 }, { channel: channel.toLowerCase() }, { path: '0x' },
    { treasury: snapshot.address }, { wallet_address: snapshot.treasury }, { token: null },
    { collection_mode: 'manual' }, { received_base: '16' }, { received_base: String(maxUint256 + 1n) },
    { received_base: 17 }, { status: 'executed' }, { expires_at: 0 }, { expect_amount: '1' }, { listed: true },
    ...[{ address: snapshot.address }, { is_native: false }, { decimals: 6 }, { symbol: 'ETH' }]
      .map(patch => ({ token: { ...order.token, ...patch } })),
  ]
  for (const reply of [
    ...bad.map(patch => created({ ...order, ...patch })),
    new TypeError(channel), new DOMException('timeout', 'TimeoutError'), new Response('invalid'),
    created(null), existing(null), existing({ ...order, status: 'funded', listed: 'yes' }),
    Response.json({ success: true, order }), Response.json({ success: true, reused: true, order }, { status: 201 }),
    Response.json({ success: false, error: 'internal', detail: channel }, { status: 500 }),
  ]) {
    replies.push(config, reply)
    await assert.rejects(registerChannel(input), error => {
      assert.equal(error.code, 'managed-unknown')
      assert.ok(!error.message.includes(channel))
      return true
    })
    assert.deepEqual(calls.splice(0).map(c => c.method), ['GET', 'POST'])
  }
})

test('explicit API rejections have distinct codes and never trigger a second POST', async t => {
  const { calls, replies } = service(t)
  for (const [status, error, code] of [
    [409, 'channel_taken', 'managed-conflict'], [429, 'rate_limited', 'managed-rate'],
    [400, 'token_illiquid', 'managed-rejected'], [404, 'unknown_chain', 'managed-rejected'],
  ]) {
    replies.push(config, Response.json({ success: false, error }, { status }))
    await assert.rejects(registerChannel(input), { code })
    assert.deepEqual(calls.splice(0).map(c => c.method), ['GET', 'POST'])
  }
})

test('single flight covers preflight and POST, and input changes while checking prevent disclosure', async t => {
  const { calls, replies } = service(t)
  const pending = Promise.withResolvers()
  replies.push(config, pending.promise)
  const first = registerChannel(input)
  await assert.rejects(registerChannel(input), { code: 'managed-busy' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 2)
  await assert.rejects(registerChannel(input), { code: 'managed-busy' })
  pending.resolve(created(record(testnet)))
  assert.deepEqual(await first, { reused: false, listed: false })
  const mutable = { network: testnet, snapshot: { ...snapshot } }
  replies.push(config)
  const next = registerChannel(mutable)
  mutable.snapshot.treasury = getAddress('0x' + 'a1'.repeat(20))
  await assert.rejects(next, { code: 'invalid-snapshot' })
  assert.deepEqual(calls.map(c => c.method), ['GET', 'POST', 'GET'])
})
