import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import {
  decodeFunctionData, decodeFunctionResult, encodeFunctionData,
  erc20Abi, formatUnits, getAddress, keccak256, parseAbi, parseEther, parseEventLogs, toHex,
} from 'viem'
import registry from '../registry.json' with { type: 'json' }

const host = '127.0.0.1'
assert(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === '1000'),
  'Usage: node scripts/test-swap-sp-fork.mjs [1000]')
const chain = 78756
const block = 2160
const blockHash = '0x93b34378ab127e30798ac2a38b87f900f116b8ff2aece17a749bf35696aaa98f'
const market = registry.chains[chain]
const upstream = market.meta.rpc
assert.equal(new URL(upstream).href, 'https://rpc-test.stapleport.com/')
const hub = getAddress(market.Imputations)
const token = getAddress(market.Test_usdt)
const router = getAddress(market.SwapRouter)
const wrapped = getAddress(market.WETH9)
const factory = getAddress(market.SwapFactory)
const asset = 'TUSDT'
const decimals = 18
const dexAbi = parseAbi([
  'function WETH() view returns (address)',
  'function factory() view returns (address)',
  'function getPair(address,address) view returns (address)',
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function getReserves() view returns (uint112,uint112,uint32)',
  'function getAmountsOut(uint256,address[]) view returns (uint256[])',
  'function swapExactETHForTokens(uint256,address[],address,uint256) payable returns (uint256[])',
  'event Swap(address indexed sender,uint256 amount0In,uint256 amount1In,uint256 amount0Out,uint256 amount1Out,address indexed to)',
])
const abi = registry.contracts.Imputations.abi
const fetchHttp = globalThis.fetch
const stateReads = new Set([
  'eth_chainId', 'eth_blockNumber', 'eth_getBlockByNumber', 'eth_getBlockByHash',
  'eth_getAccountInfo', 'eth_getCode', 'eth_getBalance', 'eth_getTransactionCount', 'eth_getStorageAt', 'eth_gasPrice',
])
const pageReads = new Set([
  'eth_chainId', 'eth_getBlockByNumber', 'eth_getBalance', 'eth_call', 'eth_getTransactionReceipt',
  'eth_estimateGas', 'eth_gasPrice',
])

async function listen(server) {
  server.listen(0, host)
  await once(server, 'listening')
  return server.address().port
}

async function freePort() {
  const lease = createServer()
  const port = await listen(lease)
  await new Promise(resolve => lease.close(resolve))
  return port
}

function checkReads(body, allowed) {
  for (const call of [JSON.parse(body)].flat()) {
    assert(allowed.has(call.method), 'Unexpected RPC method: ' + call.method)
  }
}

async function readOnly(req, res) {
  try {
    assert.equal(req.method, 'POST')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString()
    checkReads(body, stateReads)
    const result = await fetchHttp(upstream, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
      signal: AbortSignal.timeout(15000), redirect: 'error', credentials: 'omit',
    })
    assert(result.ok, 'Fork source returned HTTP ' + result.status)
    res.writeHead(200, { 'content-type': 'application/json' }).end(await result.text())
  } catch (error) {
    console.error(error.message)
    res.writeHead(502).end()
  }
}

async function run() {
  const source = createServer(readOnly)
  const origin = 'http://' + host + ':' + await listen(source)
  try {
    return await exerciseLocalFork(origin)
  } finally {
    source.closeAllConnections()
    await new Promise(resolve => source.close(resolve))
  }
}

async function exerciseLocalFork(origin) {
  const port = await freePort()
  const url = 'http://' + host + ':' + port + '/'
  const initialFunds = randomInt(10000, 1_000_000_000)
  const child = spawn(process.env.ANVIL_BIN || 'anvil', [
    '--host', host, '--port', String(port), '--silent', '--no-cors',
    '--fork-url', origin, '--fork-block-number', String(block), '--fork-state-by-number',
    '--chain-id', String(chain), '--hardfork', 'prague', '--no-storage-caching', '--no-fork-node-info',
    '--slots-in-an-epoch', '1', '--mnemonic-random', '--accounts', '3', '--balance', String(initialFunds),
  ], { stdio: 'ignore', cwd: tmpdir(), env: { PATH: process.env.PATH } })
  const closed = new Promise(resolve => child.once('close', resolve))
  const stop = () => child.kill('SIGTERM')
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const post = async (body, signal = AbortSignal.timeout(45000)) => {
    assert(child.pid && child.exitCode === null && !child.signalCode && !child.killed, 'Anvil stopped.')
    return fetchHttp(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
      redirect: 'error', credentials: 'omit', signal,
    })
  }
  async function rpc(method, params = []) {
    const response = await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })).catch(error => {
      if (error.name === 'TimeoutError') throw new Error('Local fork timed out during ' + method)
      throw error
    })
    assert(response.ok, method + ' returned HTTP ' + response.status)
    const { error, result } = await response.json()
    if (error) throw new Error(method + ': ' + error.message)
    return result
  }
  try {
    await once(child, 'spawn')
    globalThis.fetch = async (...args) => {
      const request = new Request(...args)
      assert.equal(request.url, url)
      assert.equal(request.method, 'POST')
      const body = await request.text()
      checkReads(body, pageReads)
      return post(body, request.signal)
    }
    const deadline = Date.now() + 45000
    let meta
    while (Date.now() < deadline) {
      try {
        meta = await rpc('anvil_metadata')
        break
      } catch (error) {
        if (error.cause?.code !== 'ECONNREFUSED') throw error
        await delay(100)
      }
    }
    assert(meta, 'Timed out waiting for the local fork.')
    assert.match(meta.clientVersion, /^anvil\//i)
    assert.match(meta.instanceId, /^0x[0-9a-f]{64}$/i)
    assert.equal(meta.chainId, chain)
    assert.equal(meta.forkedNetwork.chainId, chain)
    assert.equal(meta.forkedNetwork.forkBlockNumber, block)
    assert.equal(meta.forkedNetwork.forkBlockHash, blockHash)
    const accounts = (await rpc('eth_accounts')).map(address => getAddress(address))
    assert.equal(accounts.length, 3)
    assert.equal(new Set(accounts).size, 3)
    const native = async address => BigInt(await rpc('eth_getBalance', [address, 'latest']))
    for (const address of accounts) assert.equal(await native(address), parseEther(String(initialFunds)))
    async function write(method, params) {
      assert(['anvil_mine', 'eth_sendTransaction'].includes(method))
      assert.equal((await rpc('anvil_metadata')).instanceId, meta.instanceId)
      return rpc(method, params)
    }
    const mine = count => write('anvil_mine', [toHex(count)])
    const submit = async tx => {
      assert([token, hub, router].includes(tx.to))
      assert.equal(tx.from, tx.to === hub ? accounts[2] : accounts[1])
      if (tx.to === router) assert(BigInt(tx.value) > 0n && BigInt(tx.value) <= parseEther('1'))
      else assert.equal(tx.value, '0x0')
      const hash = await write('eth_sendTransaction', [tx])
      await mine(3)
      const receipt = await rpc('eth_getTransactionReceipt', [hash])
      assert.equal(receipt.status, '0x1')
      assert.equal(receipt.transactionHash, hash)
      assert.equal(getAddress(receipt.to), tx.to)
      assert.equal(getAddress(receipt.from), tx.from)
      const final = await rpc('eth_getBlockByNumber', ['finalized', false])
      assert(BigInt(final.number) >= BigInt(receipt.blockNumber))
      const canonical = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false])
      assert.equal(canonical.hash, receipt.blockHash)
      assert.equal(canonical.transactions[BigInt(receipt.transactionIndex)], hash)
      return receipt
    }
    await mine(1)
    await exercise({ accounts, rpc, submit, native })
  } finally {
    globalThis.fetch = fetchHttp
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    stop()
    const force = setTimeout(() => child.kill('SIGKILL'), 3000)
    await closed
    clearTimeout(force)
  }
}

async function exercise({ accounts, rpc, submit, native }) {
  const [treasury, payer, account] = accounts
  const { quoteCompensation } = await import('../src/lib/compensation.js')
  const { isCompensationGas } = await import('../src/portable/collect-kit/merchant-compensation.js')
  const read = async (to, abi, functionName, args = [], tag = 'latest') => {
    const data = encodeFunctionData({ abi, functionName, args })
    const result = await rpc('eth_call', [{ to, data }, tag])
    return decodeFunctionResult({ abi, functionName, data: result })
  }
  const balance = address => read(token, erc20Abi, 'balanceOf', [address])
  assert.equal(await read(token, erc20Abi, 'symbol'), asset)
  assert.equal(await read(token, erc20Abi, 'decimals'), decimals)
  for (const address of accounts) assert.equal(await balance(address), 0n)
  assert.equal((await read(hub, abi, 'systeminfo')).router, router)
  assert.equal(await read(router, dexAbi, 'WETH'), wrapped)
  assert.equal(await read(router, dexAbi, 'factory'), factory)
  const route = [wrapped, token]
  const pair = await read(factory, dexAbi, 'getPair', route)
  assert.equal(await read(pair, dexAbi, 'token0'), wrapped)
  assert.equal(await read(pair, dexAbi, 'token1'), token)
  const reserves = () => read(pair, dexAbi, 'getReserves')
  const [nativeDepth, tokenDepth] = await reserves()
  const budget = nativeDepth / 100n
  const [cost, bought] = await read(router, dexAbi, 'getAmountsOut', [budget, route])
  assert.equal(cost, budget)
  assert(bought > 0n && bought < tokenDepth)
  const head = await rpc('eth_getBlockByNumber', ['latest', false])
  const deadline = BigInt(Math.max(Number(head.timestamp), Math.floor(Date.now() / 1000))) + 600n
  const buy = encodeFunctionData({
    abi: dexAbi, functionName: 'swapExactETHForTokens', args: [bought, route, payer, deadline],
  })
  const purchase = await submit({ from: payer, to: router, data: buy, value: toHex(budget) })
  assert.equal(await balance(payer), bought)
  const [nativeBefore, tokenBefore] = await reserves()
  const poolInput = nativeBefore - nativeDepth
  assert(poolInput > 0n && poolInput <= budget)
  const buyEvents = parseEventLogs({
    abi: dexAbi, eventName: 'Swap', logs: purchase.logs.filter(log => getAddress(log.address) === pair),
  })
  assert.equal(buyEvents.length, 1)
  assert.equal(buyEvents[0].args.amount0In, budget)
  assert.equal(buyEvents[0].args.amount1Out, bought)
  assert.equal(tokenBefore, tokenDepth - bought)
  console.log(`Local pool ${pair}: bought ${formatUnits(bought, decimals)} ${asset} for ${formatUnits(budget, 18)} USDSP.`)

  const total = bought / 2n
  const path = keccak256(toHex('swap-' + asset))
  const paths = [path]
  const address = await read(hub, abi, 'getwalletadd', [treasury, path])
  const snapshot = async (held, paid) => {
    const final = await rpc('eth_getBlockByNumber', ['finalized', false])
    const [group] = await read(hub, abi, 'gettokensreceiveds', [treasury, [{ token, paths }]], final.number)
    const [row] = group.accountinfos
    assert.deepEqual([row.path, row.token, row.account], [path, token, address])
    assert.equal(row.balance, held)
    assert.equal(row.paid_total, paid)
    assert.equal(row.received, held + paid)
    assert.equal(group.total_received, row.received)
    assert.equal(await balance(address), held)
    assert.equal((await rpc('eth_getBlockByNumber', [final.number, false])).hash, final.hash)
  }

  await snapshot(0n, 0n)
  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [address, total] })
  await submit({ from: payer, to: token, data, value: '0x0' })
  await snapshot(total, 0n)
  assert.equal(await balance(payer), bought - total)

  const rpcCall = (method, params) => {
    assert(pageReads.has(method))
    return rpc(method, params)
  }
  const gasPrice = process.argv[2] === '1000' ? 1000n : BigInt(await rpc('eth_gasPrice'))
  const maxAdvanceWei = parseEther('0.01')
  const maxShareBps = 100
  const request = { rpcCall, hub, chainId: chain, treasury, token, paths, account, total, gasPrice, maxAdvanceWei, maxShareBps }
  const quote = await quoteCompensation(request)
  const { quotedTokenIn: sold, quotedNativeOut: helperEth, quotedPayout: paidOut } = quote
  assert.equal(quote.router, router)
  assert.equal(quote.pair, pair)
  assert(isCompensationGas({ native: false, gasPrice, gasAdvance: quote.gasAdvance, gas: quote.gas }))
  assert.equal(quote.gas, (quote.estimatedGas * 12n + 9n) / 10n)
  assert.equal(quote.minOut, quote.gasAdvance)
  assert(quote.gasAdvance > 0n && quote.gasAdvance <= helperEth && helperEth <= maxAdvanceWei)
  assert(sold > 0n && sold <= total * BigInt(maxShareBps) / 10000n)
  assert.equal(paidOut, total - sold)
  assert(paidOut >= quote.minPayout)
  const call = decodeFunctionData({ abi, data: quote.data })
  assert.equal(call.functionName, 'collectLean')
  assert.deepEqual(call.args, [treasury, token, paths, quote.gasAdvance, quote.minOut, quote.deadline])

  const before = await native(account)
  const pairBalance = await balance(pair)
  const receipt = await submit({
    from: account, to: hub, data: quote.data, value: '0x0', gas: toHex(quote.gas), gasPrice: toHex(gasPrice),
  })
  const events = (address, abi, eventName) => parseEventLogs({
    abi, eventName, logs: receipt.logs.filter(log => getAddress(log.address) === address),
  }).map(event => event.args)
  assert.deepEqual(events(hub, abi, 'LeanCollect'), [{ treasury, token, paths, swept: total, paidOut, helperEth }])
  assert.deepEqual(events(token, erc20Abi, 'Transfer'), [
    { from: address, to: hub, value: total },
    { from: hub, to: pair, value: sold },
    { from: hub, to: treasury, value: paidOut },
  ])
  assert.deepEqual(events(wrapped, erc20Abi, 'Transfer'), [{ from: pair, to: router, value: helperEth }])
  assert.deepEqual(events(pair, dexAbi, 'Swap'), [{
    sender: router, to: router, amount0In: 0n, amount1In: sold, amount0Out: helperEth, amount1Out: 0n,
  }])
  const [nativeAfter, tokenAfter] = await reserves()
  assert.equal(nativeBefore - nativeAfter, helperEth)
  assert(tokenAfter > tokenBefore && tokenAfter - tokenBefore <= sold)
  assert.equal(await balance(pair) - pairBalance, sold)
  const gasUsed = BigInt(receipt.gasUsed)
  assert(gasUsed > 21000n && gasUsed <= quote.gas)
  assert.equal(BigInt(receipt.effectiveGasPrice), gasPrice)
  const execution = gasUsed * gasPrice
  assert.equal(await native(account), before + helperEth - execution)
  assert.equal(await balance(account), 0n)
  assert.equal(await balance(treasury), paidOut)
  await snapshot(0n, total)
  await assert.rejects(quoteCompensation(request), { code: 'balance_changed' })
  assert.equal(BigInt(await rpc('eth_getTransactionCount', [account, 'latest'])), 1n)
  console.log(`Collected ${formatUnits(total, decimals)} ${asset}, sold ${formatUnits(sold, decimals)} ${asset}, treasury received ${formatUnits(paidOut, decimals)} ${asset}.`)
  console.log(`Estimated ${quote.estimatedGas} gas, used ${gasUsed} at ${gasPrice} wei. Execution cost ${execution} wei.`)
  console.log(`Target ${quote.gasAdvance} wei, helper received ${helperEth} wei, net change ${helperEth - execution} wei.`)
}

await run()
console.log(`Passed on the local Anvil fork of chain ${chain} at block ${block}.`)
