import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import {
  createPublicClient, decodeFunctionResult, encodeFunctionData, getAddress, http,
  isAddress, keccak256, stringToHex, toHex, zeroAddress,
} from 'viem'
import registry from '../registry.json' with { type: 'json' }
import { CHAIN_ID, HUB, RPC, readSnapshot } from '../site/chain.js'
import { logAbi } from '../site/chain-read.js'
import { encodeImputationallCalldata, encodeLeanCollect } from '../src/portable/collect-kit/index.js'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { previous: { type: 'string' }, offset: { type: 'string', default: '0' }, at: { type: 'string' } },
})
const [input = '0x1111111111111111111111111111111111111111', order = 'demo-000001'] = positionals
assert(positionals.length <= 2 && isAddress(input) && input !== zeroAddress, 'Expected a non-zero treasury address')
assert(/^[A-Za-z0-9_-]{4,64}$/.test(order) && !/^0x[0-9a-f]*$/i.test(order), 'Use a non-hex ASCII channel ID')
const treasury = getAddress(input)
const path = keccak256(stringToHex(order))
const token = zeroAddress
const tasks = [{ token, paths: [path] }]
const chain = registry.chains[78756]
const abi = registry.contracts.Imputations.abi
assert.equal(CHAIN_ID, 78756)
assert.equal(RPC, 'https://rpc-test.stapleport.com')
assert.equal(chain.meta.rpc, RPC)
assert.equal(getAddress(chain.Imputations), HUB)

function uint(value) {
  assert(typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value), 'Expected an unsigned decimal string')
  const n = BigInt(value)
  assert(n < 2n ** 256n)
  return n
}

const offset = uint(values.offset)
const limit = 50n
const previous = values.previous === undefined ? null : JSON.parse(values.previous)
const client = createPublicClient({ transport: http(RPC, {
  retryCount: 0, timeout: 12000, fetchOptions: { redirect: 'error', credentials: 'omit' },
}) })
const requests = {}

async function view(name, args = [], options = {}) {
  const { key = name, to = HUB, contract = abi, height = blockNumber } = options
  const data = encodeFunctionData({ abi: contract, functionName: name, args })
  const params = [{ to, data }, toHex(height)]
  requests[key] = { jsonrpc: '2.0', id: Object.keys(requests).length + 1, method: 'eth_call', params }
  const result = await client.request({ method: 'eth_call', params })
  return decodeFunctionResult({ abi: contract, functionName: name, data: result })
}

async function channel(height, key) {
  const groups = await view('gettokensreceiveds', [treasury, tasks], { height, key })
  assert.equal(groups.length, 1)
  assert.equal(groups[0].accountinfos.length, 1)
  const row = groups[0].accountinfos[0]
  assert.equal(row.token, token)
  assert.equal(row.path, path)
  assert.equal(row.received, row.balance + row.paid_total)
  assert.equal(row.received, groups[0].total_received)
  return row
}

assert.equal(await client.getChainId(), CHAIN_ID)
const snapshot = await readSnapshot({ treasury, order })
assert.equal(snapshot.path, path)
const blockNumber = values.at === undefined ? snapshot.blockNumber : uint(values.at)
assert(blockNumber <= snapshot.blockNumber, 'Height exceeds the finalized head')
const block = await client.getBlock({ blockNumber })
assert.equal(block.number, blockNumber)
assert.match(block.hash, /^0x[0-9a-f]{64}$/i)
const normal = encodeImputationallCalldata(treasury, tasks)
const lean = encodeLeanCollect(treasury, token, [path])
assert.equal(normal, encodeFunctionData({ abi, functionName: 'imputationall', args: [{ treasury, tokentasks: tasks }] }))
assert.equal(lean, encodeFunctionData({ abi, functionName: 'collectLean', args: [treasury, token, [path], 0n, 0n, 0n] }))

const [address, row, settings, logAddress, rates, normalLogic, leanLogic] = await Promise.all([
  view('getwalletadd', [treasury, path]),
  channel(blockNumber),
  view('treasuryView', [treasury]),
  view('long_system_log'),
  view('systeminfo'),
  view('logicOf', [normal.slice(0, 10)], { key: 'logicOfNormal' }),
  view('logicOf', [lean.slice(0, 10)], { key: 'logicOfLean' }),
])
assert.notEqual(address, zeroAddress)
assert.equal(address, row.account)
assert.notEqual(logAddress, zeroAddress)
const page = await view('getUserLogs', [HUB, treasury, offset, limit], { to: logAddress, contract: logAbi })
assert(page.logs.every(entry => entry.user === treasury))
const [,,, eventSwitch,,, collectAuth, feeExempt, collectCount, paidCount] = settings
if (blockNumber === snapshot.blockNumber) {
  assert.equal(snapshot.blockHash, block.hash)
  assert.equal(snapshot.logError, null)
  assert.deepEqual(
    [snapshot.address, snapshot.balance, snapshot.paid, snapshot.received, snapshot.logAddress, snapshot.logTotal,
      snapshot.eventSwitch, snapshot.collectAuth, snapshot.feeExempt],
    [address, row.balance, row.paid_total, row.received, logAddress, page.totalCount, eventSwitch, collectAuth, feeExempt],
  )
}

const identity = { chainId: CHAIN_ID, hub: HUB, treasury, path, address, token }
const checkpoint = { ...identity, blockNumber, blockHash: block.hash, receivedWei: row.received }
let deltaWei = null
if (values.previous !== undefined) {
  for (const [field, value] of Object.entries(identity)) assert.equal(previous?.[field], value, 'Checkpoint mismatch: ' + field)
  const height = uint(previous.blockNumber)
  assert(height <= blockNumber, 'Checkpoint is ahead of this block')
  const prior = height === blockNumber ? row : await channel(height, 'previousReceived')
  assert.equal((await client.getBlock({ blockNumber: height })).hash, previous.blockHash, 'Checkpoint block changed')
  assert.equal(prior.account, address)
  assert.equal(prior.received, uint(previous.receivedWei), 'Checkpoint total changed')
  assert(row.received >= prior.received, 'Cumulative receipts decreased')
  deltaWei = row.received - prior.received
}

assert.equal((await client.getBlock({ blockNumber })).hash, block.hash, 'Snapshot block changed')
console.log(JSON.stringify({
  rpc: RPC, checkpoint, balanceWei: row.balance, paidTotalWei: row.paid_total, deltaWei,
  treasuryView: { eventSwitch, collectAuth, feeExempt, collectCount, paidCount },
  systeminfo: rates,
  history: { logAddress, offset, limit, ...page },
  calldata: {
    normal: { to: HUB, value: '0x0', data: normal, selector: normal.slice(0, 10), logic: normalLogic },
    lean: { to: HUB, value: '0x0', data: lean, selector: lean.slice(0, 10), logic: leanLogic },
  },
  requests,
}, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2))
