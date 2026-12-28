import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { decodeFunctionData, getAddress, parseEther, toHex, zeroAddress } from 'viem'
import registry from '../registry.json' with { type: 'json' }

const host = '127.0.0.1'
const chain = 78756
const upstream = 'https://rpc-test.stapleport.com'
const forkBlock = 2160
const forkHash = '0x93b34378ab127e30798ac2a38b87f900f116b8ff2aece17a749bf35696aaa98f'
const unit = parseEther('1')
const accountCount = 5
const reads = new Set([
  'eth_chainId', 'eth_getBlockByNumber', 'eth_getBalance', 'eth_call',
  'eth_getTransactionByHash', 'eth_getTransactionReceipt', 'eth_estimateGas', 'eth_gasPrice',
])

async function freePort() {
  const server = createServer()
  server.listen(0, host)
  await once(server, 'listening')
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}

async function run() {
  const port = await freePort()
  const initialFunds = randomInt(10000, 1_000_000_000)
  const child = spawn(process.env.ANVIL_BIN || 'anvil', [
    '--host', host, '--port', String(port), '--silent', '--no-cors',
    '--fork-url', upstream, '--fork-block-number', String(forkBlock),
    '--chain-id', String(chain), '--hardfork', 'prague', '--no-storage-caching',
    '--mnemonic-random', '--accounts', String(accountCount), '--balance', String(initialFunds),
  ], { stdio: 'ignore', cwd: tmpdir(), env: { PATH: process.env.PATH } })
  let launchError
  child.on('error', error => { launchError = error })
  const closed = new Promise(resolve => child.once('close', resolve))
  const stop = () => child.kill('SIGTERM')
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const originalFetch = globalThis.fetch

  function localPost(body, signal = AbortSignal.timeout(30000)) {
    if (launchError) throw launchError
    assert(child.pid && child.exitCode === null && !child.signalCode && !child.killed,
      'Anvil stopped. Check ANVIL_BIN and access to the testnet fork block.')
    return new Promise((resolve, reject) => {
      const req = request({
        host, port, method: 'POST', signal, agent: false, headers: { 'content-type': 'application/json' },
      }, response => {
        const chunks = []
        response.on('data', chunk => chunks.push(chunk))
        response.on('error', reject)
        response.on('end', () => resolve(new Response(Buffer.concat(chunks), {
          status: response.statusCode, headers: { 'content-type': 'application/json' },
        })))
      })
      req.on('error', reject)
      req.end(body)
    })
  }

  async function rpc(method, params = []) {
    const response = await localPost(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }))
    assert(response.ok, `${method} returned HTTP ${response.status}`)
    const data = await response.json()
    if (data.error) throw new Error(`${method}: ${data.error.message}`)
    return data.result
  }

  try {
    await once(child, 'spawn')
    globalThis.fetch = async (...args) => {
      const req = new Request(...args)
      assert.equal(req.url, new URL(upstream).href)
      assert.equal(req.method, 'POST')
      const body = await req.text()
      for (const call of [JSON.parse(body)].flat()) assert(reads.has(call.method), 'Unexpected page RPC method')
      return localPost(body, req.signal)
    }
    const deadline = Date.now() + 30000
    let metadata
    while (Date.now() < deadline) {
      try {
        metadata = await rpc('anvil_metadata')
        break
      } catch (error) {
        if (error.code !== 'ECONNREFUSED') throw error
        await delay(100)
      }
    }
    assert(metadata, 'Timed out waiting for the Anvil fork.')
    assert.match(metadata.clientVersion, /^anvil\//i)
    assert.match(metadata.instanceId, /^0x[0-9a-f]{64}$/i)
    assert.equal(metadata.chainId, chain)
    assert.equal(metadata.forkedNetwork.chainId, chain)
    assert.equal(metadata.forkedNetwork.forkBlockNumber, forkBlock)
    assert.equal(metadata.forkedNetwork.forkBlockHash, forkHash)
    const accounts = await rpc('eth_accounts')
    assert.equal(accounts.length, accountCount)
    assert.equal(new Set(accounts).size, accountCount)
    const balance = async address => BigInt(await rpc('eth_getBalance', [address, 'latest']))
    for (const address of accounts) assert.equal(await balance(address), BigInt(initialFunds) * unit)

    async function write(method, params) {
      assert.equal((await rpc('anvil_metadata')).instanceId, metadata.instanceId)
      return rpc(method, params)
    }
    const mine = count => write('anvil_mine', [toHex(count)])
    await mine(1)
    await mine(66)
    const submit = async tx => {
      const hash = await write('eth_sendTransaction', [tx])
      await mine(66)
      const receipt = await rpc('eth_getTransactionReceipt', [hash])
      assert.equal(receipt.status, '0x1')
      return receipt
    }
    await exercise({ accounts, balance, submit, rpc })
  } finally {
    globalThis.fetch = originalFetch
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    stop()
    const force = setTimeout(() => child.kill('SIGKILL'), 3000)
    await closed
    clearTimeout(force)
  }
}

async function exercise({ accounts, balance, submit, rpc }) {
  const { checkNative } = await import('./check-native.mjs')
  const { CHAIN_ID, HUB, RPC, readSnapshot, prepareSweep, sendSweep, checkSweep, readTreasuryLogs } =
    await import('../site/chain.js')
  assert.equal(CHAIN_ID, chain)
  assert.equal(RPC, upstream)
  assert.equal(HUB, getAddress(registry.chains[chain].Imputations))
  const [treasury, payer, account, withdrawalSender, withdrawalRecipient] = accounts.map(value => getAddress(value))
  let walletSubmissions = 0
  const provider = {
    async request({ method, params }) {
      if (method === 'eth_accounts') return [account]
      if (method === 'eth_chainId') return rpc(method)
      assert.equal(method, 'eth_sendTransaction')
      const [tx] = params
      assert.equal(tx.from, account)
      assert.equal(tx.to, HUB)
      assert.equal(tx.chainId, toHex(chain))
      assert.equal(tx.value, '0x0')
      walletSubmissions++
      return (await submit(tx)).transactionHash
    },
  }
  const channel = mode => ({ treasury, order: `selfsweep-fork-${mode}`, mode, account, provider })
  const normal = channel('normal')
  const lean = channel('lean')
  const deposit = (to, amount) => submit({ from: payer, to, value: toHex(amount * unit) })
  const code = address => rpc('eth_getCode', [address, 'latest'])
  async function snapshot(input, expectedBalance, expectedPaid, expectedLogs) {
    const row = await readSnapshot(input)
    assert.equal(row.logError, null)
    assert.equal(row.balance, expectedBalance * unit)
    assert.equal(row.paid, expectedPaid * unit)
    assert.equal(row.received, (expectedBalance + expectedPaid) * unit)
    assert.equal(row.logTotal, BigInt(expectedLogs))
    assert.equal(row.logs.length, expectedLogs)
    assert.equal(await balance(row.address), row.balance)
    return row
  }
  async function sweep(input, funded) {
    const plan = await prepareSweep(input)
    assert.equal(plan.address, funded.address)
    assert.equal(plan.balance, funded.balance)
    assert.equal(plan.fee, 0n)
    assert.equal(plan.net, funded.balance)
    const decoded = decodeFunctionData({ abi: registry.contracts.Imputations.abi, data: plan.data })
    if (input.mode === 'lean') {
      assert.equal(decoded.functionName, 'collectLean')
      assert.deepEqual(decoded.args, [treasury, zeroAddress, [funded.path], 0n, 0n, 0n])
    } else {
      assert.equal(decoded.functionName, 'imputationall')
      assert.deepEqual(decoded.args, [{ treasury, tokentasks: [{ token: zeroAddress, paths: [funded.path] }] }])
    }
    const before = await balance(treasury)
    const executorBefore = await balance(account)
    const hashes = []
    const result = await sendSweep(plan, { provider, onHash: hash => hashes.push(hash) })
    assert.deepEqual(hashes, [result.hash])
    assert.equal(result.finalized, true)
    assert.equal(result.review, false)
    assert.equal(result.empty, false)
    assert.equal(result.swept, funded.balance)
    assert.equal(result.paidOut, plan.net)
    assert.equal(await balance(treasury) - before, plan.net)
    assert(result.gasCost > 0n && result.gasCost <= plan.gasCost)
    assert.equal(executorBefore - await balance(account), result.gasCost)
    assert.deepEqual(await checkSweep(plan), result)
    await assert.rejects(sendSweep(plan, { provider }), { code: 'stale-plan' })
    await assert.rejects(prepareSweep(input), { code: 'empty-balance' })
    const receipt = await rpc('eth_getTransactionReceipt', [result.hash])
    assert.equal(result.blockHash, receipt.blockHash)
    assert.equal(result.blockNumber, BigInt(receipt.blockNumber))
    console.log(`${input.mode}: ${result.swept / unit} USDSP to treasury, ${BigInt(receipt.gasUsed)} gas`)
    return result
  }

  const first = await snapshot(normal, 0n, 0n, 0)
  assert.equal(await code(first.address), '0x')
  const depositTwo = await deposit(first.address, 2n)
  assert.equal((await snapshot(normal, 2n, 0n, 0)).address, first.address)
  const stale = await prepareSweep(normal)
  const depositThree = await deposit(first.address, 3n)
  const funded = await snapshot(normal, 5n, 0n, 0)
  assert.equal(funded.address, first.address)
  assert.equal(await code(first.address), '0x')
  const receipts = [depositTwo, depositThree]
  const hashes = receipts.map(receipt => receipt.transactionHash)
  const batch = [...hashes, hashes[0]]
  const deposits = await checkNative(first.address, batch)
  assert.equal(deposits.duplicatesSkipped, 1)
  assert.equal(deposits.results.length, 2)
  assert.equal(BigInt(deposits.finalizedTotalWei), funded.received)
  assert.equal(new Set(deposits.results.map(row => row.idempotencyKey)).size, 2)
  for (const [index, row] of deposits.results.entries()) {
    assert.equal(row.status, 'finalized')
    assert.equal(row.hash, hashes[index])
    assert.equal(row.idempotencyKey, chain + ':' + hashes[index])
    assert.equal(row.blockHash, receipts[index].blockHash)
    assert.equal(row.from, payer.toLowerCase())
    assert.equal(row.to, first.address.toLowerCase())
    assert.equal(BigInt(row.amountWei), [2n, 3n][index] * unit)
  }
  const wrongAddress = await checkNative(treasury, hashes)
  assert.deepEqual(wrongAddress.results.map(row => row.status), ['mismatch', 'mismatch'])
  assert(wrongAddress.results.every(row => row.reason === 'recipient' && !row.idempotencyKey))
  assert.equal(wrongAddress.finalizedTotalWei, '0')
  await assert.rejects(sendSweep(stale, { provider }), { code: 'stale-plan' })
  assert.equal(walletSubmissions, 0)
  const result = await sweep(normal, funded)
  assert.equal(walletSubmissions, 1)
  const swept = await snapshot(normal, 0n, 5n, 1)
  assert.notEqual(await code(first.address), '0x')
  const [entry] = swept.logs
  assert.equal(entry.kind, 'Collect_token')
  assert.equal(entry.id, result.logId)
  assert.equal(entry.amount, 5n * unit)
  assert.equal(entry.amount, BigInt(deposits.finalizedTotalWei))
  const replay = await checkNative(first.address, batch)
  assert.deepEqual(replay.results, deposits.results)
  assert.equal(replay.duplicatesSkipped, 1)
  assert.equal(replay.finalizedTotalWei, deposits.finalizedTotalWei)
  assert.deepEqual(entry.paths, [first.path.slice(-8)])
  assert.deepEqual((await readTreasuryLogs(treasury)).logs, swept.logs)
  assert.deepEqual(await readSnapshot(normal), swept)
  console.log('Two finalized deposits of 2 and 3 USDSP produced one storage entry. Duplicate and replay checks passed.')

  const second = await snapshot(lean, 0n, 0n, 1)
  assert.notEqual(second.address, first.address)
  await deposit(second.address, 4n)
  await sweep(lean, await snapshot(lean, 4n, 0n, 1))
  assert.equal(walletSubmissions, 2)
  assert.deepEqual((await snapshot(lean, 0n, 4n, 1)).logs, swept.logs)
  const before = await balance(treasury)
  await deposit(first.address, 1n)
  assert.equal(await balance(treasury) - before, unit)
  assert.deepEqual((await snapshot(normal, 0n, 6n, 1)).logs, swept.logs)
  assert.equal(BigInt(await rpc('eth_getTransactionCount', [account, 'latest'])), 2n)
  console.log('Activated channel forwarded 1 USDSP immediately. Storage entry count stayed at one.')

  assert.equal(await code(withdrawalSender), '0x')
  assert.equal(await code(withdrawalRecipient), '0x')
  const senderBefore = await balance(withdrawalSender)
  const recipientBefore = await balance(withdrawalRecipient)
  const amount = parseEther('0.25')
  const withdrawal = await submit({ from: withdrawalSender, to: withdrawalRecipient, value: toHex(amount) })
  const gasCost = BigInt(withdrawal.gasUsed) * BigInt(withdrawal.effectiveGasPrice)
  assert(gasCost > 0n)
  assert.equal(senderBefore - await balance(withdrawalSender), amount + gasCost)
  assert.equal(await balance(withdrawalRecipient) - recipientBefore, amount)
  const outgoing = await checkNative(withdrawalRecipient, [withdrawal.transactionHash])
  assert.equal(outgoing.results.length, 1)
  const [transfer] = outgoing.results
  assert.equal(transfer.status, 'finalized')
  assert.equal(transfer.hash, withdrawal.transactionHash)
  assert.equal(transfer.blockHash, withdrawal.blockHash)
  assert.equal(transfer.from, withdrawalSender.toLowerCase())
  assert.equal(transfer.to, withdrawalRecipient.toLowerCase())
  assert.equal(BigInt(transfer.amountWei), amount)
  assert.deepEqual(await checkNative(withdrawalRecipient, [withdrawal.transactionHash]), outgoing)
  console.log('Local wallet transfer of 0.25 USDSP finalized. Both balances, gas cost and replay matched.')
}

await run()
console.log(`Passed on the local Anvil fork of chain ${chain} at block ${forkBlock}.`)
