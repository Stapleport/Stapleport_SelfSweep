import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { encodeAbiParameters, encodeFunctionResult, padHex, toFunctionSelector, toHex, zeroAddress } from 'viem'
import { qualifyPaths } from '@stapleport/worker-kit'
import { dispatchLimits, recordAttempts, scheduledGroups } from '../src/limits.js'
import { orderToPath } from '../src/lib/imputations.js'
import { ABI, LEAN_COLLECT_TOPIC, LEAN_SELECTOR } from '../src/lib/tx.js'
import { createMerchantDispatch } from '../src/portable/worker-kit/merchant-dispatch.js'
import worker, { executeTick, resetWorkerStateForTest } from '../src/worker.js'

const treasury = '0x' + '11'.repeat(20)
const account = '0x' + '22'.repeat(20)
const hub = '0x' + '33'.repeat(20)
const token = '0x' + '44'.repeat(20)
const path = orderToPath('shop-order')
const unit = 10n ** 18n
const tx = '0x' + '55'.repeat(32)
const blockHash = '0x' + '66'.repeat(32)
const scope = [hub, treasury, account, false]

beforeEach(resetWorkerStateForTest)

function memory() {
  const entries = new Map()
  return {
    get: async key => structuredClone(entries.get(key)),
    put: async (key, value) => entries.set(key, structuredClone(value)),
    delete: async key => entries.delete(key),
    list: async ({ prefix }) => structuredClone(new Map([...entries].filter(([key]) => key.startsWith(prefix)))),
    transaction(fn) { return fn(this) },
  }
}

function scan(storage, now, overrides = {}) {
  const options = {
    chainId: 56, storage, scope, now, delayMs: 120000,
    balances: new Map([zeroAddress, token].map(asset => [asset, new Map([[path, unit]])])),
    thresholds: new Map([[zeroAddress, unit], [token, unit]]), paths: [path], ...overrides,
  }
  return scheduledGroups({ ...options, qualifying: qualifyPaths(options) })
}

test('per-chain limits override the defaults and malformed values stop execution', () => {
  const env = { DAILY_LIMIT_56: '3', MIN_INTERVAL_MINUTES_56: '0', DELAY_MINUTES_56: '2', MAX_FEE_WEI_56: '5000' }
  assert.deepEqual(dispatchLimits(env, 56), { dailyLimit: 3, minIntervalMs: 0, delayMs: 120000, maxFeeWei: '5000' })
  assert.deepEqual(dispatchLimits(env, 1), { dailyLimit: 24, minIntervalMs: 300000, delayMs: 0, maxFeeWei: '10000000000000000' })
  for (const invalid of [{ DAILY_LIMIT_56: '0' }, { DELAY_MINUTES_56: '0.5' }, { SCHEDULED: 'off' },
    { MIN_INTERVAL_MINUTES: '-1' }, { MAX_FEE_WEI: '0' }, { MAX_GAS_PRICE_WEI: 'x' }]) {
    assert.equal(dispatchLimits(invalid, 56), null)
  }
})

test('only the largest ten funded paths count towards the threshold, with stable tie-breaking', async () => {
  const paths = Array.from({ length: 12 }, (_, i) => toHex(i + 1, { size: 32 }))
  const amounts = new Map(paths.map((p, i) => [p, BigInt(i)]))
  const options = { delayMs: 0, paths: [...paths, paths[1]], balances: new Map([[token, amounts]]) }
  const check = minimum => scan(null, 0, { ...options, thresholds: new Map([[token, minimum]]) })
  assert.equal((await check(66n)).ready.size, 0)
  assert.deepEqual((await check(65n)).ready.get(token), { paths: paths.slice(2).reverse(), total: 65n })
  amounts.set(paths[1], 2n)
  options.paths.reverse()
  assert.deepEqual((await check(65n)).ready.get(token).paths, [...paths.slice(3).reverse(), paths[1]])
  await assert.rejects(scan(null, 0), /delay_storage/)
})

test('a new scope, threshold, disabled delay or lost qualification restarts only affected clocks', async () => {
  for (const changed of [
    { scope: [hub, treasury, account, true] }, { scope: [hub, treasury, token, false] },
    { delayMs: 0 }, { balances: new Map() }, { thresholds: new Map([[token, unit - 1n]]) },
  ]) {
    const storage = memory()
    assert.equal((await scan(storage, 0)).waiting, true)
    await scan(storage, 60000, changed)
    assert.equal((await scan(storage, 120000)).ready.size, 0)
    assert.equal((await scan(storage, 240000)).ready.size, 2)
  }
  const storage = memory()
  await scan(storage, 0)
  const thresholds = new Map([[zeroAddress, unit], [token, unit - 1n]])
  assert.deepEqual([...(await scan(storage, 120000, { thresholds })).ready.keys()], [zeroAddress])
  assert.equal((await scan(storage, 120000, { chainId: 1 })).ready.size, 0)
})

test('a change in the top ten ranking restarts the delay, unchanged ranking keeps the original age', async () => {
  const storage = memory()
  const other = orderToPath('another-order')
  const amounts = new Map([[path, 2n * unit], [other, unit]])
  const options = { paths: [other, path], balances: new Map([[token, amounts]]) }
  await scan(storage, 0, options)
  amounts.set(other, 3n * unit)
  assert.equal((await scan(storage, 120000, options)).ready.size, 0)
  amounts.set(other, 4n * unit)
  assert.deepEqual((await scan(storage, 240000, options)).ready.get(token), { paths: [other, path], total: 6n * unit })
})

test('chain limits and a pending submission do not put assets into failure backoff', async () => {
  const storage = memory()
  for (const status of ['interval', 'daily_limit', 'nonce_mismatch', 'busy', 'pending_tx', 'submission_unknown']) {
    await scan(storage, 0, { delayMs: 0 })
    await recordAttempts(storage, 56, [{ token: zeroAddress, status }])
    const { ready } = await scan(storage, 1, { delayMs: 0 })
    assert.deepEqual([...ready.keys()], [token, zeroAddress])
  }
})

function runtime(storage, overrides = {}) {
  return {
    TREASURY: treasury, EXECUTOR_ADDRESS: account, CHANNEL_ORDERS: 'shop-order', CHAIN_IDS: '56',
    IMPUTATIONS_56: hub, RPC_URL_56: 'https://unit.invalid/56',
    IMPUTATIONS_1: hub, RPC_URL_1: 'https://unit.invalid/1',
    MIN_SWEEP: JSON.stringify({ native: '1', [token]: '1' }), DRY_RUN: 'true',
    dispatch: createMerchantDispatch({ storage }), scheduleStorage: storage, ...overrides,
  }
}

function mockRpc(t) {
  const calls = []
  const lookup = toFunctionSelector('gettokensreceiveds(address,(address,bytes32[])[])')
  const fixture = { calls, receipt: null, logic: hub }
  function result(chainId, { method, params }) {
    const selector = params[0]?.data?.slice(0, 10)
    calls.push({ chainId, method, params, selector })
    if (method === 'eth_chainId') return toHex(chainId)
    if (method === 'eth_getTransactionReceipt') return fixture.receipt
    if (method === 'eth_getBlockByNumber') return {
      number: '0x1', hash: blockHash, timestamp: toHex(Math.floor(Date.now() / 1000)), gasLimit: '0x1c9c380',
    }
    if (method === 'eth_getTransactionCount' || method === 'eth_gasPrice') return '0x1'
    if (method === 'eth_getBalance') return toHex(unit)
    if (method === 'eth_estimateGas') return '0x186a0'
    if (method === 'eth_call') {
      if (selector === LEAN_SELECTOR) return '0x'
      if (selector === '0x313ce567') return encodeAbiParameters([{ type: 'uint8' }], [18])
      if (selector === '0x9ccfa66f') return encodeAbiParameters([{ type: 'address' }], [fixture.logic])
      if (selector === '0x4b1dcfeb') return encodeFunctionResult({
        abi: ABI, functionName: 'treasury_settings', result: [zeroAddress, 0n, false, false, zeroAddress],
      })
      if (selector === lookup) return encodeFunctionResult({
        abi: ABI, functionName: 'gettokensreceiveds',
        result: [zeroAddress, token].map(asset => ({
          accountinfos: [{ path, token: asset, account, balance: unit, paid_total: 0n, received: unit }],
          total_received: unit,
        })),
      })
    }
    assert.fail('unexpected RPC ' + method + ' ' + selector)
  }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const chainId = Number(new URL(url).pathname.slice(1))
    const body = JSON.parse(init.body)
    const reply = call => ({ jsonrpc: '2.0', id: call.id, result: result(chainId, call) })
    return Response.json(Array.isArray(body) ? body.map(reply) : reply(body))
  })
  return fixture
}

function coldTick(storage, overrides) {
  resetWorkerStateForTest()
  return executeTick(runtime(storage, overrides))
}

test('cold dry-run ticks remember the actual last asset and never sign', async t => {
  const storage = memory()
  const { calls } = mockRpc(t)
  for (const expected of [zeroAddress, token, zeroAddress]) {
    const tick = await coldTick(storage)
    assert.deepEqual(tick.sweeps, [])
    assert.equal(tick.chains[0].status, 'dry_run', JSON.stringify(tick))
    assert.equal(tick.chains[0].groups[0].token, expected)
  }
  assert.equal(calls.some(call => call.method === 'eth_sendRawTransaction'), false)
})

test('preflight backoff applies before attempting an asset and survives cold starts for six eligible scans', async t => {
  const storage = memory()
  const rpc = mockRpc(t)
  rpc.logic = zeroAddress
  const first = (await coldTick(storage)).chains[0]
  assert.equal(first.status, 'implementation_unverified')
  assert.equal(first.groups[0].token, zeroAddress)
  rpc.logic = hub
  for (let i = 0; i < 6; i++) {
    const summary = (await coldTick(storage)).chains[0]
    assert.equal(summary.status, 'dry_run')
    assert.deepEqual(summary.groups.map(g => g.token), [token])
  }
  assert.equal((await coldTick(storage)).chains[0].groups[0].token, zeroAddress)
})

function pending(at) {
  return {
    chainId: 56, tx, at, status: 'submission_unknown', treasury, hub, account,
    mode: 'lean', gasMode: 'manual', gasAdvance: '0', paths: [path], tokens: [zeroAddress],
    totalByToken: { [zeroAddress]: String(unit) },
  }
}

function confirmed() {
  const data = encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes32[]' }],
    [unit, unit, 0n, [path]],
  )
  return {
    transactionHash: tx, status: '0x1', to: hub, from: account, blockNumber: '0x1', blockHash,
    logs: [{ address: hub, topics: [LEAN_COLLECT_TOPIC, padHex(treasury), padHex(zeroAddress)], data }],
  }
}

test('a pending or failed receipt locks only its own chain and never retries the original submission', async t => {
  const storage = memory()
  const rpc = mockRpc(t)
  await storage.put('merchant:pending:56', pending(Date.now()))
  for (const receipt of [null, { ...confirmed(), status: '0x0' }]) {
    rpc.receipt = receipt
    const { chains } = await coldTick(storage, { CHAIN_IDS: '56,1' })
    assert.deepEqual(chains.map(c => c.status), ['pending_tx', 'dry_run'])
  }
  assert.equal((await runtime(storage).dispatch.pending(56)).status, 'sweep_failed')
  assert.deepEqual(rpc.calls.filter(call => call.method === 'eth_getTransactionReceipt').map(call => call.params), [[tx], [tx]])
  assert.equal(rpc.calls.some(call => call.chainId === 56 && call.method === 'eth_call'), false)
})

test('disabled cron still confirms a receipt and resets only the confirmed asset’s delay', async t => {
  const storage = memory()
  const rpc = mockRpc(t)
  const start = Date.now() - 120000
  await scan(storage, start)
  await storage.put('merchant:pending:56', pending(start + 120000))
  rpc.receipt = confirmed()
  const env = runtime(storage, { SCHEDULED: 'false', EXECUTOR_ADDRESS: '' })
  await worker.scheduled(null, env)
  assert.equal(await env.dispatch.pending(56), undefined)
  assert.deepEqual(rpc.calls.map(call => call.method), [
    'eth_chainId', 'eth_getTransactionReceipt', 'eth_getBlockByNumber', 'eth_getBlockByNumber',
  ])
  assert.deepEqual([...(await scan(storage, start + 120001)).ready.keys()], [token])
  assert.equal((await scan(storage, start + 240001)).ready.size, 2)
})
