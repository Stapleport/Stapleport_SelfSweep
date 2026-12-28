import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { getAddress, zeroAddress } from 'viem'
import { orderToPath } from '@stapleport/collect-kit'
import { availableAssets, networks } from '../site/networks.js'
import { configVars, executorAddress } from '../site/sweep-config.js'
import { loadConfig } from '../src/config.js'
import { sweepPolicy } from '../src/policy.js'
import { validateSweepConfig } from '../src/validate.js'

const template = JSON.parse(await readFile(new URL('../wrangler.sweep.jsonc', import.meta.url), 'utf8')).vars
const treasury = '0x' + 'cd'.repeat(20)
const operator = '0x' + 'ab'.repeat(20)
const address = '0x' + '23'.repeat(20)
const placeholder = '0x' + '11'.repeat(20)
const order = 'Invoice-007'
const snapshot = Object.freeze({
  treasury, address, order, path: orderToPath(order), collectAuth: zeroAddress, eventSwitch: false, logError: null,
})
const input = Object.freeze({
  network: networks[56], snapshot, operator, strategy: 'lean', advance: '0.002000000000000001', share: '125',
})
const strategies = [
  ['normal', 'normal', 'manual', '0', '100'],
  ['lean', 'lean', 'manual', '0', '100'],
  ['reimburse', 'lean', 'auto', '2000000000000001', '125'],
]

function merge(vars) {
  const env = { ...template, ...vars }
  assert.deepEqual(validateSweepConfig(env), { ok: true, errors: [] })
  return env
}

for (const network of availableAssets) {
  const { chainId, asset } = network
  test('private Worker accepts all three exported strategies on chain ' + chainId + ' / ' + asset, () => {
    const native = asset === network.gas
    assert.equal(network.token === zeroAddress, native)
    for (const [strategy, mode, gasMode, cap, bps] of strategies) {
      const vars = configVars({ ...input, network, strategy })
      assert.deepEqual(vars, {
        CHAIN_IDS: String(chainId), TREASURY: getAddress(treasury), EXECUTOR_ADDRESS: getAddress(operator),
        CHANNEL_ORDERS: order, MIN_SWEEP: JSON.stringify({ [native ? 'native' : network.token]: '0.01' }),
        SWEEP_MODE: mode, GAS_MODE: gasMode, MAX_GAS_ADVANCE_WEI: cap, MAX_ADVANCE_BPS: bps,
        SCHEDULED: 'false', DRY_RUN: 'true',
      })
      const env = merge(vars)
      const cfg = loadConfig(env)
      assert.equal(cfg.dryRun, true)
      assert.deepEqual(cfg.chainIds, [String(chainId)])
      assert.deepEqual(cfg.orders, [order])
      assert.deepEqual([...cfg.forChain(chainId).minSweep], [[network.token.toLowerCase(), '0.01']])
      assert.deepEqual(sweepPolicy(env, chainId), {
        ok: true, mode, gasMode, maxAdvanceWei: BigInt(cap), maxShareBps: gasMode === 'auto' ? 125 : 0,
      })
    }
  })
}

test('only a distinct executor wallet can be configured, including under explicit authorization', () => {
  const { network } = input
  assert.equal(executorAddress('  ' + operator + '  ', network, snapshot), getAddress(operator))
  for (const raw of [null, 123, [operator], {}, '', '0x123', zeroAddress, placeholder, network.hub, network.token,
    network.logAddress, treasury, address]) {
    assert.throws(() => configVars({ ...input, operator: raw }), { code: 'executor-address' })
  }
  const restricted = { ...snapshot, collectAuth: getAddress(operator) }
  merge(configVars({ ...input, snapshot: restricted }))
  for (const collectAuth of [undefined, address]) {
    assert.throws(() => configVars({ ...input, snapshot: { ...snapshot, collectAuth } }), { code: 'no-permission' })
  }
})

test('a snapshot with network metadata must match the selected chain, contracts and decimals', () => {
  const { chainId, hub, token, decimals } = input.network
  const bound = { ...snapshot, chainId, hub: hub.toLowerCase(), token: token.toLowerCase(), decimals }
  merge(configVars({ ...input, snapshot: bound }))
  for (const changed of [{ chainId: 1 }, { hub: address }, { token: zeroAddress }, { decimals: 6 }]) {
    assert.throws(() => configVars({ ...input, snapshot: { ...bound, ...changed } }), { code: 'invalid-snapshot' })
  }
})

test('rejects unknown networks, invalid treasuries and inconsistent paths', () => {
  for (const network of [undefined, { ...input.network }, { chainId: 999 }]) {
    assert.throws(() => configVars({ ...input, network }), { code: 'invalid-snapshot' })
  }
  const { hub, token, logAddress } = input.network
  for (const bad of ['', '0x123', zeroAddress, placeholder, hub, token, logAddress]) {
    assert.throws(() => configVars({ ...input, snapshot: { ...snapshot, treasury: bad } }), { code: 'invalid-snapshot' })
  }
  for (const bad of [null, { ...snapshot, path: orderToPath('invoice-007') }]) {
    assert.throws(() => configVars({ ...input, snapshot: bad }), { code: 'invalid-snapshot' })
  }
})

test('normal sweep requires readable logs with events disabled', () => {
  assert.throws(() => configVars({ ...input, strategy: 'auto' }), { code: 'invalid-mode' })
  for (const reason of [{ eventSwitch: true }, { logError: 'unavailable' }]) {
    const changed = { ...input, snapshot: { ...snapshot, ...reason } }
    assert.throws(() => configVars({ ...changed, strategy: 'normal' }), { code: 'event-mode' })
    for (const strategy of ['lean', 'reimburse']) merge(configVars({ ...changed, strategy }))
  }
})

test('reimbursement limits use 18 native decimals even for six-decimal tokens', () => {
  const options = { ...input, network: networks[1], strategy: 'reimburse' }
  for (const [advance, share, wei] of [
    ['0.000000000000000001', '1', '1'],
    ['9999999999999.999999999999999999', '150', '9'.repeat(31)],
  ]) {
    const env = merge(configVars({ ...options, advance, share }))
    assert.equal(env.MAX_GAS_ADVANCE_WEI, wei)
    assert.equal(env.MAX_ADVANCE_BPS, share)
  }
  for (const advance of [undefined, 1, '', '0', '0.0', '-1', '01', '1e-6', '1.0000000000000000001', '1'.repeat(14)]) {
    assert.throws(() => configVars({ ...options, advance }), { code: 'executor-cap' })
  }
  for (const share of [undefined, '', '0', '01', '-1', '0.5', '1e2', '151', '1000']) {
    assert.throws(() => configVars({ ...options, share }), { code: 'executor-cap' })
  }
})

test('export omits unrelated fields, credentials, logs, and RPC details', () => {
  const extra = {
    EXECUTOR_TOKEN: 'ssx_' + 'x'.repeat(43), SWEEP_PRIVATE_KEY: 'synthetic-only',
    CHANNEL_SECRET: 'example', WEBHOOK_URL: 'https://example.invalid', RPC_URL_56: 'https://rpc.invalid',
    logs: [{ id: 42n }], SCHEDULED: 'true', DRY_RUN: 'false',
  }
  const vars = configVars({ ...input, ...extra, snapshot: { ...snapshot, ...extra } })
  assert.deepEqual(vars, configVars(input))
  merge(JSON.parse(JSON.stringify(vars)))
})

test('a single order cannot smuggle a second channel or expose key-shaped input in errors', () => {
  for (const bad of ['', 'a,b', 'a b', 'a\nb', 'a\u0000b', 'a\u007fb', 'x'.repeat(101),
    '0x' + '12'.repeat(32), 'AB'.repeat(32), 'ssx_' + 'x'.repeat(43)]) {
    const invalid = { ...snapshot, order: bad, path: orderToPath(bad) }
    assert.throws(() => configVars({ ...input, snapshot: invalid }), {
      code: 'invalid-snapshot', message: 'invalid-snapshot',
    })
  }
})
