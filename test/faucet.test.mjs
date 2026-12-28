import assert from 'node:assert/strict'
import test from 'node:test'
import { getAddress, zeroAddress } from 'viem'
import { claimTestUsdsp } from '../site/faucet.js'

const api = 'https://faucet.stapleport.com/v1'
const target = getAddress('0x' + 'ab'.repeat(20))
const input = { chainId: 78756, target, amount: 1 }
const hash = '0x' + 'fe'.repeat(32)
const one = 10n ** 18n
const asset = {
  asset: zeroAddress, kind: 'native', symbol: 'USDSP', decimals: 18, registered: true, enabled: true,
  claimAmount: String(100n * one), claimThreshold: String(100n * one),
  dailyCapCount: '200', dailyCapAmount: String(20000n * one),
}
const config = { chainId: 78756, assets: [{ kind: 'erc20' }, asset] }
const balance = { chainId: 78756, asset: 'native', kind: 'native', symbol: 'USDSP', balance: '0' }
const sent = { status: 'sent', txHash: hash, amountBase: String(one) }
const success = { hash, amount: 1, target }

function faucet(t) {
  const calls = []
  const replies = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, ...options })
    const next = replies.shift()
    if (next instanceof Error) throw next
    if (next instanceof Response || next instanceof Promise) return next
    return Response.json(next)
  })
  return { calls, replies }
}

test('sends exactly one custom native request after fresh 78756 checks, never a default claim', async t => {
  const { calls, replies } = faucet(t)
  replies.push(config, { ...balance, balance: String(100n * one - 1n) }, sent)
  assert.deepEqual(await claimTestUsdsp(input), success)
  assert.deepEqual(calls.map(({ url, method }) => [method, url]), [
    ['GET', api + '/assets?chainId=78756'],
    ['GET', api + '/balance/' + target + '?chainId=78756&asset=native'],
    ['POST', api + '/claim/amount'],
  ])
  for (const request of calls) {
    assert.equal(request.redirect, 'error')
    assert.equal(request.credentials, 'omit')
    assert.equal(request.referrerPolicy, 'no-referrer')
    assert.equal(request.cache, 'no-store')
    assert.ok(request.signal instanceof AbortSignal)
  }
  assert.deepEqual(calls[2].headers, { 'Content-Type': 'application/json' })
  assert.deepEqual(JSON.parse(calls[2].body), { chainId: 78756, asset: zeroAddress, amount: '1', target })
})

test('blocks all other chains, amounts and invalid recipients before any network activity', async t => {
  const { calls } = faucet(t)
  for (const chainId of ['78756', 31341, 1, 78755, null, undefined]) {
    await assert.rejects(claimTestUsdsp({ ...input, chainId }), { code: 'chain-mismatch' })
  }
  for (const amount of ['1', 0, -1, 1.1, 100, 1n, null, undefined]) {
    await assert.rejects(claimTestUsdsp({ ...input, amount }), { code: 'faucet-amount' })
  }
  const wrongCase = target.replace(/[A-F]/, c => c.toLowerCase())
  for (const address of [zeroAddress, '0x1234', wrongCase, ' ' + target, target + ' ', target.slice(2), undefined, 1]) {
    await assert.rejects(claimTestUsdsp({ ...input, target: address }), { code: 'invalid-address' })
  }
  assert.equal(calls.length, 0)
})

test('fails closed when testnet settings cannot verify 1 USDSP is enabled and within limits', async t => {
  const { calls, replies } = faucet(t)
  const badAssets = [
    { asset: target }, { kind: 'erc20' }, { symbol: 'ETH' }, { decimals: 6 }, { enabled: false },
    { registered: null }, { claimAmount: null }, { claimAmount: String(one - 1n) }, { claimAmount: Number(one) },
    { claimThreshold: '1e20' }, { dailyCapCount: '0' }, { dailyCapAmount: String(one - 1n) },
  ]
  for (const reply of [
    new Error('offline'), new Response('invalid'), new Response(null, { status: 503 }),
    { ...config, chainId: 1 }, { chainId: 78756 }, { ...config, assets: [asset, asset] },
    ...badAssets.map(change => ({ ...config, assets: [{ ...asset, ...change }] })),
  ]) {
    replies.push(reply)
    const before = calls.length
    await assert.rejects(claimTestUsdsp(input), { code: 'faucet-unavailable' })
    assert.equal(calls.length, before + 1)
    assert.equal(calls.at(-1).method, 'GET')
  }
})

test('requires a known native balance strictly below the current threshold', async t => {
  const { calls, replies } = faucet(t)
  for (const change of [{ balance: null }, { balance: '01' }, { chainId: 1 }, { asset: target }, { kind: 'erc20' }, { symbol: 'ETH' }]) {
    replies.push(config, { ...balance, ...change })
    await assert.rejects(claimTestUsdsp(input), { code: 'faucet-unavailable' })
  }
  for (const value of [asset.claimThreshold, String(100n * one + 1n)]) {
    replies.push(config, { ...balance, balance: value })
    await assert.rejects(claimTestUsdsp(input), { code: 'faucet-balance' })
  }
  assert.ok(calls.every(call => call.method === 'GET'))
})

test('rejects definitive client errors and preserves a usable hash for uncertain outcomes without retry', async t => {
  const { calls, replies } = faucet(t)
  for (const [reply, code = 'faucet-unknown', expectedHash] of [
    [Response.json({ code: 'INVALID_PARAM' }, { status: 400 }), 'faucet-rejected'],
    [new Response(null, { status: 404 }), 'faucet-unavailable'],
    [Response.json({ code: 'SEND_FAIL' }, { status: 502 })],
    [new DOMException('Timeout', 'TimeoutError')], [new TypeError('redirect')], [new Response('invalid')],
    [{ ...sent, status: 'queued' }, undefined, hash], [{ ...sent, amountBase: Number(one) }, undefined, hash],
    [{ ...sent, amountBase: asset.claimAmount }, undefined, hash], [{ ...sent, txHash: '0x1234' }],
    [{ ...sent, chainId: 1 }, undefined, hash], [{ ...sent, target: zeroAddress }, undefined, hash],
    [{ ...sent, asset: target }, undefined, hash],
    [{ ...sent, txHash: '0x' + '00'.repeat(32) }], [{ ...sent, txHash: [hash] }],
  ]) {
    const before = calls.length
    replies.push(config, balance, reply)
    await assert.rejects(claimTestUsdsp(input), error => {
      assert.equal(error.code, code)
      assert.equal(error.hash, expectedHash)
      return true
    })
    assert.equal(calls.length, before + 3)
    assert.equal(calls.at(-1).url, api + '/claim/amount')
  }
})

test('locks an address across checks and submission and releases after completion', async t => {
  const { calls, replies } = faucet(t)
  const pending = Promise.withResolvers()
  replies.push(config, balance, pending.promise)
  const first = claimTestUsdsp(input)
  await assert.rejects(claimTestUsdsp({ ...input, target: target.toLowerCase() }), { code: 'faucet-busy' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 3)
  await assert.rejects(claimTestUsdsp(input), { code: 'faucet-busy' })
  pending.resolve(Response.json(sent))
  assert.deepEqual(await first, success)
  replies.push(config, balance, sent)
  assert.deepEqual(await claimTestUsdsp(input), success)
  assert.equal(calls.filter(call => call.method === 'POST').length, 2)
})

test('keeps the confirmed recipient fixed while the other address is selected', async t => {
  const { calls, replies } = faucet(t)
  const other = '0x' + '34'.repeat(20)
  const selection = { ...input }
  replies.push(config, balance, sent, config, balance, sent)
  const first = claimTestUsdsp(selection)
  selection.target = other
  assert.deepEqual(await first, success)
  assert.deepEqual(await claimTestUsdsp(selection), { ...success, target: other })
  const recipients = calls.filter(call => call.method === 'POST').map(call => JSON.parse(call.body).target)
  assert.deepEqual(recipients, [target, other])
})
