import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import {
  decodeFunctionData, decodeFunctionResult, encodeAbiParameters, encodeFunctionData,
  erc20Abi, getAddress, keccak256, formatUnits, parseAbi, parseEther, parseEventLogs, toHex,
} from 'viem'
import registry from '../registry.json' with { type: 'json' }

const host = '127.0.0.1'
const selected = process.argv[2] ?? '56'
assert(['56', '8453'].includes(selected) && process.argv.length <= 3, 'Use chain 56 or 8453.')
const chain = Number(selected)
const { name, asset, decimals, token, balanceSlot, block, blockHash, upstream } = {
  56: {
    name: 'BSC', asset: 'USDT', decimals: 18, balanceSlot: 1n,
    token: '0x55d398326f99059fF775485246999027B3197955',
    block: 141958356, blockHash: '0xc15ee4a38364c17483abe2d6ac393e492911c2a656602bb0a820fdd7b23767d4',
    upstream: 'https://bsc-rpc.publicnode.com',
  },
  8453: {
    name: 'Base', asset: 'USDC', decimals: 6, balanceSlot: 9n,
    token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    block: 76290392, blockHash: '0xb40cbe02f6a52f7923f5d356281eb2456cadb2709121d85dd9793463572b97f1',
    upstream: 'https://base-rpc.publicnode.com',
  },
}[chain]
const hub = getAddress(registry.chains[chain].Imputations)
assert.equal(getAddress(registry.chains[chain][asset]), token)
const unit = 10n ** BigInt(decimals)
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
      assert.equal((await rpc('anvil_metadata')).instanceId, meta.instanceId)
      return rpc(method, params)
    }
    const mine = count => write('anvil_mine', [toHex(count)])
    const submit = async tx => {
      assert([token, hub].includes(tx.to))
      assert.equal(tx.from, tx.to === token ? accounts[1] : accounts[2])
      assert.equal(tx.value, '0x0')
      const hash = await write('eth_sendTransaction', [tx])
      await mine(3)
      const receipt = await rpc('eth_getTransactionReceipt', [hash])
      assert.equal(receipt.status, '0x1')
      return receipt
    }
    await mine(1)
    await exercise({ accounts, url, rpc, write, mine, submit, native })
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

async function baseFees(rpc, receipt) {
  const vault = '0x420000000000000000000000000000000000001a'
  const oracle = '0x420000000000000000000000000000000000000f'
  const height = receipt.blockNumber
  const block = await rpc('eth_getBlockByNumber', [height, false])
  assert.deepEqual(block.transactions, [receipt.transactionHash])
  const vaultAt = async tag => BigInt(await rpc('eth_getBalance', [vault, tag]))
  const l1 = await vaultAt(height) - await vaultAt(toHex(BigInt(height) - 1n))
  if (receipt.l1Fee != null) assert.equal(BigInt(receipt.l1Fee), l1)
  const abi = parseAbi(['function getOperatorFee(uint256) view returns (uint256)'])
  const data = encodeFunctionData({ abi, functionName: 'getOperatorFee', args: [BigInt(receipt.gasUsed)] })
  const operator = BigInt(await rpc('eth_call', [{ to: oracle, data }, height]))
  assert(l1 > 0n && operator >= 0n)
  console.log(`Base: ${l1} wei for L1 data and ${operator} wei for the operator`)
  return l1 + operator
}

async function exercise({ accounts, url, rpc, write, mine, submit, native }) {
  const [treasury, payer, account] = accounts
  const total = 100n * unit
  const read = async (functionName, args = []) => {
    const data = encodeFunctionData({ abi: erc20Abi, functionName, args })
    const result = await rpc('eth_call', [{ to: token, data }, 'latest'])
    return decodeFunctionResult({ abi: erc20Abi, functionName, data: result })
  }
  const balance = address => read('balanceOf', [address])
  assert.equal(await read('symbol'), asset)
  assert.equal(await read('decimals'), decimals)
  for (const address of accounts) assert.equal(await balance(address), 0n)
  const slot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [payer, balanceSlot]))
  await write('anvil_setStorageAt', [token, slot, toHex(total, { size: 32 })])
  await mine(3)
  assert.equal(await balance(payer), total)
  const { networks } = await import('../site/networks.js')
  const { createReader } = await import('../site/chain-read.js')
  const { quoteCompensation } = await import('../src/lib/compensation.js')
  const market = networks[chain]
  assert.equal(market.hub, hub)
  assert.equal(market.token, token)
  assert.equal(market.decimals, decimals)
  const { readSnapshot } = createReader({ ...market, rpc: url })
  const input = { treasury, order: 'swap-' + asset }
  const snapshot = async (held, paid) => {
    const row = await readSnapshot(input)
    assert.equal(row.balance, held)
    assert.equal(row.paid, paid)
    assert.equal(row.received, held + paid)
    assert.equal(await balance(row.address), held)
    assert.equal(row.logError, null)
    assert.equal(row.logAddress, market.logAddress)
    assert.equal(row.logTotal, 0n)
    assert.deepEqual(row.logs, [])
    return row
  }

  const { address, path } = await snapshot(0n, 0n)
  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [address, total] })
  await submit({ from: payer, to: token, data, value: '0x0' })
  assert.equal((await snapshot(total, 0n)).address, address)
  assert.equal(await balance(payer), 0n)

  const rpcCall = (method, params) => {
    assert(pageReads.has(method))
    return rpc(method, params)
  }
  const gasPrice = BigInt(await rpc('eth_gasPrice'))
  const maxAdvanceWei = parseEther('0.01')
  const maxShareBps = 100
  const paths = [path]
  const request = { rpcCall, hub, chainId: chain, treasury, token, paths, account, total, gasPrice, maxAdvanceWei, maxShareBps }
  const quote = await quoteCompensation(request)
  const { router, pair, quotedTokenIn: sold, quotedNativeOut: helperEth, quotedPayout: paidOut } = quote
  assert.equal(router, getAddress(registry.chains[chain].PancakeRouter))
  assert.equal(quote.gasAdvance, quote.estimatedGas * gasPrice)
  assert.equal(quote.minOut, quote.gasAdvance)
  assert(quote.gasAdvance > 0n && quote.gasAdvance <= helperEth && helperEth <= maxAdvanceWei)
  assert(sold > 0n && sold <= total * BigInt(maxShareBps) / 10000n)
  assert.equal(paidOut, total - sold)
  assert(paidOut >= quote.minPayout)
  const call = decodeFunctionData({ abi, data: quote.data })
  assert.equal(call.functionName, 'collectLean')
  assert.deepEqual(call.args, [treasury, token, paths, quote.gasAdvance, quote.minOut, quote.deadline])

  const before = await native(account)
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
  const wrapped = getAddress(registry.chains[chain].WBNB)
  assert.deepEqual(events(wrapped, erc20Abi, 'Transfer'), [{ from: pair, to: router, value: helperEth }])
  const poolAbi = parseAbi([
    'event Swap(address indexed sender,uint256 amount0In,uint256 amount1In,uint256 amount0Out,uint256 amount1Out,address indexed to)',
  ])
  const tokenFirst = BigInt(token) < BigInt(wrapped)
  assert.deepEqual(events(pair, poolAbi, 'Swap'), [{
    sender: router, to: router,
    amount0In: tokenFirst ? sold : 0n, amount1In: tokenFirst ? 0n : sold,
    amount0Out: tokenFirst ? 0n : helperEth, amount1Out: tokenFirst ? helperEth : 0n,
  }])

  const gasUsed = BigInt(receipt.gasUsed)
  assert(gasUsed > 21000n && gasUsed <= quote.gas)
  assert.equal(BigInt(receipt.effectiveGasPrice), gasPrice)
  const execution = gasUsed * gasPrice
  const extra = chain === 8453 ? await baseFees(rpc, receipt) : 0n
  assert.equal(await native(account), before + helperEth - execution - extra)
  assert.equal(await balance(account), 0n)
  assert.equal(await balance(treasury), paidOut)
  const final = await snapshot(0n, total)
  assert.equal(final.address, address)
  assert(final.blockNumber >= BigInt(receipt.blockNumber))
  await assert.rejects(quoteCompensation(request), { code: 'balance_changed' })
  assert.equal(BigInt(await rpc('eth_getTransactionCount', [account, 'latest'])), 1n)
  console.log(`${name}: sold ${formatUnits(sold, decimals)} ${asset}, treasury received ${formatUnits(paidOut, decimals)} ${asset}.`)
  console.log(`Target ${quote.gasAdvance} wei, helper received ${helperEth} wei, execution cost ${execution} wei (${gasUsed} gas).`)
}

await run()
console.log(`Passed on the local Anvil fork of ${name} at block ${block}. No new treasury logs.`)
