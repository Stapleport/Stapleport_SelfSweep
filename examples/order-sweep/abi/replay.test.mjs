import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { id, Interface, toQuantity } from 'ethers'
import { checkAddresses, checkReverse } from './addresses.mjs'
import { verifyTrace } from './replay.mjs'

const load = name => JSON.parse(readFileSync(new URL('./' + name + '.json', import.meta.url)))

test('sweeping X leaves the T payment untouched', () => {
  const result = verifyTrace('two-treasuries', load('two-treasuries'))
  assert.equal(result.sweeps, 1)
  assert.deepEqual(result.rows.at(-1).slice(1), ['49', '49', '0', '7', '0', '7'])
})

test('the first batch leaves A short by 19 and the second pays out the rest', () => {
  const result = verifyTrace('two-orders', load('two-orders'))
  assert.equal(result.sweeps, 2)
  assert.deepEqual(result.rows[3].slice(1), ['0', '30', '0', '49', '79', '0'])
  assert.deepEqual(result.rows.at(-1).slice(1), ['0', '49', '0', '49', '98', '0'])
})

test('reject inconsistent receipt, answer, balance and cost evidence', () => {
  for (const change of [
    trace => { trace.steps[3].transaction.from = trace.addresses.T },
    trace => { trace.steps[3].transaction.logs.pop() },
    trace => { trace.steps[3].reads = trace.steps[2].reads },
    trace => { trace.steps[3].balances[0] = '1' },
    trace => { trace.steps[3].native[2] = '0' }
  ]) {
    const trace = load('two-orders')
    change(trace)
    assert.throws(() => verifyTrace('two-orders', trace))
  }
})

function sampleProvider({ code = '0x', chain = '0x7a69', changeHash = false } = {}) {
  const { hub, samples, blockNumber } = load('addresses')
  const tag = toQuantity(blockNumber)
  const abi = new Interface([
    'function Stapleport_version() view returns (uint256)',
    'function getwalletadd(address, bytes32) view returns (address)'
  ])
  let reads = 0
  async function request({ method, params }) {
    switch (method) {
      case 'eth_chainId': return chain
      case 'eth_blockNumber': return tag
      case 'eth_getBlockByNumber':
        assert.deepEqual(params, [tag, false])
        return { number: tag, hash: id(changeHash && reads++ ? 'new' : 'initial') }
      case 'eth_getCode':
        assert.equal(params[1], tag)
        assert(samples.some(row => row.first === params[0]))
        return code
      case 'eth_call': {
        assert.equal(params[0].to, hub)
        assert.equal(params[1], tag)
        const { name, args } = abi.parseTransaction(params[0])
        if (name === 'Stapleport_version') return abi.encodeFunctionResult(name, [1n])
        const sample = samples.find(row => id(row.channel) === args[1])
        const key = BigInt(args[0]) === 0xdeadn ? 'first' : 'other'
        return abi.encodeFunctionResult(name, [sample[key]])
      }
      default: assert.fail('Unexpected method ' + method)
    }
  }
  return { request }
}

test('exercise both address passes offline using the first two recorded pairs', async () => {
  const { hub, samples } = load('addresses')
  const result = await checkAddresses(sampleProvider(), hub, 2)
  assert.deepEqual(result.samples, samples.slice(0, 2))
  assert.equal((await checkReverse(sampleProvider(), result)).emptyCode, 2)
  await assert.rejects(checkAddresses(sampleProvider({ chain: '0x1' }), hub, 2), /local chain/)
  await assert.rejects(checkAddresses(sampleProvider({ changeHash: true }), hub, 2), /block changed/)
  await assert.rejects(checkReverse(sampleProvider({ code: '0x01' }), result), /already has code/)
})
