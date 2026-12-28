import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes, randomInt } from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { encodeFunctionData, formatEther, getAddress, keccak256, parseEther, toHex, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import registry from '../registry.json' with { type: 'json' }
import { createReader } from '../site/chain-read.js'
import { testnet } from '../site/networks.js'
import { leanCollectEvents } from '../src/lib/tx.js'
import { createMerchantDispatch } from '../src/portable/worker-kit/merchant-dispatch.js'

const host = '127.0.0.1'
const chainId = 78756
const upstream = 'https://rpc-test.stapleport.com'
const forkBlock = 2160
const forkHash = '0x93b34378ab127e30798ac2a38b87f900f116b8ff2aece17a749bf35696aaa98f'
const deposit = parseEther('2')
const makeToken = () => 'ssx_' + randomBytes(32).toString('base64url')
const modes = [['manual', 'lean'], ['manual', 'normal'], ['auto', 'lean']]
const reads = new Set([
  'eth_chainId', 'eth_getBlockByNumber', 'eth_getBalance', 'eth_call', 'eth_getCode',
  'eth_getTransactionByHash', 'eth_getTransactionReceipt', 'eth_getTransactionCount',
  'eth_estimateGas', 'eth_gasPrice', 'eth_blockNumber',
])

function memoryStorage() {
  let entries = new Map()
  let queue = Promise.resolve()
  return {
    async get(key) {
      await queue
      return structuredClone(entries.get(key))
    },
    async list({ prefix = '' } = {}) {
      await queue
      return structuredClone(new Map([...entries].filter(([key]) => key.startsWith(prefix))))
    },
    transaction(run) {
      const result = queue.then(async () => {
        const next = structuredClone(entries)
        const value = await run({
          async get(key) { return structuredClone(next.get(key)) },
          async put(key, row) { next.set(key, structuredClone(row)) },
          async delete(key) { return next.delete(key) },
        })
        entries = next
        return value
      })
      queue = result.then(() => {}, () => {})
      return result
    },
    sync: () => queue,
  }
}

async function freePort() {
  const server = createServer()
  server.listen(0, host)
  await once(server, 'listening')
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}

async function run() {
  assert.equal(testnet.chainId, chainId)
  assert.equal(testnet.rpc, upstream)
  assert.equal(testnet.token, zeroAddress)
  const port = await freePort()
  const url = `http://${host}:${port}/`
  const initialFunds = randomInt(10000, 1_000_000_000)
  const child = spawn(process.env.ANVIL_BIN || 'anvil', [
    '--host', host, '--port', String(port), '--silent', '--no-cors',
    '--fork-url', upstream, '--fork-block-number', String(forkBlock),
    '--chain-id', String(chainId), '--hardfork', 'prague', '--no-storage-caching',
    '--mnemonic-random', '--accounts', '2', '--balance', String(initialFunds),
  ], { stdio: 'ignore', cwd: tmpdir(), env: { PATH: process.env.PATH } })
  const closed = new Promise(resolve => child.once('close', resolve))
  const stop = () => child.kill('SIGTERM')
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const originalFetch = globalThis.fetch

  function localPost(body, signal = AbortSignal.timeout(30000)) {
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
    const expires = Date.now() + 30000
    let metadata
    while (Date.now() < expires) {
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
    assert.equal(metadata.chainId, chainId)
    assert.equal(metadata.forkedNetwork.chainId, chainId)
    assert.equal(metadata.forkedNetwork.forkBlockNumber, forkBlock)
    assert.equal(metadata.forkedNetwork.forkBlockHash, forkHash)
    const accounts = (await rpc('eth_accounts')).map(address => getAddress(address))
    assert.equal(accounts.length, 2)
    assert.notEqual(accounts[0], accounts[1])
    const balance = async address => BigInt(await rpc('eth_getBalance', [address, 'latest']))
    for (const address of accounts) assert.equal(await balance(address), parseEther(String(initialFunds)))
    const [treasury, payer] = accounts
    async function verifyFork() {
      assert.equal((await rpc('anvil_metadata')).instanceId, metadata.instanceId)
    }
    async function mine(count = 66) {
      await verifyFork()
      await rpc('anvil_mine', [toHex(count)])
    }
    async function fund(to, value) {
      await verifyFork()
      const hash = await rpc('eth_sendTransaction', [{ from: payer, to, value: toHex(value) }])
      await mine()
      assert.equal((await rpc('eth_getTransactionReceipt', [hash]))?.status, '0x1')
    }
    let broadcasts = 0
    let signAttempts = 0
    const storage = memoryStorage()
    const dispatch = createMerchantDispatch({ storage })
    const submit = dispatch.submit
    dispatch.submit = ({ sign, ...input }) => submit({ ...input, sign() {
      signAttempts++
      return sign()
    } })
    function count() {
      assert.equal(signAttempts, broadcasts, 'Signing and broadcast counts differ.')
      return broadcasts
    }
    globalThis.fetch = async (...args) => {
      const req = new Request(...args)
      assert(req.url === url && req.method === 'POST', 'Expected local Anvil RPC only.')
      const body = await req.text()
      for (const call of [JSON.parse(body)].flat()) {
        if (call.method === 'eth_sendRawTransaction') {
          broadcasts++
          await verifyFork()
          const pending = await dispatch.pending(chainId)
          assert.equal(pending?.status, 'registered')
          assert.equal(pending.tx, keccak256(call.params[0]))
        } else assert(reads.has(call.method), 'Unexpected RPC method')
      }
      return localPost(body, req.signal)
    }
    await mine(1)
    await mine()
    const key = generatePrivateKey()
    const account = privateKeyToAccount(key).address
    assert(!accounts.includes(account))
    await fund(account, parseEther('1'))
    const { default: worker } = await import('../src/worker.js')
    const { readSnapshot } = createReader({ ...testnet, rpc: url })
    for (const [gasMode, mode] of modes) {
      const order = `selfsweep-executor-${gasMode}-${mode}`
      const env = {
        dispatch, CHAIN_IDS: String(chainId), RPC_URL_78756: url, TREASURY: treasury,
        EXECUTOR_ADDRESS: account, EXECUTOR_TOKEN: makeToken(), CHANNEL_ORDERS: order,
        MIN_SWEEP: '{"native":"0.01"}', GAS_MODE: gasMode, SWEEP_MODE: mode,
        MAX_ADVANCE_BPS: '150', MAX_GAS_ADVANCE_WEI: '20000000000000000',
        MAX_FEE_WEI: '10000000000000000', MIN_INTERVAL_MINUTES: '0', DRY_RUN: 'true',
      }
      await exercise({ worker, env, key, payer, rpc, fund, mine, balance, readSnapshot, count })
    }
    assert.equal(count(), modes.length)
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

async function exercise({ worker, env, key, payer, rpc, fund, mine, balance, readSnapshot, count }) {
  const { TREASURY: treasury, EXECUTOR_ADDRESS: account, CHANNEL_ORDERS: order, GAS_MODE: gasMode, SWEEP_MODE: mode } = env
  const { hub, token } = testnet
  const snapshot = () => readSnapshot({ treasury, order })
  const nonce = async () => BigInt(await rpc('eth_getTransactionCount', [account, 'pending']))
  const before = await snapshot()
  assert.equal(before.logError, null)
  assert.equal(before.received, 0n)
  assert.equal(await rpc('eth_getCode', [before.address, 'latest']), '0x')
  await fund(before.address, deposit)
  const funded = await snapshot()
  assert.equal(funded.balance, deposit)
  assert.equal(funded.paid, 0n)
  assert.equal(await balance(funded.address), deposit)
  const { path } = funded
  const input = { chainId, hub, token, treasury, path, gasMode, mode }
  const walletBefore = await balance(account)
  const treasuryBefore = await balance(treasury)
  const initialNonce = await nonce()
  const sent = count()

  async function post(action, config, body, error, bearer = config.EXECUTOR_TOKEN) {
    const request = new Request('https://selfsweep.internal/internal/executor/' + action, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + bearer },
    })
    const jobs = []
    const previous = count()
    const response = await worker.fetch(request, config, { waitUntil: task => jobs.push(task) })
    await Promise.all(jobs)
    const text = await response.text()
    assert(!text.includes(key) && !text.includes(env.EXECUTOR_TOKEN), 'Secret in executor response')
    assert.match(response.headers.get('content-type'), /^application\/json/)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const result = JSON.parse(text)
    const label = `${gasMode}/${mode} ${action}: ${result.error || response.status}`
    assert.equal(count() - previous, action === 'submit' && !error ? 1 : 0, label)
    if (error) {
      assert(!response.ok && result.ok === false && !result.hash, label)
      assert.match(result.error, error, label)
    } else assert(response.ok && result.ok === true, label)
    return result
  }

  async function preview(config) {
    const status = await post('status', config, input)
    const plan = await post('preview', config, input)
    for (const result of [status, plan]) {
      for (const [field, value] of Object.entries(input)) assert.equal(result[field], value, field)
      assert.equal(result.account, account)
      assert.equal(result.dryRun, config.DRY_RUN === 'true')
      assert.equal(result.registered, true)
      assert.equal(result.authorized, true)
      assert.equal(BigInt(result.gasBalance), walletBefore)
    }
    assert.equal(plan.address, funded.address)
    assert.equal(BigInt(plan.nonce), initialNonce)
    assert.equal(BigInt(plan.balance), deposit)
    assert(BigInt(plan.gas) > 21000n && BigInt(plan.gasPrice) > 0n)
    assert.equal(BigInt(plan.extraWei), 0n)
    assert(BigInt(plan.gas) * BigInt(plan.gasPrice) + BigInt(plan.extraWei) <= BigInt(config.MAX_FEE_WEI))
    const advance = BigInt(plan.gasAdvance)
    if (gasMode === 'auto') {
      assert(advance > 0n && advance < deposit)
      assert(advance <= BigInt(env.MAX_GAS_ADVANCE_WEI))
      assert(advance * 10000n <= deposit * BigInt(env.MAX_ADVANCE_BPS))
    } else assert.equal(advance, 0n)
    assert.equal(BigInt(plan.fee), advance)
    assert.equal(BigInt(plan.maxTokenIn), advance)
    assert.equal(BigInt(plan.net), deposit - advance)
    assert.equal(BigInt(plan.minPayout), deposit - advance)
    assert.equal(BigInt(plan.minOut), 0n)
    assert.match(plan.planId, /^0x[0-9a-f]{64}$/i)
    assert(Number.isSafeInteger(plan.validUntil) && plan.validUntil > Date.now() / 1000)
    assert.equal(plan.deadline, '0')
    return plan
  }

  const submission = ({ planId, validUntil, deadline }) => ({ ...input, planId, validUntil, deadline })
  const rehearsal = await preview(env)
  await post('submit', env, submission(rehearsal), /^dry_run$/)
  const live = { ...env, DRY_RUN: 'false', SWEEP_PRIVATE_KEY: key }
  const plan = await preview(live)
  assert.notEqual(plan.planId, rehearsal.planId)
  const advance = BigInt(plan.gasAdvance)
  const gasPrice = BigInt(plan.gasPrice)
  const data = encodeFunctionData({
    abi: registry.contracts.Imputations.abi,
    ...(mode === 'lean'
      ? { functionName: 'collectLean', args: [treasury, token, [path], advance, 0n, 0n] }
      : { functionName: 'imputationall', args: [{ treasury, tokentasks: [{ token, paths: [path] }] }] }),
  })
  const latest = await rpc('eth_getBlockByNumber', ['latest', false])
  const estimate = BigInt(await rpc('eth_estimateGas', [{
    from: account, to: hub, value: '0x0', data, gasPrice: toHex(gasPrice),
  }, latest.number]))
  assert.equal(BigInt(plan.gas), (estimate * 12n + 9n) / 10n)
  assert.equal(advance, gasMode === 'auto' ? estimate * gasPrice : 0n)
  const body = submission(plan)
  await post('submit', live, body, /^unauthorized$/, makeToken())
  await post('submit', { ...live, MAX_FEE_WEI: '1' }, body, /^fee_cap$/)
  await post('submit', live, { ...body, validUntil: 0 }, /^preview_expired$/)
  await post('submit', live, { ...body, treasury: payer }, /^treasury_mismatch$/)
  await post('submit', live, { ...body, chainId: chainId + 1 }, /^chain_mismatch$/)
  await post('submit', live, { ...body, hub: payer }, /^hub_mismatch$/)
  const unlisted = { ...live, CHANNEL_ORDERS: order + '-other' }
  assert.equal((await post('status', unlisted, input)).registered, false)
  await post('preview', unlisted, input, /^channel_unlisted$/)
  await post('submit', unlisted, body, /^channel_unlisted$/)
  await post('submit', live, { ...body, token: registry.chains[chainId].Test_usdt }, /^asset_mismatch$/)
  await post('submit', live, { ...body, mode: mode === 'lean' ? 'normal' : 'lean' }, /^policy_mismatch$/)
  await post('submit', live, { ...body, gasMode: gasMode === 'manual' ? 'auto' : 'manual' }, /^policy_mismatch$/)
  if (gasMode === 'auto') {
    await post('submit', { ...live, SWEEP_MODE: 'normal' }, { ...body, mode: 'normal' }, /^policy_invalid$/)
  }
  await post('submit', live, submission(rehearsal), /^stale_plan$/)
  assert.equal(count(), sent)
  assert.deepEqual(await env.dispatch.list(), [])
  assert.equal(await nonce(), initialNonce)
  assert.equal(await balance(funded.address), deposit)
  const { hash } = await post('submit', live, body)
  assert.match(hash, /^0x[0-9a-f]{64}$/i)
  const pending = await env.dispatch.pending(chainId)
  assert.equal(pending.status, 'submitted')
  assert.equal(pending.tx, hash)
  assert.equal(pending.data, data)
  assert.equal(pending.mode, mode)
  assert.equal(pending.gasMode, gasMode)
  assert.equal(BigInt(pending.gasAdvance), advance)
  assert.equal(BigInt(pending.gasCostNative), BigInt(plan.gas) * gasPrice)
  const inFlight = await post('status', live, input)
  assert.equal(inFlight.pendingTx, hash)
  assert.equal(inFlight.pendingStatus, 'submitted')
  await post('submit', live, body, /^pending_tx$/)
  await mine()
  const finalized = await post('status', live, input)
  assert.equal(finalized.pendingTx, undefined)
  assert.equal(finalized.pendingStatus, undefined)
  await post('submit', live, body, /^below_threshold$/)
  assert.deepEqual(await env.dispatch.list(), [])
  assert.equal(count(), sent + 1)
  assert.equal(await nonce(), initialNonce + 1n)
  const receipt = await rpc('eth_getTransactionReceipt', [hash])
  const tx = await rpc('eth_getTransactionByHash', [hash])
  assert.equal(receipt.status, '0x1')
  assert.equal(receipt.transactionHash, hash)
  assert.equal(receipt.blockHash, tx.blockHash)
  assert.equal(getAddress(tx.from), account)
  assert.equal(getAddress(tx.to), hub)
  assert.equal(tx.input, data)
  assert.equal(Number(tx.chainId), chainId)
  assert.equal(BigInt(tx.nonce), initialNonce)
  assert.equal(BigInt(tx.value), 0n)
  assert.equal(BigInt(tx.gas), BigInt(plan.gas))
  assert.equal(BigInt(tx.gasPrice), gasPrice)
  assert.equal(BigInt(receipt.effectiveGasPrice), gasPrice)
  const gasUsed = BigInt(receipt.gasUsed)
  const gasCost = gasUsed * BigInt(receipt.effectiveGasPrice)
  const net = BigInt(plan.net)
  assert(gasUsed > 0n && gasUsed <= BigInt(tx.gas))
  assert.equal(await balance(account) - walletBefore, advance - gasCost)
  assert.equal(await balance(treasury) - treasuryBefore, net)
  assert.equal(await balance(funded.address), 0n)
  const after = await snapshot()
  assert(after.blockNumber >= BigInt(receipt.blockNumber))
  assert.equal(after.logError, null)
  assert.equal(after.balance, 0n)
  assert.equal(after.paid, deposit)
  assert.equal(after.received, deposit)
  const events = leanCollectEvents(receipt, { hub })
  if (mode === 'lean') {
    assert.deepEqual(events, [{
      treasury: treasury.toLowerCase(), token, swept: deposit, paidOut: net, helperEth: advance, paths: [path],
    }])
    assert.equal(after.logTotal, before.logTotal)
    assert.deepEqual(after.logs, before.logs)
  } else {
    assert.deepEqual(events, [])
    assert.equal(after.logTotal, before.logTotal + 1n)
    assert.equal(after.logs[0].kind, 'Collect_token')
    assert.equal(after.logs[0].amount, deposit)
    assert.deepEqual(after.logs[0].paths, [path.slice(-8)])
    assert.deepEqual(after.logs.slice(1), before.logs)
  }
  console.log(`${gasMode}/${mode}: ${formatEther(net)} USDSP to treasury, ${gasUsed} gas, ` +
    `${formatEther(gasCost)} USDSP gas cost, ${formatEther(advance)} USDSP reimbursed`)
}

await run()
console.log(`Executor checks passed on the local Anvil fork of chain ${chainId} at block ${forkBlock}.`)
