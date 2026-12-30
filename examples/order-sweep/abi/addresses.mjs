import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { getAddress, id, Interface, isHexString, toQuantity, ZeroAddress } from 'ethers'

const abi = new Interface([
  'function Stapleport_version() view returns (uint256)',
  'function getwalletadd(address treasury, bytes32 path) view returns (address)'
])
const T = getAddress('0x000000000000000000000000000000000000dead')
const X = getAddress('0x0000000000000000000000000000000000000001')
const digest = rows => createHash('sha256').update(rows.join('\n')).digest('hex')
const invoice = index => 'demo-invoice-' + (1001 + index)

async function reader(provider, hub, count, blockNumber) {
  assert(Number.isSafeInteger(count) && count >= 2 && count <= 10_000)
  const to = getAddress(hub)
  assert.notEqual(to, ZeroAddress)
  const request = (method, params = []) => provider.request({ method, params })
  assert.equal(BigInt(await request('eth_chainId')), 31337n, 'Use a local chain with ID 31337')
  const tag = toQuantity(blockNumber ?? await request('eth_blockNumber'))
  const blockHash = async () => {
    const block = await request('eth_getBlockByNumber', [tag, false])
    assert(block && isHexString(block.hash, 32), 'Missing pinned block')
    assert.equal(BigInt(block.number), BigInt(tag))
    return block.hash
  }
  const start = await blockHash()
  async function read(name, args) {
    const data = abi.encodeFunctionData(name, args)
    const result = await request('eth_call', [{ to, data }, tag])
    assert(isHexString(result, 32), 'Expected a single ABI word')
    return abi.decodeFunctionResult(name, result)[0]
  }
  assert.equal(await read('Stapleport_version', []), 1n, 'Expected a version 1 Hub')
  async function predict(owner, index) {
    const address = await read('getwalletadd', [owner, id(invoice(index))])
    assert.notEqual(address, ZeroAddress)
    return address.toLowerCase()
  }
  return {
    predict,
    blockNumber: Number(BigInt(tag)),
    code: address => request('eth_getCode', [address, tag]),
    finish: async () => assert.equal(await blockHash(), start, 'Pinned block changed')
  }
}

export async function checkAddresses(provider, hub, count = 10_000) {
  const chain = await reader(provider, hub, count)
  async function pass(owner) {
    const rows = []
    for (let i = 0; i < count; i++) rows.push(await chain.predict(owner, i))
    assert.equal(new Set(rows).size, count, 'Duplicate derived address')
    return rows
  }
  const first = await pass(T)
  const retry = await pass(T)
  const other = await pass(X)
  assert.deepEqual(retry, first, 'A repeated prediction changed')
  assert.equal(new Set([...first, ...other]).size, count * 2, 'Treasuries overlap')
  await chain.finish()
  return {
    hub: getAddress(hub), blockNumber: chain.blockNumber, count,
    first: digest(first), retry: digest(retry), other: digest(other),
    samples: [...new Set([0, 1, count - 1])].map(i => ({
      channel: invoice(i), first: first[i], other: other[i]
    }))
  }
}

export async function checkReverse(provider, { hub, blockNumber, count, first }) {
  const chain = await reader(provider, hub, count, blockNumber)
  const rows = new Array(count)
  for (let i = count - 1; i >= 0; i--) {
    rows[i] = await chain.predict(T, i)
    assert.equal(await chain.code(rows[i]), '0x', 'An invoice address already has code')
  }
  await chain.finish()
  assert.equal(new Set(rows).size, count)
  assert.equal(digest(rows), first, 'Reverse pass did not reproduce the first digest')
  return { distinct: count, emptyCode: count, ascendingDigest: digest(rows) }
}
