import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeFunctionData, keccak256, maxUint256, stringToBytes, zeroAddress } from 'viem'
import { database, quote, run, units, validateRow } from './shop.mjs'
import { isPaid, readCollect } from './collect.mjs'
import config from './collect.json' with { type: 'json' }

import { rates, replay, sample as env, simulatedChain } from './demo.mjs'

const create = ['create', 'id', '0.000000000000000010', '60']
const check = ['check', 'id']
const preview = ['preview', 'id']

function fixture(t) {
  const db = database(':memory:')
  t.after(() => db.close())
  const { state, client } = simulatedChain()
  state.paid_total = 2n
  return { state, go: (cmd, local = env) => run(db, client, cmd, local) }
}

test('offline replay counts both payments once across a sweep', async () => {
  const rows = await replay()
  assert.deepEqual(rows.map(row => row.delta), ['0', '6', '6', '10', '10'])
  assert.deepEqual(rows.map(row => row.newlyConfirmed), [false, false, false, true, false])
})

test('new hex order IDs are rejected and old orders keep their UTF-8 channel path', async t => {
  const db = database(':memory:')
  t.after(() => db.close())
  const { state, client } = simulatedChain()
  const id = '0x1234'
  const retry = () => run(db, client, ['create', id, '1'], env)
  await assert.rejects(retry(), /ambiguous_channel/)
  assert.equal(db.prepare('SELECT count(*) AS n FROM orders').get().n, 0)
  const { chainId, token, hub, decimals } = config
  const terms = JSON.stringify({ treasury: env.TREASURY, chainId, token, hub, decimals, due: units('1'), ttl: 1800 })
  db.prepare('INSERT INTO orders(id, channel, terms) VALUES (?, ?, ?)').run(id, id, terms)
  const first = await retry()
  assert.equal(first.path, keccak256(stringToBytes(id)))
  state.number++
  state.balance = 1n
  const partial = await run(db, client, ['check', id], env)
  assert.equal(partial.path, first.path)
  assert.equal(partial.status, 'pending')
  assert.equal(partial.newlyConfirmed, false)
})

test('expected wallet, receipt arithmetic, group total and the failure sentinel are checked', () => {
  const path = config.encodingTestOnly.path
  const row = { path, token: config.token, account: env.OPERATOR, balance: 0n, paid_total: 2n, received: 2n }
  const checkRow = (changes, total = 2n) => validateRow(env.OPERATOR, path,
    [{ accountinfos: [{ ...row, ...changes }], total_received: total }])
  assert.deepEqual(checkRow({}), row)
  assert.throws(() => checkRow({ account: env.TREASURY }), /unexpected account/)
  assert.throws(() => checkRow({ balance: 1n }), /inconsistent receipt/)
  assert.throws(() => checkRow({}, 3n), /inconsistent group/)
  assert.throws(() => checkRow({ paid_total: maxUint256, received: maxUint256 }, maxUint256), /Invalid receipt/)
})

test('the reader only checks the minimum increase while the shop reviews overpayments', () => {
  assert.equal(isPaid('10', '10', '5'), false)
  assert.equal(isPaid('10', '14', '5'), false)
  assert.equal(isPaid('10', '15', '5'), true)
  assert.equal(isPaid('10', '16', '5'), true)
  assert.throws(() => isPaid('10', '9', '5'), /below baseline/)
  assert.throws(() => isPaid(String(maxUint256 - 1n), String(maxUint256 - 1n), '2'), /invalid target/)
})

test('empty preview skips the call and preview never consumes confirmation', async t => {
  const { go, state } = fixture(t)
  await go(create)
  assert.equal((await go(preview)).preview.simulation, 'skipped-empty')
  assert.equal(state.call, undefined)
  state.number++
  state.balance = 10n
  assert.equal((await go(preview)).newlyConfirmed, false)
  assert.equal((await go(check)).newlyConfirmed, true)
})

test('concurrent checks produce one confirmation', async t => {
  const { go, state } = fixture(t)
  await go(create)
  state.number++
  state.balance = 10n
  const checks = await Promise.all([go(check), go(check)])
  assert.equal(checks.filter(row => row.newlyConfirmed).length, 1)
})

test('UTF-8 and exact positive amounts', () => {
  const {channel, path} = config.encodingTestOnly
  assert.equal(keccak256(stringToBytes(channel)),path)
  assert.equal(units('10.25'),'10250000000000000000')
  for (const bad of [10,'0','-1','1e3','1.0000000000000000001']) assert.throws(() => units(bad))
})

test('order retry, uniqueness and immutable terms', async t => {
  const {go} = fixture(t)
  const first = await go(create)
  assert.equal((await go(create)).wallet,first.wallet)
  assert.notEqual((await go(['create','other','10'])).wallet,first.wallet)
  await assert.rejects(go(['create','id','11']))
  await assert.rejects(go(check,{TREASURY:env.OPERATOR}))
})

test('split payments around a sweep, durable one-time confirmation', async t => {
  const {go,state} = fixture(t)
  assert.equal((await go(create)).baseline,'2')
  state.number++; state.balance = 6n
  assert.equal((await go(check)).status,'pending')
  state.number++; state.balance = 0n; state.paid_total = 8n
  assert.equal((await go(check)).delta,6n)
  state.number++; state.balance = 4n
  const paid = await go(check)
  assert.equal(paid.status,'confirmed')
  assert.equal(paid.newlyConfirmed,true)
  state.number++; state.timestamp = 300n
  assert.equal((await go(check)).newlyConfirmed,false)
  state.reorg = paid.blockNumber
  await assert.rejects(go(check),/hash changed/)
})

test('excess, decreasing total, expiry and uncertain timing require review', async t => {
  const {go,state} = fixture(t)
  await go(create)
  state.number++; state.balance = 11n
  assert.equal((await go(check)).status,'review')
  state.balance = 0n; state.paid_total = 1n
  assert.equal((await go(check)).status,'review')
  state.paid_total = 2n; state.timestamp = 161n
  assert.equal((await go(check)).status,'expired')
  state.balance = 10n
  assert.equal((await go(check)).status,'review')
})

test('RPC failure never initializes the baseline, reorg stops confirmation', async t => {
  const {go,state} = fixture(t)
  state.fail = true
  await assert.rejects(go(create),/RPC unavailable/)
  state.fail = false
  await assert.rejects(go(check),/Create the order first/)
  await go(create)
  state.reorg = state.number++; state.balance = 10n
  await assert.rejects(go(check),/hash changed/)
})

test('malformed row and deployment checks', async t => {
  const {go,state} = fixture(t)
  for (const patch of [{token:zeroAddress},{account:zeroAddress},{path:'0x'},{received:99n}]) {
    state.patch = patch
    await assert.rejects(go(create))
  }
  state.patch = {}; state.decimals = 6
  await assert.rejects(go(create),/Wrong deployment/)
  state.decimals = 18; state.version = 2n
  await assert.rejects(go(create),/Wrong deployment/)
})

test('operator gate, ABI, zero protocol fee and both previews agree', async t => {
  const {go,state} = fixture(t)
  const o = await go(create)
  state.auth = '0x' + '33'.repeat(20)
  await assert.rejects(go(preview),/Unauthorized/)
  assert.equal(state.call,undefined)
  state.auth = zeroAddress; state.number++; state.balance = 100n
  const {preview:p} = await go(preview)
  assert.equal(state.call.data,p.unsigned.data)
  const {functionName,args} = decodeFunctionData({abi:config.abi,data:p.unsigned.data})
  assert.equal(functionName,'collectLean')
  assert.equal(args[3],0n)
  assert.equal(args[4],0n)
  assert.equal(args[5],0n)
  assert.deepEqual(args.slice(0,3),[env.TREASURY,config.token,[o.path]])
  assert.equal(p.protocolFee,0n)
  assert.equal(p.netBeforeGas,100n)
  const gross = BigInt(units('100'))
  assert.equal(quote(gross,false,rates).netBeforeGas,gross)
  assert.equal(quote(gross,true,rates).netBeforeGas,gross)
  state.leanLogic = zeroAddress
  await assert.rejects(go(preview),/not registered/)
})

test('collect.mjs --preview uses the same unsigned lean calldata', async () => {
  const { state, client } = simulatedChain()
  const db = database(':memory:')
  const rpcClient = {
    ...client,
    async getChainId() { return 56 },
    async getBlockNumber() { return state.number },
    async readContract({ functionName, args, blockNumber }) {
      if (functionName === 'logicOf') return state.leanLogic
      if (functionName === 'decimals') return config.decimals
      return client.readContract({ functionName, args, blockNumber })
    },
  }
  const channel = 'lean-preview-channel'
  const order = await run(db, rpcClient, ['create', 'id', '0.000000000000000100', '60'], env)
  const saved = db.prepare('SELECT channel FROM orders WHERE id=?').get('id')
  state.number++
  state.balance = BigInt(units('100'))
  const opts = { ...env, CHANNEL: saved.channel, RPC_URL: 'https://bsc-dataseed.bnbchain.org' }
  const checked = await readCollect(opts, env.OPERATOR, rpcClient)
  const shop = await run(db, rpcClient, preview, env)
  db.close()

  assert.equal(order.id, 'id')
  assert.equal(checked.preview.protocolFee, '0')
  assert.equal(checked.preview.netBeforeGas, String(state.balance))
  assert.deepEqual(checked.preview.unsigned, shop.preview.unsigned)
  assert.equal(checked.preview.simulation, 'passed')
  assert.equal(state.call.data, shop.preview.unsigned.data)
})
