import assert from 'node:assert/strict'
import { CHAIN_ID, HUB, RPC, readSnapshot, readTreasuryLogs } from '../site/chain.js'

const [treasury = '0x1111111111111111111111111111111111111111', order = 'demo-000001'] = process.argv.slice(2)
const result = await readSnapshot({ treasury, order })
assert.equal(CHAIN_ID, 78756)
assert.equal(RPC, 'https://rpc-test.stapleport.com')
assert.equal(result.received, result.balance + result.paid)
assert.equal(result.logError, null)
const records = await readTreasuryLogs(treasury)
assert.equal(records.logError, null)
if (result.blockHash === records.blockHash) assert.deepEqual(result.logs, records.logs)
console.log(JSON.stringify({
  chainId: CHAIN_ID, rpc: RPC, hub: HUB, treasury: result.treasury, address: result.address,
  path: result.path, finalized: result.blockNumber, hash: result.blockHash,
  balanceWei: result.balance, sweptWei: result.paid, receivedWei: result.received,
  longSystemLog: result.logAddress, eventOnly: result.eventSwitch, records: result.logTotal,
}, (_, v) => typeof v === 'bigint' ? String(v) : v, 2))
