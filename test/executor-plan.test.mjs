import assert from 'node:assert/strict'
import test from 'node:test'
import {
  decodeFunctionData, encodeFunctionData, encodeFunctionResult, getAddress, keccak256, parseAbi, toBytes, toHex, zeroAddress,
} from 'viem'
import { orderToPath } from '@stapleport/collect-kit'
import { handleControl } from '../src/control.js'
import { hubAbi, logAbi } from '../site/chain-read.js'
import { executorBody, readExecutorPlan, readExecutorStatus } from '../site/executor-plan.js'
import { networks, testnet } from '../site/networks.js'

const account = getAddress('0x' + 'aa'.repeat(20))
const treasury = getAddress('0x' + 'bb'.repeat(20))
const address = getAddress('0x' + 'cc'.repeat(20))
const logic = getAddress('0x' + 'dd'.repeat(20))
const router = getAddress('0x' + 'ee'.repeat(20))
const pair = getAddress('0x' + 'ff'.repeat(20))
const order = 'mock-001'
const path = orderToPath(order)
const now = () => Math.floor(Date.now() / 1000)
const funds = 100n * 10n ** 18n
const gasPrice = 1000000000n
const gas = 240002n
const wire = data => JSON.stringify(data, (_, v) => typeof v === 'bigint' ? String(v) : v)
const json = data => JSON.parse(wire(data))

function fixture({ network = testnet, mode = 'lean', gasMode = 'manual', legacy = false } = {}) {
  const { chainId, hub, token, decimals } = network
  const normal = mode === 'normal'
  const auto = gasMode === 'auto'
  const swap = auto && token !== zeroAddress
  const balance = 100n * 10n ** BigInt(decimals)
  const paid = 55n
  const gasAdvance = auto ? 200001n * gasPrice : 0n
  const fee = normal ? balance / 100n : swap ? balance / 200n : gasAdvance
  const net = balance - fee
  const maxTokenIn = swap ? balance * 150n / 10000n : gasAdvance
  const minOut = swap ? gasAdvance : 0n
  const deadline = swap ? BigInt(now() + 130) : 0n
  const block = { blockNumber: 44n, blockHash: toHex(44, { size: 32 }), timestamp: BigInt(now()) }
  const settings = { collectAuth: account, eventSwitch: false, feeExempt: false }
  const channel = { address, balance, paid, received: balance + paid }
  const snapshot = { ...channel, ...settings, treasury, path, order, logAddress: network.logAddress,
    blockNumber: 42n, blockHash: toHex(42, { size: 32 }) }
  const rates = { owner_fee: 10n ** 16n, helper_fee: 0n, affiliate_fee: 0n, router }
  const metadata = {
    ok: true, chainId, hub, token, treasury, path, account, decimals, mode, gasMode, dryRun: true,
    registered: true, scheduled: false, authorized: true, gasBalance: funds, threshold: 1n,
    maxAdvanceWei: auto ? 10n ** 16n : 0n, maxShareBps: auto ? 100 : 0, gasReserveX: 3,
  }
  const details = {
    chainId, hub, token, treasury, path, account, decimals, address, mode, gasMode, dryRun: true,
    nonce: 2n, balance, paid, fee, net, gas, gasPrice, extraWei: chainId === 8453 ? 1_000_000n : 0n,
    gasAdvance, minPayout: normal ? net : balance - maxTokenIn, maxTokenIn, minOut, deadline, logic,
    logAddress: normal ? network.logAddress : null, router: swap ? router : null, pair: swap ? pair : null,
    validUntil: now() + 88,
  }
  const data = normal
    ? encodeFunctionData({ abi: hubAbi, functionName: 'imputationall', args: [{ treasury, tokentasks: [{ token, paths: [path] }] }] })
    : encodeFunctionData({ abi: hubAbi, functionName: 'collectLean', args: [treasury, token, [path], gasAdvance, minOut, deadline] })
  const { threshold, maxAdvanceWei, maxShareBps, gasReserveX } = metadata
  if (legacy) {
    delete details.extraWei
    delete metadata.gasReserveX
  }
  function preview(changes = {}) {
    const plan = { ...details, ...changes }
    const planId = keccak256(toBytes(wire({ plan, data, threshold, maxAdvanceWei, maxShareBps, gasReserveX })))
    return Object.fromEntries(Object.entries(json({ ...metadata, ...plan, planId })).reverse())
  }
  const raw = json(metadata)
  const status = readExecutorStatus(raw, { network, snapshot })
  const verified = []
  const session = {
    network,
    async blockAt(tag) { assert.equal(tag, 'latest'); return block },
    async verifyBlock(value) { verified.push(value.blockNumber) },
    async channelAt(target, height) {
      assert.equal(target.treasury, treasury)
      assert.equal(target.path, path)
      assert.equal(height, block.blockNumber)
      return channel
    },
    async settingsAt(value, height) {
      assert.equal(value, treasury)
      assert.equal(height, block.blockNumber)
      return settings
    },
    async signerBalance(value) { assert.equal(value, account); return funds },
    async hubView(name, args, height) {
      assert.equal(height, block.blockNumber)
      if (name === 'systeminfo') return rates
      assert.equal(name, 'logicOf')
      assert.deepEqual(args, [data.slice(0, 10)])
      return logic
    },
    async logAddressAt(height) { assert.equal(height, block.blockNumber); return network.logAddress },
  }
  const run = (reply = preview()) => readExecutorPlan(reply, { session, snapshot, status })
  return { network, raw, status, snapshot, block, session, settings, channel, rates, data, verified, preview, run }
}

test('builds only the seven public request fields and treats the returned policy as authoritative', () => {
  const { network, snapshot, raw } = fixture({ network: networks[56], gasMode: 'auto' })
  assert.deepEqual(executorBody({ network, snapshot, mode: 'normal', gasMode: 'manual' }), {
    chainId: 56, hub: network.hub, token: network.token, treasury, path, mode: 'normal', gasMode: 'manual',
  })
  const pendingTx = toHex(1n, { size: 32 })
  const status = readExecutorStatus({ ...raw, account: account.toLowerCase(), pendingTx, pendingStatus: 'pending' }, { network, snapshot })
  assert.equal(Object.isFrozen(status), true)
  assert.equal(status.mode, 'lean')
  assert.equal(status.gasMode, 'auto')
  assert.equal(status.account, account)
  assert.equal(status.gasBalance, funds)
  assert.equal(status.threshold, 1n)
  assert.equal(status.maxAdvanceWei, 10n ** 16n)
  assert.equal(status.pendingTx, pendingTx)
})

test('rejects a mismatched chain, signer, asset, authorization, or policy before any read', () => {
  const { network, raw, snapshot } = fixture()
  for (const bad of [
    { chainId: '78756' }, { hub: zeroAddress }, { token: logic }, { decimals: 6 }, { treasury: account },
    { path: toHex(3, { size: 32 }) }, { account: treasury }, { account: address }, { account: zeroAddress },
    { dryRun: 'false' }, { authorized: false }, { registered: 0 }, { scheduled: undefined }, { mode: 'direct' },
    { gasMode: 'auto' }, { maxShareBps: 1 }, { gasReserveX: 0 }, { gasBalance: 12 }, { threshold: '01' },
    { threshold: String(2n ** 256n) }, { maxAdvanceWei: '-1' }, { pendingStatus: 'raw message' }, { pendingTx: '0x01' },
  ]) assert.throws(() => readExecutorStatus({ ...raw, ...bad }, { network, snapshot }), { code: 'executor-mismatch' })
  for (const bad of [{ order: 'other' }, { chainId: 1 }, { token: logic }, { hub: zeroAddress }]) {
    assert.throws(() => executorBody({ network, snapshot: { ...snapshot, ...bad }, mode: 'lean', gasMode: 'auto' }))
  }
})

test('reconstructs standard and lean calls and checks reordered replies, Base extras and legacy previews', async () => {
  for (const options of [
    { mode: 'normal' }, { network: networks[56] }, { gasMode: 'auto' },
    { gasMode: 'auto', network: networks[56] }, { network: networks[8453] }, { legacy: true },
  ]) {
    const test = fixture(options)
    const plan = await test.run()
    assert.equal(Object.isFrozen(plan), true)
    assert.equal(plan.remote, true)
    assert.equal(plan.data, test.data)
    assert.equal(plan.account, account)
    assert.equal(plan.gasCost, gas * gasPrice + (options.network?.chainId === 8453 ? 1_000_000n : 0n))
    assert.equal(plan.fee + plan.net, plan.balance)
    assert.equal(plan.net >= plan.minPayout, true)
    assert.equal(typeof plan.validUntil, 'number')
    assert.equal(typeof plan.deadline, 'bigint')
    assert.equal(plan.received, test.snapshot.received)
    assert.deepEqual(test.verified, [42n, 44n])
  }
})

test('rejects altered plans, status drift and inadmissible transaction fields before contacting the selected RPC', async () => {
  const f = fixture()
  const preview = f.preview()
  for (const change of [
    { planId: toHex(23, { size: 32 }) }, { nonce: '3' }, { dryRun: false }, { registered: false },
    { account: router }, { scheduled: true }, { mode: 'normal' }, { gasReserveX: 2 }, { threshold: '2' },
    { balance: '1' }, { paid: '1' }, { address: router }, { gasPrice: 1 }, { gasPrice: '0' }, { gas: '6000001' },
    { extraWei: '1' }, { gasBalance: '1' }, { nonce: '9007199254740992' }, { net: '0' }, { logic: zeroAddress },
    { pendingTx: toHex(42, { size: 32 }) }, { to: router }, { value: '1' }, { data: f.data }, { rawTx: 'untrusted' },
  ]) await assert.rejects(f.run({ ...preview, ...change }))
  assert.deepEqual(f.verified, [])
})

test('refuses inconsistent compensation, deadlines, caps and claimed payouts even with a fresh digest', async () => {
  const f = fixture({ network: networks[56], gasMode: 'auto' })
  for (const change of [
    { minOut: 0n }, { gasAdvance: 0n }, { gas: gas - 1n }, { maxTokenIn: 0n }, { minPayout: 1n },
    { deadline: 0n }, { deadline: BigInt(now() + 4) }, { deadline: BigInt(now() + 190) },
    { validUntil: now() - 1 }, { validUntil: now() + 120 }, { router: null }, { pair: router },
    { fee: 2n * 10n ** 18n, net: 98n * 10n ** 18n },
  ]) await assert.rejects(f.run(f.preview(change)))
  const native = fixture({ gasMode: 'auto' })
  await assert.rejects(native.run(native.preview({ minOut: 1n })))
  const manual = fixture()
  await assert.rejects(manual.run(manual.preview({ gasAdvance: 1n })))
  const standard = fixture({ mode: 'normal' })
  const net = standard.snapshot.balance - 1n
  await assert.rejects(standard.run(standard.preview({ fee: 1n, net, minPayout: net })), { code: 'invalid-fee' })
})

test('checks the live channel, settings, ledger, implementation, funds and canonical block again', async () => {
  for (const [change, code] of [
    [f => { f.channel.balance++ }, 'stale-plan'],
    [f => { f.channel.paid++ }, 'stale-plan'],
    [f => { f.settings.collectAuth = router }, 'no-permission'],
    [f => { f.settings.eventSwitch = true }, 'event-mode'],
    [f => { f.settings.feeExempt = true }, 'stale-plan'],
    [f => { f.session.logAddressAt = async () => router }, 'stale-plan'],
    [f => { f.session.signerBalance = async () => 1n }, 'gas_reserve'],
    [f => { f.session.hubView = async () => router }, 'unverified-logic'],
    [f => { f.block.blockNumber = 41n }, 'stale-plan'],
    [f => { f.session.verifyBlock = async () => { throw Object.assign(new Error(), { code: 'rpc-failed' }) } }, 'rpc-failed'],
  ]) {
    const f = fixture({ mode: 'normal' })
    change(f)
    await assert.rejects(f.run(), { code })
  }
  const f = fixture({ network: networks[56], gasMode: 'auto' })
  f.rates.router = logic
  await assert.rejects(f.run(), { code: 'stale-plan' })
})

test('does not display a plan which expired while the chain checks were in progress', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1900000000000 })
  const f = fixture()
  f.session.verifyBlock = async block => {
    if (block === f.block) t.mock.timers.tick(89000)
  }
  await assert.rejects(f.run(), { code: 'preview_expired' })
})

const swapAbi = parseAbi([
  'function decimals() view returns (uint8)', 'function WETH() view returns (address)',
  'function factory() view returns (address)', 'function getPair(address,address) view returns (address)',
  'function token0() view returns (address)', 'function token1() view returns (address)',
  'function getReserves() view returns (uint112,uint112,uint32)',
  'function getAmountsIn(uint256,address[]) view returns (uint256[])',
  'function getAmountsOut(uint256,address[]) view returns (uint256[])',
])

function mockSwap(data, { token, decimals }) {
  const { functionName, args } = decodeFunctionData({ abi: swapAbi, data })
  const wrapped = '0x' + '12'.repeat(20)
  const answers = {
    decimals, WETH: wrapped, factory: '0x' + '34'.repeat(20), getPair: pair,
    token0: token, token1: wrapped, getReserves: [funds, funds, 1],
  }
  if (functionName === 'getAmountsIn') answers.getAmountsIn = [args[0] * 4n, args[0]]
  if (functionName === 'getAmountsOut') answers.getAmountsOut = [args[0], args[0] / 4n]
  return encodeFunctionResult({ abi: swapAbi, functionName, result: answers[functionName] })
}

async function privatePreview(t, options) {
  t.mock.timers.enable({ apis: ['Date'], now: 1900000010000 })
  const f = fixture(options)
  const { chainId, token } = f.network
  const endpoint = 'https://node.invalid'
  const calls = []
  const answer = ({ method, params }) => {
    calls.push(method)
    if (method === 'eth_chainId') return toHex(chainId)
    if (method === 'eth_getTransactionCount') return '0x02'
    if (method === 'eth_getBalance') return toHex(funds)
    if (method === 'eth_getCode') return '0x6101'
    if (method === 'eth_gasPrice') return toHex(gasPrice)
    if (method === 'eth_estimateGas') return toHex(200001n)
    if (method === 'eth_getBlockByNumber') return {
      number: toHex(f.block.blockNumber), timestamp: toHex(f.block.timestamp), hash: f.block.blockHash,
    }
    assert.equal(method, 'eth_call')
    if (getAddress(params[0].to) === f.network.logAddress) {
      return encodeFunctionResult({ abi: logAbi, functionName: 'getUserLogs', result: { logs: [], totalCount: 0n, hasMore: false } })
    }
    if (getAddress(params[0].to) !== f.network.hub) return mockSwap(params[0].data, f.network)
    const { functionName } = decodeFunctionData({ abi: hubAbi, data: params[0].data })
    const encode = result => encodeFunctionResult({ abi: hubAbi, functionName, result })
    if (functionName === 'logicOf') return encode(logic)
    if (functionName === 'treasury_settings') return encode([zeroAddress, 0n, false, false, account])
    if (functionName === 'treasuryView') return encode([zeroAddress, zeroAddress, 0n, false, false, false, account, false, 0, 0])
    if (functionName === 'systeminfo') return encode({ ...f.rates, gas_price_reward: 0n })
    if (functionName === 'long_system_log') return encode(f.network.logAddress)
    if (functionName === 'gettokensreceiveds') {
      const { balance, paid, received } = f.snapshot
      return encode([{ accountinfos: [{ path, token, account: address, balance, paid_total: paid, received }],
        total_received: received }])
    }
    assert.equal(functionName, options.mode === 'normal' ? 'imputationall' : 'collectLean')
    assert.equal(params[0].data, f.data)
    return '0x'
  }
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    assert.equal(new URL(target).origin, endpoint)
    const item = JSON.parse(init.body)
    return Response.json({ jsonrpc: '2.0', id: item.id, result: answer(item) })
  })
  const env = {
    EXECUTOR_TOKEN: 'ssx_' + 'x'.repeat(43), DRY_RUN: 'true', CHANNEL_ORDERS: order, TREASURY: treasury,
    ['RPC_URL_' + chainId]: endpoint, CHAIN_IDS: String(chainId), WALLET_GAS_RESERVE_X: '4',
    MIN_SWEEP: JSON.stringify({ [token]: '0.01' }),
    SWEEP_MODE: options.mode, GAS_MODE: options.gasMode, MAX_GAS_ADVANCE_WEI: '10000000000000000',
  }
  const request = async action => {
    const body = executorBody({ network: f.network, snapshot: f.snapshot, ...options })
    const reply = await handleControl(new Request('https://control.invalid/internal/executor/' + action, {
      method: 'POST', headers: { authorization: 'Bearer ' + env.EXECUTOR_TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }), env, { resolveExecutor: () => ({ wallet: { address: account } }) })
    const data = await reply.json()
    assert.equal(data.ok, true, data.error)
    return data
  }
  const status = readExecutorStatus(await request('status'), f)
  const raw = await request('preview')
  const plan = await readExecutorPlan(raw, { ...f, status })
  assert.equal(plan.gasReserveX, 4)
  assert.equal(plan.data, f.data)
  assert.equal(plan.planId, raw.planId)
  assert.equal(plan.dryRun, true)
  if (token !== zeroAddress) {
    assert.equal(plan.fee, plan.gasAdvance * 4n)
    assert.equal(plan.router, router)
    assert.equal(plan.pair, pair)
  }
  assert.equal(calls.includes('eth_estimateGas'), true)
  assert.equal(calls.some(name => name.startsWith('eth_send')), false)
}

for (const options of [
  { mode: 'normal', gasMode: 'manual' }, { mode: 'lean', gasMode: 'manual' },
  { mode: 'lean', gasMode: 'auto' }, { mode: 'lean', gasMode: 'auto', network: networks[56] },
]) {
  test(`private handler and browser agree on ${options.mode} / ${options.gasMode} / ${(options.network ?? testnet).asset} previews`,
    t => privatePreview(t, options))
}
