import assert from 'node:assert/strict'
import test from 'node:test'
import { checkNative } from '../scripts/check-native.mjs'

const recipient = '0x' + 'ab'.repeat(20)
const sender = '0x' + 'cd'.repeat(20)
const first = '0x' + 'ef'.repeat(32)
const second = '0x' + 'bc'.repeat(32)
const other = '0x' + 'ff'.repeat(32)
const blockHash = '0x' + '12'.repeat(32)
const hex = n => '0x' + n.toString(16)

function transfer(hash, index, value) {
  const common = { from: sender, to: recipient, blockHash, blockNumber: '0x23', transactionIndex: hex(index) }
  return {
    tx: { ...common, hash, value: hex(value), chainId: '0x133a4' },
    receipt: { ...common, transactionHash: hash, status: '0x1' },
  }
}

function mockNetwork(t) {
  const state = {
    chainId: '0x133a4', head: { number: '0x23', hash: blockHash },
    block: { number: '0x23', hash: blockHash, transactions: [first, second] },
    records: { [first]: transfer(first, 0, 10n ** 18n), [second]: transfer(second, 1, 1n) },
    calls: [],
  }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://rpc-test.stapleport.com')
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    const { jsonrpc, id, method, params } = JSON.parse(options.body)
    state.calls.push({ method, params })
    let result
    if (method === 'eth_chainId') result = state.chainId
    else if (method === 'eth_getBlockByNumber') {
      assert.equal(params[1], false)
      assert(['finalized', '0x23'].includes(params[0]))
      result = params[0] === 'finalized' ? state.head : state.block
    } else if (method === 'eth_getTransactionByHash') result = state.records[params[0]]?.tx ?? null
    else if (method === 'eth_getTransactionReceipt') result = state.records[params[0]]?.receipt ?? null
    else assert.fail('Unexpected method ' + method)
    return Response.json({ jsonrpc, id, result })
  })
  return state
}

test('invalid batches fail before the first network request', async t => {
  const { calls } = mockNetwork(t)
  for (const args of [[], [recipient, []], [recipient, [first, '0x12']], ['0x' + '00'.repeat(20), [first]]]) {
    await assert.rejects(checkNative(...args), /Usage/)
  }
  assert.deepEqual(calls, [])
})

test('two deposits share a block, duplicates count once and replay keeps exact amounts and stable keys', async t => {
  const { calls } = mockNetwork(t)
  const report = await checkNative(recipient.toUpperCase(), [first, second, first.toUpperCase()])
  assert.equal(report.chainId, 78756)
  assert.equal(report.recipient, recipient)
  assert.deepEqual(report.finalizedBlock, { number: '35', hash: blockHash })
  assert.equal(report.duplicatesSkipped, 1)
  assert.equal(report.finalizedTotalWei, '1000000000000000001')
  assert.equal(report.finalizedTotalUSDSP, '1.000000000000000001')
  assert.equal(calls.filter(c => c.method === 'eth_getTransactionByHash').length, 2)
  assert.equal(calls.filter(c => c.method === 'eth_getBlockByNumber').length, 2)
  assert.deepEqual(report.results.map(r => r.idempotencyKey), ['78756:' + first, '78756:' + second])
  assert.deepEqual(report.results.map(r => r.amountUSDSP), ['1', '0.000000000000000001'])
  assert.deepEqual(report.results.map(r => r.transactionIndex), ['0', '1'])
  const replay = await checkNative(recipient, [first, second])
  assert.deepEqual(report.results, replay.results)
})

test('verify an outgoing transfer by its actual recipient and compare the sender', async t => {
  const { records } = mockNetwork(t)
  for (const row of Object.values(records[first])) Object.assign(row, { from: recipient, to: sender })
  const report = await checkNative(sender, [first])
  assert.equal(report.results[0].status, 'finalized')
  assert.equal(report.results[0].from, recipient)
  assert.equal(report.results[0].to, sender)
  assert.equal((await checkNative(recipient, [first])).results[0].status, 'mismatch')
})

test('unknown hashes, missing receipts and mined transactions above finality stay pending', async t => {
  const state = mockNetwork(t)
  state.records[first].receipt = null
  state.head = { number: '0x22', hash: other }
  const report = await checkNative(recipient, [other, first, second])
  assert.deepEqual(report.results.map(r => r.reason), ['transaction-not-found', 'receipt-not-found', 'above-finalized'])
  assert(report.results.every(r => r.status === 'pending' && !r.idempotencyKey))
  assert.equal(report.finalizedTotalWei, '0')
})

test('reverted transactions produce no amount or key, other finalized transfers remain visible', async t => {
  const state = mockNetwork(t)
  state.head = { number: '0x24', hash: other }
  state.records[first].receipt.status = '0x0'
  const report = await checkNative(recipient, [first, second])
  assert.equal(report.results[0].status, 'failed')
  assert.equal(report.results[0].amountWei, undefined)
  assert.equal(report.results[0].idempotencyKey, undefined)
  assert.equal(report.results[1].status, 'finalized')
  assert.equal(report.finalizedTotalWei, '1')
})

test('inconsistent or unrelated transactions are excluded', async t => {
  const state = mockNetwork(t)
  const variants = [
    ['tx', { chainId: '0x1' }], ['tx', { chainId: null }], ['tx', { hash: other }],
    ['tx', { to: null }], ['tx', { to: sender }], ['tx', { from: recipient }], ['tx', { value: '0x0' }],
    ['receipt', { transactionHash: other }], ['receipt', { to: sender }], ['receipt', { from: recipient }],
    ['receipt', { blockNumber: '0x22' }], ['receipt', { blockHash: other }],
    ['receipt', { transactionIndex: '0x1' }], ['receipt', { status: '0x2' }],
  ]
  for (const [side, changes] of variants) {
    const record = transfer(first, 0, 1n)
    Object.assign(record[side], changes)
    state.records[first] = record
    const report = await checkNative(recipient, [first])
    assert.equal(report.results[0].status, 'mismatch')
    assert.equal(report.results[0].idempotencyKey, undefined)
    assert.equal(report.finalizedTotalWei, '0')
  }
})

test('canonical height, block hash, finality hash and transaction position must agree', async t => {
  const state = mockNetwork(t)
  const block = state.block
  for (const changes of [{ number: '0x24' }, { hash: other }, { transactions: [second, first] }]) {
    state.block = { ...block, ...changes }
    const report = await checkNative(recipient, [first])
    assert.equal(report.results[0].status, 'mismatch')
    assert.equal(report.finalizedTotalWei, '0')
  }
  state.block = block
  state.head.hash = other
  assert.equal((await checkNative(recipient, [first])).results[0].reason, 'canonical-block')
})

test('wrong network, unavailable finality, malformed quantities and RPC errors stop verification', async t => {
  const state = mockNetwork(t)
  state.chainId = '0x1'
  await assert.rejects(checkNative(recipient, [first]), /78756/)
  assert.equal(state.calls.length, 1)
  state.chainId = '0x133a4'
  const head = state.head
  state.head = null
  await assert.rejects(checkNative(recipient, [first]), /Block unavailable/)
  state.head = head
  state.records[first].tx.value = '1.5'
  await assert.rejects(checkNative(recipient, [first]), /quantity/)
  globalThis.fetch.mock.mockImplementation(async () => Response.json({ jsonrpc: '2.0', id: 1, error: { code: -1 } }))
  await assert.rejects(checkNative(recipient, [first]), /RPC error/)
})
