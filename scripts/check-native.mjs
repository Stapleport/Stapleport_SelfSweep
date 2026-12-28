const rpcUrl = 'https://rpc-test.stapleport.com'
const chainId = 78756
const usage = 'Usage: node scripts/check-native.mjs <recipient> <hash> [hash...]'
const address = value => typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value) && !/^0x0{40}$/i.test(value)
const hash32 = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value)
const lower = value => typeof value === 'string' ? value.toLowerCase() : null

function quantity(value) {
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/i.test(value)) {
    throw new Error('Invalid RPC quantity')
  }
  return BigInt(value)
}

function usdsp(wei) {
  const digits = wei.toString().padStart(19, '0')
  const fraction = digits.slice(-18).replace(/0+$/, '')
  return digits.slice(0, -18) + (fraction ? '.' + fraction : '')
}

async function rpc(method, params = []) {
  const response = await fetch(rpcUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(12000), redirect: 'error', credentials: 'omit',
  })
  if (!response.ok) throw new Error(method + ' HTTP ' + response.status)
  const body = await response.json()
  if (body?.jsonrpc !== '2.0' || body.id !== 1 || body.error || !Object.hasOwn(body, 'result')) {
    throw new Error(method + ' returned an invalid response or RPC error')
  }
  return body.result
}

async function readBlock(tag) {
  const block = await rpc('eth_getBlockByNumber', [tag, false])
  if (!hash32(block?.hash)) throw new Error('Block unavailable: ' + tag)
  return { number: quantity(block.number), hash: lower(block.hash), transactions: block.transactions }
}

async function verify(hash, recipient, head, blocks) {
  const pending = reason => ({ hash, status: 'pending', reason })
  const mismatch = reason => ({ hash, status: 'mismatch', reason })
  const tx = await rpc('eth_getTransactionByHash', [hash])
  if (tx === null) return pending('transaction-not-found')
  if (lower(tx.hash) !== hash) return mismatch('transaction-hash')
  if (tx.chainId == null || quantity(tx.chainId) !== BigInt(chainId)) return mismatch('transaction-chain')
  if (lower(tx.to) !== recipient) return mismatch('recipient')
  if (!address(tx.from) || lower(tx.from) === recipient) return mismatch('sender')
  const amount = quantity(tx.value)
  if (amount === 0n) return mismatch('zero-value')
  const receipt = await rpc('eth_getTransactionReceipt', [hash])
  if (receipt === null) return pending('receipt-not-found')
  if (lower(receipt.transactionHash) !== hash || lower(receipt.to) !== recipient ||
      lower(receipt.from) !== lower(tx.from)) return mismatch('receipt-identity')
  const height = quantity(receipt.blockNumber)
  const index = quantity(receipt.transactionIndex)
  if (!hash32(receipt.blockHash) || lower(receipt.blockHash) !== lower(tx.blockHash) ||
      quantity(tx.blockNumber) !== height || quantity(tx.transactionIndex) !== index) return mismatch('receipt-block')
  if (height > head.number) return pending('above-finalized')
  if (!blocks.has(height)) blocks.set(height, await readBlock(receipt.blockNumber))
  const block = blocks.get(height)
  if (block.number !== height || block.hash !== lower(receipt.blockHash) ||
      (height === head.number && block.hash !== head.hash)) return mismatch('canonical-block')
  if (!Array.isArray(block.transactions) || lower(block.transactions[index]) !== hash) return mismatch('block-transaction')
  const position = { blockNumber: String(height), blockHash: block.hash, transactionIndex: String(index) }
  if (receipt.status === '0x0') return { hash, status: 'failed', reason: 'reverted', ...position }
  if (receipt.status !== '0x1') return mismatch('receipt-status')
  return {
    hash, status: 'finalized', ...position, from: lower(tx.from), to: recipient,
    amountWei: String(amount), amountUSDSP: usdsp(amount), idempotencyKey: chainId + ':' + hash,
  }
}

export async function checkNative(recipient, hashes) {
  if (!address(recipient) || !Array.isArray(hashes) || !hashes.length || !hashes.every(hash32)) {
    throw new Error(usage)
  }
  recipient = lower(recipient)
  const unique = new Set(hashes.map(lower))
  if (quantity(await rpc('eth_chainId')) !== BigInt(chainId)) throw new Error('Expected testnet 78756')
  const head = await readBlock('finalized')
  const blocks = new Map()
  const results = []
  let total = 0n
  for (const hash of unique) {
    const row = await verify(hash, recipient, head, blocks)
    if (row.status === 'finalized') total += BigInt(row.amountWei)
    results.push(row)
  }
  return {
    chainId, recipient, finalizedBlock: { number: String(head.number), hash: head.hash },
    duplicatesSkipped: hashes.length - unique.size, finalizedTotalWei: String(total),
    finalizedTotalUSDSP: usdsp(total), results,
  }
}

if (import.meta.main) {
  try {
    const [recipient, ...hashes] = process.argv.slice(2)
    const report = await checkNative(recipient, hashes)
    console.log(JSON.stringify(report, null, 2))
    if (report.results.some(row => row.status !== 'finalized')) process.exitCode = 2
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
