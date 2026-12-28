import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeEventTopics, getAddress, parseAbi, parseEther, toHex, zeroAddress } from 'viem'
import { testToken, testnet } from '../site/networks.js'
import { checkTestPayment } from '../site/test-payment.js'

const address = getAddress('0x' + 'ca'.repeat(20))
const hash = '0x' + 'af'.repeat(32)
const blockHash = '0x' + 'a1'.repeat(32)
const snapshot = { address, blockNumber: 221n, blockHash }
const payment = { asset: 'TUSDT', target: address, hash, amount: 1000 }
const event = (from, to, amount = '1000') => ({
  address: testToken.token, transactionHash: hash, blockHash, removed: false,
  topics: encodeEventTopics({
    abi: parseAbi(['event Transfer(address indexed from,address indexed to,uint256 amount)']),
    eventName: 'Transfer', args: { from, to },
  }),
  data: toHex(parseEther(amount), { size: 32 }),
})
const transfer = event(zeroAddress, address)
const receipt = { blockNumber: '0xdd', status: '0x1', transactionHash: hash, blockHash, logs: [transfer] }
const reader = {
  network: testToken,
  rpc: async (method, args) => {
    assert.equal(method, 'eth_getTransactionReceipt')
    assert.deepEqual(args, [hash])
    return receipt
  },
  verifyBlock: async block => assert.deepEqual(block, { blockHash, blockNumber: 221n }),
}

test('a test transfer must match the selected asset, receipt and finalized canonical block', async () => {
  assert.equal(await checkTestPayment(reader, snapshot, payment), 'confirmed')
  assert.equal(await checkTestPayment({ ...reader, rpc: async () => null }, snapshot, payment), 'pending')
  assert.equal(await checkTestPayment(reader, { ...snapshot, blockNumber: 220n }, payment), 'pending')
  assert.equal(await checkTestPayment({ ...reader, network: testnet }, snapshot, payment), 'unknown')
  assert.equal(await checkTestPayment(reader, snapshot, { ...payment, target: zeroAddress }), 'unknown')
  assert.equal(await checkTestPayment(reader, { ...snapshot, blockHash: hash }, payment), 'unknown')
  assert.equal(await checkTestPayment({ ...reader, verifyBlock: async () => { throw Error('stale') } }, snapshot, payment), 'unknown')
})

test('never acknowledge the wrong amount, an unrelated transfer, a removed log, or an unverified transaction', async () => {
  for (const delta of [
    { transactionHash: blockHash }, { status: '0x0' }, { logs: [] },
    { logs: [{ ...transfer, address: zeroAddress }] }, { logs: [{ ...transfer, removed: true }] },
    { logs: [{ ...transfer, blockHash: hash }] }, { logs: [{ ...transfer, transactionHash: blockHash }] },
    { logs: [event(zeroAddress, address, '999')] }, { logs: [transfer, event(address, zeroAddress, '1')] },
    { logs: [event(zeroAddress, testToken.hub)] },
  ]) {
    const rpc = async () => ({ ...receipt, ...delta })
    assert.equal(await checkTestPayment({ ...reader, rpc }, snapshot, payment), 'unknown')
  }
})
