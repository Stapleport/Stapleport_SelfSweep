import {
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  http,
  isAddress,
  toHex,
} from 'viem'
import registry from '../registry.json' with { type: 'json' }
import { testnet } from './networks.js'
import { fail, isHash, logAbi, quantity } from './chain-values.js'
import { fetchRead } from './read-fetch.js'
import { NATIVE, orderToPath } from '@stapleport/collect-kit'
import { readReceipts } from '../src/portable/collect-kit/receipts.js'

export const { chainId: CHAIN_ID, hub: HUB, rpc: RPC } = testnet
export const hubAbi = registry.contracts.Imputations.abi
export { fail, isHash, logAbi, protocolFee, quantity } from './chain-values.js'

const makeTransport = (url, viaWorker) => http(url, {
  fetchFn: viaWorker ? undefined : fetchRead,
  retryCount: 0,
  timeout: 12000,
  batch: { batchSize: 8 },
  fetchOptions: { redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer' },
})({})

export function addressOf(value, role) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!isAddress(text) || text === NATIVE) {
    fail('invalid-address', `Enter a valid, non-zero ${role} address.`)
  }
  return getAddress(text)
}

export function channelInput({ treasury, order }) {
  if (typeof order !== 'string' || !order.trim()) fail('invalid-order', 'Enter the complete channel name.')
  return { treasury: addressOf(treasury, 'treasury'), order, path: orderToPath(order) }
}

export function createReader(network = testnet, { viaWorker = false, origin = globalThis.location?.origin } = {}) {
  const { hub: HUB, chainId: CHAIN_ID, token: TOKEN } = network
  const url = viaWorker ? new URL(network.readRpc, origin).href : network.rpc
  const transport = makeTransport(url, viaWorker)
  async function rpc(method, params = []) {
    try {
      return await transport.request({ method, params })
    } catch (cause) {
      fail('rpc-failed', `RPC request ${method} failed. Retry the read.`, cause)
    }
  }

  async function signerBalance(value) {
    const account = addressOf(value, 'wallet')
    const [id, funds] = await Promise.all([rpc('eth_chainId'), rpc('eth_getBalance', [account, 'pending'])])
    if (quantity(id) !== BigInt(CHAIN_ID)) fail('chain-mismatch', 'The RPC is not on the selected network.')
    return quantity(funds)
  }

  async function blockAt(tag, full = false) {
    const [id, block] = await Promise.all([
      rpc('eth_chainId'),
      rpc('eth_getBlockByNumber', [typeof tag === 'bigint' ? toHex(tag) : tag, full]),
    ])
    if (quantity(id) !== BigInt(CHAIN_ID)) fail('chain-mismatch', 'The RPC is not on the selected network.')
    if (!isHash(block?.hash) || (typeof tag === 'bigint' && quantity(block.number) !== tag)) {
      fail('rpc-failed', 'The requested block is unavailable.')
    }
    return { blockNumber: quantity(block.number), timestamp: quantity(block.timestamp), blockHash: block.hash,
      ...(full && { transactions: block.transactions }) }
  }

  async function verifyBlock({ blockNumber, blockHash }) {
    const canonical = await blockAt(blockNumber)
    if (canonical.blockHash !== blockHash) fail('rpc-failed', 'The finalized block changed. Refresh this view.')
  }

  async function view(to, abi, functionName, args, blockNumber) {
    const data = encodeFunctionData({ abi, functionName, args })
    const result = await rpc('eth_call', [{ to, data }, toHex(blockNumber)])
    try {
      return decodeFunctionResult({ abi, functionName, data: result })
    } catch (cause) {
      fail('rpc-failed', `Could not decode the response for ${functionName}.`, cause)
    }
  }

  const hubView = (name, args, height) => view(HUB, hubAbi, name, args, height)

  async function channelAt({ treasury, path, address }, height) {
    const query = { token: TOKEN, paths: [path] }
    const result = await hubView('gettokensreceiveds', [treasury, [query]], height)
    const expected = address === undefined ? query : { ...query, accounts: [address] }
    try {
      const [{ rows: [row] }] = readReceipts([expected], result, { isAddress })
      return { address: getAddress(row.account), balance: row.balance, paid: row.paidTotal, received: row.received }
    } catch (cause) {
      fail('rpc-failed', 'The response does not match this asset channel.', cause)
    }
  }

  async function settingsAt(treasury, height) {
    const settings = await hubView('treasuryView', [treasury], height)
    return { eventSwitch: settings[3], collectAuth: settings[6], feeExempt: settings[7] }
  }

  async function logAddressAt(height) {
    return addressOf(await hubView('long_system_log', [], height), 'LongSystemLog')
  }

  function fingerprints({ amount }) {
    const packed = amount.toString(16).padStart(64, '0').match(/.{8}/g)
    while (packed.length > 1 && packed.at(-1) === '00000000') packed.pop()
    return packed
  }

  async function logsAt(logAddress, treasury, height, offset = 0n, limit = 50n) {
    const page = await view(logAddress, logAbi, 'getUserLogs', [HUB, treasury, offset, limit], height)
    const logs = []
    for (const { id, user, timestamp, kind, uints, addresses } of page.logs) {
      if (user !== treasury) fail('rpc-failed', 'Unexpected treasury in LongSystemLog.')
      const token = addresses.find(a => a.name === 'token')?.target
      const amount = uints.find(u => u.name === 'amount')?.amount
      if (token !== TOKEN || amount == null || amount === 0n) continue
      const paths = uints.filter(u => u.name === 'paths8').flatMap(fingerprints)
      if (kind === 'Collect_token') logs.push({ id, timestamp, kind, token, amount, paths })
    }
    return { logs, logTotal: page.totalCount, hasMore: page.hasMore }
  }

  async function readLogs(treasury, height, offset) {
    let logAddress = null
    try {
      logAddress = await logAddressAt(height)
      return { logAddress, ...await logsAt(logAddress, treasury, height, offset), logError: null }
    } catch (error) {
      return { logAddress, logs: [], logTotal: null, hasMore: false, logError: error.message }
    }
  }

  async function readTreasuryLogs(value, { offset = 0n } = {}) {
    const treasury = addressOf(value, 'treasury')
    if (typeof offset !== 'bigint' || offset < 0n) fail('invalid-offset', 'Use a non-negative log offset.')
    const block = await blockAt('finalized')
    const history = await readLogs(treasury, block.blockNumber, offset)
    await verifyBlock(block)
    return { treasury, ...block, ...history }
  }

  async function readSnapshot(input) {
    const { treasury, order, path } = channelInput(input)
    return { ...await readPath(treasury, path), order }
  }

  async function readPath(value, path) {
    if (!isHash(path)) fail('invalid-path', 'Expected a 32-byte channel path.')
    const target = { treasury: addressOf(value, 'treasury'), path: path.toLowerCase() }
    const block = await blockAt('finalized')
    const reads = await Promise.allSettled([
      channelAt(target, block.blockNumber),
      settingsAt(target.treasury, block.blockNumber),
      readLogs(target.treasury, block.blockNumber),
    ])
    for (const result of reads) if (result.status === 'rejected') throw result.reason
    const [channel, settings, history] = reads.map(result => result.value)
    await verifyBlock(block)
    return { ...target, ...block, ...channel, ...settings, ...history }
  }

  return Object.freeze({ network, url, signerBalance, blockAt, channelAt, hubView, logAddressAt, logsAt, rpc,
    settingsAt, verifyBlock, readPath, readSnapshot, readTreasuryLogs })
}

export const { blockAt, channelAt, hubView, logAddressAt, logsAt, rpc,
  settingsAt, verifyBlock, readPath, readSnapshot, readTreasuryLogs } = createReader()
