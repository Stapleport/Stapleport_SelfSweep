import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { decodeFunctionData, encodeFunctionResult, getAddress, toHex, zeroAddress } from 'viem'
import { channelInput, createReader, hubAbi } from '../site/chain-read.js'
import { collectRead } from '../templates/read/site/collect-reads.js'
import { testnet } from '../site/networks.js'
import { monitorChain } from '../src/monitor.js'

const treasury = '0x' + '11'.repeat(20)
const account = '0x' + '22'.repeat(20)
const token = '0x' + '33'.repeat(20)
const rpc = 'https://offline.invalid/'
const order = '0x1234'
const { path } = channelInput({ treasury, order })

function offline(t) {
  const state = { native: 10n, asset: 1n, swept: 0n }
  const answer = ({ id, method, params }) => {
    const send = result => ({ jsonrpc: '2.0', id, result })
    if (method === 'eth_chainId') return send(toHex(testnet.chainId))
    if (method === 'eth_getBlockByNumber') return send({ number: '0x5', hash: path, timestamp: '0x6' })
    assert.equal(method, 'eth_call')
    const { functionName, args } = decodeFunctionData({ abi: hubAbi, data: params[0].data })
    assert.equal(functionName, 'gettokensreceiveds')
    assert.equal(args[0], getAddress(state.treasury ?? treasury))
    if (state.hub) assert.equal(getAddress(params[0].to), getAddress(state.hub))
    const result = args[1].map(({ token, paths }) => {
      const received = token === zeroAddress ? state.native : state.asset
      const paid_total = token === zeroAddress ? state.swept : 0n
      const accountinfos = paths.map(path => ({ path, token, account, paid_total, balance: received - paid_total, received }))
      return { accountinfos, total_received: BigInt(paths.length) * received }
    })
    state.patch?.(result)
    return send(encodeFunctionResult({ abi: hubAbi, functionName, result }))
  }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), rpc)
    const body = JSON.parse(init.body)
    return Response.json(Array.isArray(body) ? body.map(answer) : answer(body))
  })
  return state
}

test('the reader pins an expected account and keeps the historical byte path', async t => {
  const state = offline(t)
  const reader = createReader({ ...testnet, rpc })
  const read = address => reader.channelAt({ treasury, path, address }, 5n)
  assert.equal(path, '0x56570de287d73cd1cb6092bb8fdee6173974955fdef345ae579ee9f475ea7432')
  state.swept = 10n
  assert.deepEqual(await read(account), { address: account, balance: 0n, paid: 10n, received: 10n })
  await assert.rejects(read(treasury), { code: 'rpc-failed' })
  state.patch = groups => { groups[0].accountinfos[0].account = zeroAddress }
  await assert.rejects(read(), { code: 'rpc-failed' })
})

test('the gateway preserves ABI field names and rejects duplicate, partial or inconsistent responses', async t => {
  const state = offline(t)
  const queries = [zeroAddress, token].map(token => ({ token, paths: [path] }))
  const request = () => collectRead(new Request(rpc + 'api/contract/call', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chainId: testnet.chainId, contractName: 'Imputations',
      contractAddress: testnet.hub, functionName: 'gettokensreceiveds', params: [treasury, queries] }),
  }), { ['RPC_URL_' + testnet.chainId]: rpc })
  state.swept = 10n
  const response = await request()
  assert.equal(response.status, 200)
  const { result } = await response.json()
  assert.equal(result[0].total_received, '10')
  assert.equal(result[0].accountinfos[0].paid_total, '10')
  assert.equal(result[1].accountinfos[0].received, '1')
  const checkInvalid = async patch => {
    state.patch = patch
    const invalid = await request()
    assert.equal(invalid.status, 502)
    assert.equal((await invalid.json()).error, 'inconsistent-result')
  }
  for (const patch of [
    groups => groups.pop(),
    groups => groups[0].accountinfos.pop(),
    groups => groups.reverse(),
    groups => groups[0].total_received++,
    groups => groups[0].accountinfos[0].balance++,
  ]) await checkInvalid(patch)
  queries[1].paths.push(path)
  await checkInvalid()
})

test('monitoring reports only increases, preserving every baseline on a regression or an invalid batch', async t => {
  const state = offline(t)
  const data = new Map()
  const STATE = { get: key => data.get(key) ?? null, put: (key, value) => data.set(key, value) }
  const observe = () => monitorChain({ STATE }, { orders: [order], tokens: [token], treasury }, testnet.chainId,
    { rpcUrl: rpc, imputations: testnet.hub })
  assert.deepEqual(await observe(), [])
  state.swept = 10n
  assert.deepEqual(await observe(), [])
  const original = new Map(data)
  state.native = 11n
  state.asset = 0n
  await assert.rejects(observe(), /below baseline/)
  assert.deepEqual(data, original)
  state.asset = 1n
  state.patch = groups => groups.pop()
  await assert.rejects(observe(), /invalid length/)
  assert.deepEqual(data, original)
  state.patch = null
  assert.deepEqual(await observe(), [{ chainId: testnet.chainId, channel: order, token: zeroAddress, path, delta: '1', received: '11' }])
  assert.deepEqual(await observe(), [])
})

test('monitoring isolates chains, Hubs and treasuries and resumes each scope across polling cycles', async t => {
  const state = offline(t)
  const { chainId } = testnet
  const first = getAddress('0x' + 'ab'.repeat(20))
  const second = getAddress('0x' + 'cd'.repeat(20))
  const hub = getAddress('0x' + 'ef'.repeat(20))
  const replacement = getAddress('0x' + 'ac'.repeat(20))
  const legacy = 'baseline:' + chainId
  const old = JSON.stringify({ [zeroAddress + ':' + path]: '8' })
  const data = new Map([[legacy, old]])
  async function observe(owner, contract, received, id = chainId) {
    const STATE = {
      get(key) {
        assert.notEqual(key, legacy)
        return data.get(key) ?? null
      },
      put(key, value) { data.set(key, value) },
    }
    state.treasury = owner
    state.hub = contract
    state.native = received
    const events = await monitorChain({ STATE }, { orders: [order], tokens: [], treasury: owner }, id,
      { rpcUrl: rpc, imputations: contract })
    return events.map(event => event.delta)
  }
  assert.deepEqual(await observe(first, hub, 8n), [])
  assert.deepEqual(await observe(second, hub, 0n), [])
  assert.deepEqual(await observe(second, hub, 11n), ['11'])
  assert.deepEqual(await observe(first, replacement, 42n), [])
  assert.deepEqual(await observe(first, replacement, 46n), ['4'])
  assert.deepEqual(await observe(first, hub, 5n, 56), [])
  assert.deepEqual(await observe(first, hub, 6n, '56'), ['1'])
  assert.deepEqual(await observe(first.toLowerCase(), hub.toLowerCase(), 10n, String(chainId)), ['2'])
  assert.deepEqual(await observe(first, hub, 10n), [])
  await assert.rejects(observe(first, hub, 9n), /below baseline/)
  assert.deepEqual(await observe(first, hub, 14n), ['4'])
  assert.deepEqual(await observe(second, hub, 12n), ['1'])
  assert.deepEqual(await observe(first, replacement, 47n), ['1'])
  assert.equal(data.size, 5)
  assert.equal(data.get(legacy), old)
})

test('omitting a token or path for a cycle does not erase its baseline', async t => {
  const state = offline(t)
  const data = new Map()
  const STATE = { get: key => data.get(key) ?? null, put: (key, value) => data.set(key, value) }
  const observe = (orders, tokens) => monitorChain({ STATE }, { orders, tokens, treasury }, testnet.chainId,
    { rpcUrl: rpc, imputations: testnet.hub })
  assert.deepEqual(await observe([order], [token]), [])
  state.native = 11n
  assert.deepEqual(await observe(['second'], []), [])
  state.native = 14n
  state.asset = 3n
  const changes = await observe([order, 'second'], [token])
  assert.deepEqual(changes.map(({ channel, token, delta }) => [channel, token, delta]), [
    [order, zeroAddress, '4'], ['second', zeroAddress, '3'], [order, token, '2'],
  ])
  assert.deepEqual(await observe([order, 'second'], [token]), [])
})

test('every Worker entry point includes the local receipt module without parent source imports', async () => {
  const file = 'src/portable/collect-kit/receipts.js'
  const source = await readFile(new URL('../' + file, import.meta.url), 'utf8')
  assert.equal(await readFile(new URL('../examples/bsc-usdt/receipts.js', import.meta.url), 'utf8'), source)
  for (const role of ['read', 'combined', 'executor']) {
    const dir = new URL('../templates/' + role + '/', import.meta.url)
    assert.equal(await readFile(new URL(file, dir), 'utf8'), source)
    if (role !== 'read') assert.equal(await readFile(new URL('src/monitor.js', dir), 'utf8'),
      await readFile(new URL('../src/monitor.js', import.meta.url), 'utf8'))
    const { metafile } = await build({ absWorkingDir: fileURLToPath(dir), entryPoints: ['index.js'],
      bundle: true, packages: 'external', platform: 'browser', format: 'esm', write: false, metafile: true })
    assert.ok(metafile.inputs[file], role)
    assert.ok(Object.keys(metafile.inputs).every(input => !input.startsWith('../')), role)
  }
})
