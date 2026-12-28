import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeFunctionData, encodeFunctionData, encodeFunctionResult, getAddress, toHex, zeroAddress } from 'viem'
import { encodeImputationallCalldata, encodeLeanCollect } from '@stapleport/collect-kit'
import registry from '../registry.json' with { type: 'json' }
import { availableAssets, marketForKey, marketKey, markets, networks, testnet, testToken } from '../site/networks.js'
import { createReader, hubAbi, logAbi } from '../site/chain-read.js'
import gateway from '../site/gateway.js'

const origin = 'https://lab.invalid'
const channel = '/api/v1/channel'
const logs = '/api/v1/logs'
const treasury = '0x1111111111111111111111111111111111111111'
const account = '0x2222222222222222222222222222222222222222'
const path = '0x' + 'ab'.repeat(32)
const assets = [testnet, testToken]
const balance = token => token === zeroAddress ? 7n : 9007199254740993123456n
const post = (route, body) => new Request(origin + route, {
  method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
})

async function read(input, status = 200, env) {
  const response = await gateway.fetch(input, env)
  assert.equal(response.status, status, input.url)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  return response.json()
}

function entries() {
  return assets.map(({ token }, index) => ({
    id: BigInt(index + 1), timestamp: 1700000000n, user: treasury, actionId: 1n, kind: 'Collect_token',
    addresses: [{ subId: 1n, name: 'token', target: token }],
    uints: [{ subId: 2n, name: 'amount', amount: balance(token) },
      { subId: 3n, name: 'paths8', amount: 0xababababn << 224n }],
    datas: [],
  }))
}

function answer({ method, params }) {
  if (method === 'eth_chainId') return toHex(78756)
  if (method === 'eth_getBlockByNumber') {
    assert.ok(['finalized', '0x870'].includes(params[0]))
    return { number: '0x870', hash: '0x' + '99'.repeat(32), timestamp: toHex(1700000000n) }
  }
  if (method === 'eth_getBalance') return '0x64'
  if (method === 'eth_estimateGas') return '0x40000'
  assert.equal(method, 'eth_call')
  const [{ to, data }, tag] = params
  assert.ok([testnet.hub, testnet.logAddress].includes(to))
  const abi = to === testnet.hub ? hubAbi : logAbi
  const { functionName, args } = decodeFunctionData({ abi, data })
  if (functionName === 'collectLean' || functionName === 'imputationall') {
    assert.equal(tag, 'latest')
    return '0x'
  }
  assert.equal(tag, '0x870')
  const encode = result => encodeFunctionResult({ abi, functionName, result })
  if (functionName === 'long_system_log') return encode(testnet.logAddress)
  if (functionName === 'treasuryView') return encode([zeroAddress, zeroAddress, 0n, false, false, false, treasury, true, 0, 0])
  if (functionName === 'getUserLogs') {
    assert.deepEqual(args, [testnet.hub, treasury, 0n, 50n])
    return encode({ logs: entries(), totalCount: 2n, hasMore: false })
  }
  assert.equal(functionName, 'gettokensreceiveds')
  const token = args[1][0].token
  assert.ok(assets.some(asset => asset.token === token))
  assert.deepEqual(args, [treasury, [{ token, paths: [path] }]])
  const row = { path, token, account, balance: balance(token), paid_total: 0n, received: balance(token) }
  return encode([{ accountinfos: [row], total_received: row.received }])
}

function offline(t, endpoint = testnet.rpc) {
  return t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (new URL(url).origin === origin) return gateway.fetch(new Request(url, init))
    assert.equal(new URL(url).href, new URL(endpoint).href)
    const body = JSON.parse(init.body)
    const respond = call => ({ jsonrpc: '2.0', id: call.id, result: answer(call) })
    return Response.json(Array.isArray(body) ? body.map(respond).reverse() : respond(body))
  })
}

test('78756 has two distinct asset keys and the six network defaults remain unchanged', async t => {
  const fetch = offline(t)
  assert.equal(markets.length, 6)
  assert.equal(networks[78756], testnet)
  assert.equal(testnet.token, zeroAddress)
  assert.equal(testnet.asset, 'USDSP')
  assert.deepEqual(testToken, {
    ...testnet, asset: 'TUSDT', token: getAddress(registry.chains[78756].Test_usdt),
    decimals: 18, readRpc: '/rpc/78756/tusdt',
  })
  assert.notEqual(testToken.token, zeroAddress)
  assert.equal(testToken.gas, 'USDSP')
  assert.deepEqual(availableAssets, [testnet, testToken, ...markets.slice(1)])
  assert.deepEqual(availableAssets.map(marketKey), ['78756', '78756-tusdt', '78753', '56', '1', '8453', '42161'])
  for (const m of availableAssets) assert.equal(marketForKey(marketKey({ ...m })), m)
  for (const bad of ['78756-TUSDT', '1-tusdt', '78756.0', 'constructor', [78756], null]) {
    assert.equal(marketForKey(bad), undefined)
  }
  const info = await read(new Request(origin + '/api/v1/network'))
  assert.deepEqual(info.networks, markets)
  assert.deepEqual(info.assets, availableAssets)
  assert.equal(info.asset, 'USDSP')
  assert.equal(fetch.mock.callCount(), 0)
})

test('direct and Worker readers isolate USDSP and TUSDT in the same channel and shared treasury history', async t => {
  offline(t)
  await Promise.all(assets.flatMap(m => [false, true].map(async viaWorker => {
    const reader = createReader(m, { viaWorker, origin })
    assert.equal(reader.url, viaWorker ? origin + m.readRpc : m.rpc)
    const snapshot = await reader.readPath(treasury, path)
    assert.equal(snapshot.address, account)
    assert.equal(snapshot.balance, balance(m.token))
    assert.equal(snapshot.logError, null)
    assert.equal(snapshot.logTotal, 2n)
    assert.equal(snapshot.logs.length, 1)
    assert.equal(snapshot.logs[0].token, m.token)
    assert.equal(snapshot.logs[0].amount, balance(m.token))
    assert.equal(await reader.signerBalance(treasury), 100n)
  })))
})

test('channel and log APIs select TUSDT explicitly while omitted asset defaults to USDSP', async t => {
  const env = { RPC_URL_78756: 'https://custom.invalid/own' }
  const fetch = offline(t, env.RPC_URL_78756)
  for (const body of [{}, { chainId: 78756 }, { asset: 'USDSP' }, { asset: 'TUSDT' }, { chainId: 78756, asset: 'TUSDT' }]) {
    const expected = body.asset === 'TUSDT' ? testToken : testnet
    const [snapshot, history] = await Promise.all([
      read(post(channel, { ...body, treasury, path }), 200, env),
      read(post(logs, { ...body, treasury, offset: 0 }), 200, env),
    ])
    for (const result of [snapshot, history]) {
      assert.equal(result.asset, expected.asset)
      assert.equal(result.token, expected.token)
      assert.equal(result.readRpc, expected.readRpc)
      assert.equal(result.rpc, testnet.rpc)
      assert.equal(result.logs.length, 1)
      assert.equal(result.logs[0].token, expected.token)
      assert.equal(result.logs[0].amount, String(balance(expected.token)))
      assert.doesNotMatch(JSON.stringify(result), /custom\.invalid/)
    }
    assert.equal(snapshot.balance, String(balance(expected.token)))
  }
  assert.ok(fetch.mock.calls.every(call => call.arguments[0] === env.RPC_URL_78756))
})

test('invalid chain and asset combinations cannot select arbitrary tokens or endpoints', async t => {
  const fetch = offline(t)
  for (const route of [channel, logs]) {
    const base = route === channel ? { treasury, path } : { treasury }
    for (const value of ['tusdt', 'USDT', 'Test_usdt', testToken.token, null, ['TUSDT'], 1, false]) {
      const data = await read(post(route, { ...base, asset: value }), 400)
      assert.deepEqual(data, { ok: false, error: 'unsupported-asset' })
    }
    for (const market of markets.slice(1)) {
      const data = await read(post(route, { ...base, chainId: market.chainId, asset: 'TUSDT' }), 400)
      assert.equal(data.error, 'unsupported-asset')
    }
    await read(post(route, { ...base, chainId: '78756-tusdt' }), 400)
    await read(post(route, { ...base, asset: 'TUSDT', token: testToken.token }), 400)
  }
  for (const route of ['/rpc/1/tusdt', '/rpc/78756/TUSDT', '/rpc/78756/usdt']) await read(post(route, {}), 404)
  assert.equal(fetch.mock.callCount(), 0)
})

function rpcCalls(token) {
  const tasks = [{ token, paths: [path] }]
  const to = testnet.hub
  const view = encodeFunctionData({ abi: hubAbi, functionName: 'gettokensreceiveds', args: [treasury, tasks] })
  const calls = [{ method: 'eth_call', params: [{ to, data: view }, '0x870'] }]
  for (const data of [encodeImputationallCalldata(treasury, tasks), encodeLeanCollect(treasury, token, [path])]) {
    const tx = { to, from: treasury, data, value: '0x0', gasPrice: '0x1' }
    calls.push({ method: 'eth_estimateGas', params: [tx] })
    calls.push({ method: 'eth_call', params: [{ ...tx, gas: '0x50000' }, 'latest'] })
  }
  return calls.map((entry, id) => ({ jsonrpc: '2.0', id, ...entry }))
}

test('the TUSDT route and both USDSP routes enforce the selected token on every read and simulation', async t => {
  const fetch = offline(t)
  for (const route of ['/rpc', '/rpc/78756', '/rpc/78756/tusdt']) {
    const token = route === testToken.readRpc ? testToken.token : zeroAddress
    const allowed = rpcCalls(token)
    const response = await read(post(route, allowed))
    assert.equal(response.length, 5)
    assert.ok(response.every(row => Object.hasOwn(row, 'result')))
    const expected = fetch.mock.callCount()
    for (const other of [token === zeroAddress ? testToken.token : zeroAddress, networks[56].token]) {
      for (const call of rpcCalls(other)) {
        const denied = await read(post(route, [{ ...allowed[0], id: 100 }, call]), 400)
        assert.equal(denied.error.code, -32602)
      }
    }
    const write = await read(post(route, { jsonrpc: '2.0', id: 0, method: 'eth_sendTransaction', params: [] }), 403)
    assert.equal(write.error.code, -32601)
    assert.equal(fetch.mock.callCount(), expected)
  }
  assert.equal(fetch.mock.callCount(), 3)
})
