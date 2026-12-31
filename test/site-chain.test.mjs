import assert from 'node:assert/strict'
import test from 'node:test'
import {
  decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, getAddress,
  keccak256, parseAbiParameters, stringToHex, toHex, zeroAddress,
} from 'viem'
import {
  CHAIN_ID, HUB, RPC, checkSweep, connectWallet, prepareSweep, readSnapshot, readTreasuryLogs,
  sendSweep, switchChain,
} from '../site/chain.js'
import { createReader, hubAbi, logAbi } from '../site/chain-read.js'

const treasury = '0x1111111111111111111111111111111111111111'
const account = '0x2222222222222222222222222222222222222222'
const other = '0x3333333333333333333333333333333333333333'
const logic = '0x4444444444444444444444444444444444444444'
const logAddress = '0x5555555555555555555555555555555555555555'
const order = 'public-test-000001'
const path = keccak256(stringToHex(order))
const target = { treasury, order }
const hash = '0x' + 'aa'.repeat(32)
const blockHash = '0x' + 'bb'.repeat(32)
const amount = 123456789123456789n
const rates = { owner_fee: 5n * 10n ** 15n, helper_fee: 15n * 10n ** 15n,
  affiliate_fee: 10n ** 16n, gas_price_reward: 33n, router: other }
const expectedFee = amount * 5n / 1000n + amount * 15n / 1000n + amount / 100n
let sequence = 1000

function entry({ id = 4n, user = treasury, token = zeroAddress, value = amount, channelPath = path } = {}) {
  return {
    id, user, timestamp: 1700000000n, actionId: 1n, kind: 'Collect_token',
    addresses: [{ subId: 1n, name: 'token', target: token }],
    uints: [
      { subId: 2n, name: 'amount', amount: value },
      { subId: 3n, name: 'paths8', amount: (BigInt(channelPath) & 0xffffffffn) << 224n },
    ],
    datas: [],
  }
}

function leanEvent({ paidOut = amount, helper = 0n, paths = [path], token = zeroAddress } = {}) {
  return {
    address: HUB,
    topics: encodeEventTopics({ abi: hubAbi, eventName: 'LeanCollect', args: { treasury, token } }),
    data: encodeAbiParameters(parseAbiParameters('uint256, uint256, uint256, bytes32[]'), [amount, paidOut, helper, paths]),
  }
}

function testnet(t, overrides = {}) {
  const state = {
    address: getAddress(toHex(++sequence, { size: 20 })),
    walletChain: '0x133a4', rpcChain: '0x133a4', accounts: [account], collectAuth: zeroAddress,
    gasPrice: 1000n, gas: 200001n, funds: 10n ** 18n, balance: amount, paid: 123n,
    eventSwitch: false, exempt: false, logic, history: [], logs: [], receiptStatus: '0x1',
    submitted: null, rpcCalls: [], walletCalls: [], views: [], ...overrides,
  }
  const provider = {
    async request({ method, params }) {
      state.walletCalls.push({ method, params })
      if (method === 'eth_chainId') return state.walletChain
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return state.accounts
      if (method === 'wallet_switchEthereumChain') {
        if (state.rejectSwitch) throw Object.assign(new Error('Cancelled'), { code: 4001 })
        if (state.unknownChain) throw Object.assign(new Error('Unknown chain'), { code: 4902 })
        state.walletChain = params[0].chainId
        return null
      }
      if (method === 'wallet_addEthereumChain') {
        state.unknownChain = false
        return null
      }
      if (method === 'eth_sendTransaction') {
        if (state.reject) throw Object.assign(new Error('Cancelled'), { code: 4001 })
        state.submitted = params[0]
        return hash
      }
      throw new Error('Unexpected wallet method ' + method)
    },
  }
  function contract([tx, tag]) {
    const abi = tx.to === HUB ? hubAbi : logAbi
    const { functionName, args } = decodeFunctionData({ abi, data: tx.data })
    state.views.push({ to: tx.to, functionName, args, tag, tx })
    const post = tag === '0x10' && !state.empty
    const result = data => encodeFunctionResult({ abi, functionName, result: data })
    if (functionName === 'treasuryView') {
      return result([zeroAddress, zeroAddress, 0n, state.eventSwitch, false, false, state.collectAuth, state.exempt, 0, 0])
    }
    if (functionName === 'gettokensreceiveds') {
      const balance = post ? 0n : state.balance
      const paid_total = post ? state.balance + state.paid : state.paid
      const received = balance + paid_total + (state.inconsistent ? 1n : 0n)
      return result([{ accountinfos: [{ account: state.address, path, token: zeroAddress, balance, paid_total, received }],
        total_received: received }])
    }
    if (functionName === 'long_system_log') return result(logAddress)
    if (functionName === 'getUserLogs') {
      if (state.logFailure) throw new Error('history unavailable')
      const logs = post ? [state.newLog ?? entry(), ...state.history] : state.history
      return result({ logs: logs.slice(Number(args[2]), Number(args[2] + args[3])),
        totalCount: BigInt(logs.length), hasMore: BigInt(logs.length) > args[2] + args[3] })
    }
    if (functionName === 'logicOf') return result(state.logic)
    if (functionName === 'systeminfo') return result(rates)
    if (functionName === 'collectLean' || functionName === 'imputationall') {
      if (state.simulationFailure) throw new Error('execution reverted')
      if (state.drift) state.accounts = [other]
      return '0x'
    }
    throw new Error('Unexpected view ' + functionName)
  }
  function answer({ method, params }) {
    state.rpcCalls.push({ method, params })
    if (method === 'eth_chainId') return state.rpcChain
    if (method === 'eth_getBlockByNumber') {
      const number = params[0] === 'finalized' ? (state.submitted && !state.notFinal ? '0x10' : '0xe')
        : params[0] === 'latest' ? '0xf' : params[0]
      const tx = { ...state.submitted, hash, blockHash, input: state.submitted?.data, ...state.txOverride }
      const canonical = state.changedBlock && params[0].startsWith('0x') ? hash : blockHash
      const transactions = state.preceding ? [{}, tx] : [tx]
      return { number, timestamp: toHex(1700000000n), hash: canonical, transactions: params[1] ? transactions : [hash] }
    }
    if (method === 'eth_getBalance') return toHex(state.funds)
    if (method === 'eth_gasPrice') return toHex(state.gasPrice)
    if (method === 'eth_estimateGas') return toHex(state.gas)
    if (method === 'eth_call') return contract(params)
    if (method === 'eth_getTransactionReceipt') return {
      from: account, to: HUB, transactionHash: hash, blockNumber: '0x10', blockHash, transactionIndex: state.preceding ? '0x1' : '0x0',
      status: state.receiptStatus, logs: state.logs, gasUsed: '0x10000', effectiveGasPrice: '0x3e8',
    }
    throw new Error('Unexpected RPC method ' + method)
  }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://rpc-test.stapleport.com/')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.body.includes(order), false)
    const batch = JSON.parse(options.body)
    return Response.json(batch.map(call => {
      const header = { jsonrpc: '2.0', id: call.id }
      try {
        return { ...header, result: answer(call) }
      } catch (error) {
        return { ...header, error: { code: -32000, message: error.message } }
      }
    }))
  })
  const preview = (mode = 'normal') => prepareSweep({ ...target, provider, account, mode })
  return { state, provider, preview }
}

test('finalized channel and treasury records use one pinned 78756 block and keep raw order names local', async t => {
  const { state } = testnet(t, { history: [entry(), entry({ id: 3n, token: other })] })
  const snapshot = await readSnapshot(target)
  assert.equal(CHAIN_ID, 78756)
  assert.equal(RPC, 'https://rpc-test.stapleport.com')
  assert.equal(snapshot.blockNumber, 14n)
  assert.equal(snapshot.path, path)
  assert.equal(snapshot.address, state.address)
  assert.equal(snapshot.received, amount + 123n)
  assert.equal(snapshot.logAddress, logAddress)
  assert.equal(snapshot.logTotal, 2n)
  assert.equal(snapshot.logError, null)
  assert.deepEqual(snapshot.logs, [{ id: 4n, kind: 'Collect_token', timestamp: 1700000000n, token: zeroAddress,
    amount, paths: [path.slice(-8)] }])
  assert.ok(state.views.every(view => view.tag === '0xe'))
  assert.deepEqual(state.views.find(v => v.functionName === 'getUserLogs').args, [HUB, treasury, 0n, 50n])
  assert.deepEqual(state.walletCalls, [])
  const page = await readTreasuryLogs(treasury, { offset: 1n })
  assert.deepEqual(page.logs, [])
  assert.deepEqual(state.views.at(-1).args, [HUB, treasury, 1n, 50n])
})

test('unavailable storage records are distinct from empty history and prevent ordinary collection', async t => {
  const { preview } = testnet(t, { logFailure: true })
  const snapshot = await readSnapshot(target)
  assert.ok(snapshot.logError)
  assert.equal(snapshot.logTotal, null)
  assert.equal(snapshot.balance, amount)
  await assert.rejects(preview(), { code: 'rpc-failed' })
  assert.equal((await preview('lean')).fee, 0n)
})

test('refuses malformed input, wrong RPC network and inconsistent accounting', async t => {
  const { state, preview } = testnet(t, { rpcChain: '0x1' })
  await assert.rejects(readSnapshot({ treasury: zeroAddress, order }), { code: 'invalid-address' })
  await assert.rejects(readSnapshot({ treasury, order: ' ' }), { code: 'invalid-order' })
  await assert.rejects(preview('fallback'), { code: 'invalid-mode' })
  assert.equal(state.rpcCalls.length, 0)
  await assert.rejects(readSnapshot(target), { code: 'chain-mismatch' })
  state.rpcChain = '0x133a4'
  state.inconsistent = true
  await assert.rejects(readSnapshot(target), { code: 'rpc-failed' })
})

test('the signer panel reads the connected account on the selected chain without signing', async t => {
  const { state } = testnet(t, { funds: 1234567890123456789n })
  const reader = createReader()
  await assert.rejects(reader.signerBalance(zeroAddress), { code: 'invalid-address' })
  assert.equal(state.rpcCalls.length, 0)
  assert.equal(await reader.signerBalance(account), state.funds)
  assert.deepEqual(state.rpcCalls.map(call => call.method), ['eth_chainId', 'eth_getBalance'])
  assert.deepEqual(state.rpcCalls[1].params, [account, 'pending'])
  state.funds = 0n
  assert.equal(await reader.signerBalance(account), 0n)
  state.rpcChain = '0x1'
  await assert.rejects(reader.signerBalance(account), { code: 'chain-mismatch' })
  assert.deepEqual(state.walletCalls, [])
})

test('only explicit network selection switches or adds the fixed test chain', async t => {
  const { state, provider, preview } = testnet(t, { walletChain: '0x1', unknownChain: true })
  await assert.rejects(connectWallet(null), { code: 'no-wallet' })
  assert.equal(await connectWallet(provider), account)
  await assert.rejects(preview(), { code: 'chain-mismatch' })
  assert.ok(!state.walletCalls.some(c => c.method.startsWith('wallet_')))
  assert.equal(await switchChain(provider), CHAIN_ID)
  assert.deepEqual(state.walletCalls.find(c => c.method === 'wallet_addEthereumChain').params, [{
    chainId: '0x133a4', chainName: 'Stapleport Testnet', rpcUrls: [RPC],
    nativeCurrency: { name: 'Stapleport USD', symbol: 'USDSP', decimals: 18 },
  }])
  state.walletChain = '0x1'
  state.rejectSwitch = true
  await assert.rejects(switchChain(provider), { code: 'switch-rejected' })
})

test('checks authorization, selector, balance, gas and simulation before requesting a signature', async t => {
  const { state, preview } = testnet(t)
  for (const [key, value, code] of [
    ['accounts', [], 'no-account'], ['accounts', [other], 'account-changed'],
    ['collectAuth', other, 'no-permission'], ['logic', zeroAddress, 'unverified-logic'],
    ['eventSwitch', true, 'event-mode'], ['balance', 0n, 'empty-balance'],
    ['gasPrice', 50000000001n, 'gas-price-high'], ['funds', 220000000n, 'insufficient-funds'],
    ['simulationFailure', true, 'simulation-failed'],
  ]) {
    const prior = state[key]
    state[key] = value
    await assert.rejects(preview(), { code })
    state[key] = prior
  }
  state.collectAuth = account
  state.exempt = true
  assert.equal((await preview()).fee, 0n)
  assert.equal(state.submitted, null)
})

test('normal calldata, individually rounded fees, gas ceiling and finalized storage evidence', async t => {
  const { state, preview, provider } = testnet(t)
  const plan = await preview()
  assert.ok(Object.isFrozen(plan))
  assert.equal(plan.fee, expectedFee)
  assert.equal(plan.net, amount - expectedFee)
  assert.equal(plan.gas, 240002n)
  assert.equal(plan.gasCost, 240002000n)
  assert.equal(state.submitted, null)
  const hashes = []
  const result = await sendSweep(plan, { provider, onHash: value => hashes.push(value) })
  assert.deepEqual(hashes, [hash])
  assert.deepEqual(result, { hash, blockNumber: 16n, blockHash, gasCost: 65536000n, finalized: true, review: false, empty: false,
    swept: amount, paidOut: amount - expectedFee, logId: 4n })
  assert.deepEqual(state.submitted, {
    from: account, to: HUB, chainId: '0x133a4', value: '0x0', gas: toHex(plan.gas), gasPrice: '0x3e8', data: plan.data,
  })
  const decoded = decodeFunctionData({ abi: hubAbi, data: state.submitted.data })
  assert.equal(decoded.functionName, 'imputationall')
  assert.deepEqual(decoded.args, [{ treasury, tokentasks: [{ token: zeroAddress, paths: [path] }] }])
  assert.equal(state.views.filter(v => v.functionName === 'imputationall').length, 2)
  await assert.rejects(sendSweep(plan, { provider }), { code: 'stale-plan' })
})

test('rechecks the preview and wallet after simulation and blocks substituted plans', async t => {
  const { state, preview, provider } = testnet(t)
  const plan = await preview()
  await assert.rejects(sendSweep({ ...plan, data: '0x' }, { provider }), { code: 'stale-plan' })
  state.balance += 1n
  await assert.rejects(sendSweep(plan, { provider }), { code: 'stale-plan' })
  const plan2 = await preview()
  state.eventSwitch = true
  await assert.rejects(sendSweep(plan2, { provider }), { code: 'event-mode' })
  const plan3 = await preview('lean')
  state.drift = true
  await assert.rejects(sendSweep(plan3, { provider }), { code: 'account-changed' })
  assert.equal(state.submitted, null)
})

test('the approved gas limit must still be covered if a subsequent estimate drops', async t => {
  const { state, preview, provider } = testnet(t)
  const plan = await preview()
  state.gas = 100000n
  state.funds = plan.gasCost - 1n
  await assert.rejects(sendSweep(plan, { provider }), { code: 'insufficient-funds' })
  assert.equal(state.submitted, null)
})

test('an interrupted hash notification can be recovered without signing twice', async t => {
  const { state, preview, provider } = testnet(t)
  const plan = await preview()
  const onHash = () => { throw new Error('render interrupted') }
  await assert.rejects(sendSweep(plan, { provider, onHash }), { code: 'receipt-pending', hash })
  const result = await checkSweep(plan)
  assert.equal(result.finalized, true)
  assert.equal(state.walletCalls.filter(call => call.method === 'eth_sendTransaction').length, 1)
})

test('prior actions in the same block require a manual check of a successful storage sweep', async t => {
  const { preview, provider } = testnet(t, { preceding: true })
  const result = await sendSweep(await preview(), { provider })
  assert.equal(result.finalized, true)
  assert.equal(result.review, true)
  assert.equal(result.paidOut, null)
  assert.equal(result.empty, null)
})

test('lean collection in event mode has no advance and requires an exact matching event', async t => {
  const { state, preview, provider } = testnet(t, { eventSwitch: true, logs: [leanEvent()] })
  const plan = await preview('lean')
  assert.equal(plan.fee, 0n)
  const result = await sendSweep(plan, { provider })
  assert.equal(result.paidOut, amount)
  const decoded = decodeFunctionData({ abi: hubAbi, data: state.submitted.data })
  assert.equal(decoded.functionName, 'collectLean')
  assert.deepEqual(decoded.args, [treasury, zeroAddress, [path], 0n, 0n, 0n])
  for (const invalid of [leanEvent({ paths: [hash] }), leanEvent({ helper: 1n }), leanEvent({ token: other })]) {
    state.logs = [invalid]
    await assert.rejects(checkSweep(plan), { code: 'receipt-unverified', hash })
  }
})

test('successful but empty transactions are reported separately in both modes', async t => {
  const { preview, provider } = testnet(t, { empty: true })
  for (const mode of ['normal', 'lean']) {
    const result = await sendSweep(await preview(mode), { provider })
    assert.equal(result.empty, true)
    assert.equal(result.paidOut, 0n)
  }
})

test('a rejection or revert is never confirmed', async t => {
  const { state, preview, provider } = testnet(t, { reject: true })
  await assert.rejects(sendSweep(await preview(), { provider }), { code: 'user-rejected' })
  state.reject = false
  state.receiptStatus = '0x0'
  await assert.rejects(sendSweep(await preview(), { provider }), { code: 'reverted', hash })
})

test('inconsistent storage evidence or different calldata cannot satisfy the receipt check', async t => {
  const { state, preview, provider } = testnet(t, { newLog: entry({ channelPath: hash }) })
  const plan = await preview()
  assert.deepEqual(await sendSweep(plan, { provider }), {
    hash, blockNumber: 16n, blockHash, gasCost: 65536000n, finalized: true, review: true,
    empty: null, swept: null, paidOut: null,
  })
  state.newLog = entry()
  state.txOverride = { input: '0x' }
  await assert.rejects(checkSweep(plan), { code: 'receipt-unverified', hash })
  state.txOverride = {}
  assert.equal((await checkSweep(plan)).swept, amount)
  assert.equal(state.walletCalls.filter(c => c.method === 'eth_sendTransaction').length, 1)
})

test('rejects inconsistent hashes between finalized snapshots, historical reads and receipts', async t => {
  const { state, preview, provider } = testnet(t, { changedBlock: true })
  await assert.rejects(readSnapshot(target), { code: 'rpc-failed' })
  await assert.rejects(readTreasuryLogs(treasury), { code: 'rpc-failed' })
  const plan = await preview()
  await assert.rejects(sendSweep(plan, { provider }), { code: 'receipt-unverified', hash })
  await assert.rejects(preview(), { code: 'receipt-pending', hash })
  state.changedBlock = false
  assert.equal((await checkSweep(plan)).paidOut, amount - expectedFee)
})

test('does not finalize a mined receipt until the finalized block reaches its height', async t => {
  const { state, preview, provider } = testnet(t, { notFinal: true })
  const original = globalThis.setTimeout
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  t.mock.method(globalThis, 'setTimeout', (fn, delay, ...args) => {
    if (delay === 2000) {
      now += 91000
      return original(fn, 0, ...args)
    }
    return original(fn, delay, ...args)
  })
  const plan = await preview()
  await assert.rejects(sendSweep(plan, { provider }), { code: 'receipt-pending', hash })
  state.notFinal = false
  assert.equal((await checkSweep(plan)).paidOut, amount - expectedFee)
  assert.equal(state.walletCalls.filter(c => c.method === 'eth_sendTransaction').length, 1)
})
