import {
  decodeEventLog, encodeFunctionData, erc20Abi, isAddressEqual, maxUint256,
  toEventSelector, toHex, zeroAddress, zeroHash,
} from 'viem'
import { wallet } from './chain.js'
import { addressOf, channelInput, fail, isHash, quantity } from './chain-read.js'
import { units, updateInvoice } from './invoice.js'
import { availableAssets } from './networks.js'

const sending = new Set()
const pending = new Map()
const transferTopic = toEventSelector('Transfer(address,address,uint256)')
const validAmount = value => typeof value === 'bigint' && value > 0n && value <= maxUint256
const paymentKey = (network, target) => [network.chainId, network.token, target].join(':')

function normalizedHash(value) {
  if (!isHash(value)) return null
  const hash = value.toLowerCase()
  return hash === zeroHash ? null : hash
}

export function releasePayment(network, { target, account, amount, hash }) {
  const key = paymentKey(network, target)
  const current = pending.get(key)
  if (current && current.hash === normalizedHash(hash) && current.amount === amount &&
      isAddressEqual(current.account, account)) pending.delete(key)
}

export function parsePayment(text, network) {
  const decimals = network?.decimals
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) fail('invalid-amount', 'Invalid asset precision.')
  return units(text, decimals)
}

function channelFor(network, snapshot) {
  const market = availableAssets.find(asset => asset.chainId === network?.chainId && asset.token === network.token)
  if (!market || ['hub', 'asset', 'decimals', 'testnet'].some(key => market[key] !== network[key])) {
    fail('chain-mismatch', 'Check the selected network and asset.')
  }
  const channel = channelInput(snapshot ?? {})
  const target = addressOf(snapshot.address, 'channel')
  if (['chainId', 'hub', 'token', 'asset', 'decimals'].some(key => snapshot[key] !== undefined && snapshot[key] !== market[key])) {
    fail('invoice-mismatch', 'Read the channel again on the selected network and asset.')
  }
  if (channel.treasury === '0x1111111111111111111111111111111111111111' ||
      channel.path !== snapshot.path || target === channel.treasury || target === market.hub || target === market.token ||
      typeof snapshot.blockNumber !== 'bigint' || snapshot.blockNumber < 0n || !normalizedHash(snapshot.blockHash) ||
      ['balance', 'paid', 'received'].some(key => snapshot[key] !== 0n && !validAmount(snapshot[key])) ||
      snapshot.balance + snapshot.paid !== snapshot.received) {
    fail('invalid-snapshot', 'Read the current channel for your own treasury before paying.')
  }
  return { ...channel, target }
}

function paymentTx(network, { account, target, amount }) {
  if (network.token === zeroAddress) return { from: account, to: target, value: toHex(amount) }
  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [target, amount] })
  return { from: account, to: network.token, value: '0x0', data }
}

function checkDue(invoice, received, amount) {
  if (invoice && amount > invoice.expected - received) {
    fail('payment-exceeds-due', 'Refresh the order and check the remaining amount due.')
  }
}

async function checkChannel(session, channel, snapshot, invoice, amount) {
  const block = await session.blockAt('latest')
  const fresh = await session.channelAt(channel, block.blockNumber)
  if (fresh.address !== channel.target || block.blockNumber < snapshot.blockNumber ||
      fresh.received < snapshot.received || fresh.paid < snapshot.paid ||
      (block.blockNumber === snapshot.blockNumber && (block.blockHash !== snapshot.blockHash ||
        fresh.received !== snapshot.received || fresh.paid !== snapshot.paid))) {
    fail('stale-snapshot', 'The channel changed. Refresh before paying.')
  }
  checkDue(invoice, fresh.received, amount)
  if (fresh.received !== snapshot.received) fail('stale-snapshot', 'Another payment arrived. Refresh before paying.')
}

function insufficient(cause) {
  fail('payment-insufficient', 'Check your payment asset and native balance for gas.', cause)
}

async function preflight(session, provider, tx, amount) {
  const funds = await session.signerBalance(tx.from)
  if (funds <= quantity(tx.value)) insufficient()
  if (!tx.data) return
  try {
    const data = encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [tx.from] })
    const balance = await wallet(provider, 'eth_call', [{ to: tx.to, data }, 'latest'])
    if (!isHash(balance)) fail('simulation-failed', 'Could not read the payment token balance.')
    if (quantity(balance) < amount) insufficient()
    const result = await wallet(provider, 'eth_call', [tx, 'latest'])
    if (result !== '0x' && (!isHash(result) || quantity(result) !== 1n)) {
      fail('simulation-failed', 'The token did not accept the transfer.')
    }
  } catch (cause) {
    if (cause.code === 'insufficient-funds') insufficient(cause)
    if (cause.code === 'wallet-failed') fail('simulation-failed', 'Could not simulate the token transfer.', cause)
    throw cause
  }
}

async function submit(provider, tx, chainId) {
  try {
    const hash = normalizedHash(await wallet(provider, 'eth_sendTransaction', [{ ...tx, chainId: toHex(chainId) }]))
    if (hash) return hash
  } catch (error) {
    const cause = error.cause
    const hash = [cause?.transactionHash, cause?.hash, cause?.data?.transactionHash, cause?.receipt?.transactionHash]
      .map(normalizedHash).find(Boolean)
    if (hash) return hash
    if (error.code === 'insufficient-funds') insufficient(error)
    if (error.code !== 'wallet-failed') throw error
    fail('payment-unknown', 'Check wallet activity before making another payment.', error)
  }
  fail('payment-unknown', 'No valid transaction hash was returned. Check wallet activity.')
}

export async function sendPayment({ session, snapshot, account, amount, provider = globalThis.ethereum, invoice = null }) {
  if (!validAmount(amount)) fail('invalid-amount', 'Enter a positive payment amount.')
  if (!account) fail('no-account', 'Connect the paying wallet.')
  const { network } = session
  const channel = channelFor(network, snapshot)
  const { target } = channel
  const key = paymentKey(network, target)
  const previous = pending.get(key)
  if (previous) {
    throw Object.assign(new Error('Check the submitted payment before paying again.'), {
      code: 'receipt-pending', hash: previous.hash, payment: previous,
    })
  }
  if (sending.has(key)) fail('busy', 'A payment for this channel is already in progress.')
  const from = addressOf(account, 'wallet')
  if (from === target) fail('invalid-address', 'Choose a different paying account.')
  const order = invoice === null ? null : updateInvoice(invoice, snapshot, network)
  checkDue(order, snapshot.received, amount)
  const tx = paymentTx(network, { account: from, target, amount })
  sending.add(key)
  try {
    await session.checkWallet(provider, from)
    await Promise.all([session.verifyBlock(snapshot), preflight(session, provider, tx, amount)])
    await checkChannel(session, channel, snapshot, order, amount)
    await session.checkWallet(provider, from)
    const hash = await submit(provider, tx, network.chainId)
    const payment = Object.freeze({ hash, target, account: from, amount })
    pending.set(key, payment)
    return payment
  } finally {
    sending.delete(key)
  }
}

function tokenReceived(receipt, token, { hash, account, target, amount }) {
  let net = 0n
  let matched = false
  for (const log of receipt.logs) {
    if (!isAddressEqual(log.address, token) || log.topics[0] !== transferTopic) continue
    if (log.removed || normalizedHash(log.transactionHash) !== hash ||
        normalizedHash(log.blockHash) !== normalizedHash(receipt.blockHash)) return false
    const { args } = decodeEventLog({ abi: erc20Abi, topics: log.topics, data: log.data, strict: true })
    if (isAddressEqual(args.to, target)) {
      net += args.value
      if (isAddressEqual(args.from, account) && args.value === amount) matched = true
    }
    if (isAddressEqual(args.from, target)) net -= args.value
  }
  return matched && net === amount
}

export async function checkPayment(session, snapshot, payment) {
  try {
    const { network } = session
    const { target } = channelFor(network, snapshot)
    const hash = normalizedHash(payment.hash)
    const { amount } = payment
    const account = addressOf(payment.account, 'wallet')
    if (!hash || !validAmount(amount) || target !== payment.target || account === target) return 'unknown'
    const receipt = await session.rpc('eth_getTransactionReceipt', [hash])
    if (receipt === null) return 'pending'
    const height = quantity(receipt.blockNumber)
    if (height > snapshot.blockNumber) return 'pending'
    const blockHash = normalizedHash(receipt.blockHash)
    if (normalizedHash(receipt.transactionHash) !== hash || !blockHash ||
        (height === snapshot.blockNumber && blockHash !== normalizedHash(snapshot.blockHash))) return 'unknown'
    const block = await session.blockAt(height, true)
    const tx = block.transactions?.[quantity(receipt.transactionIndex)]
    const expected = paymentTx(network, payment)
    if (normalizedHash(block.blockHash) !== blockHash || normalizedHash(tx?.hash) !== hash ||
        normalizedHash(tx.blockHash) !== blockHash ||
        quantity(tx.chainId) !== BigInt(network.chainId) || quantity(tx.value) !== quantity(expected.value) ||
        !isAddressEqual(tx.from, account) || !isAddressEqual(receipt.from, account) ||
        !isAddressEqual(tx.to, expected.to) || !isAddressEqual(receipt.to, expected.to) ||
        tx.input !== (expected.data ?? '0x')) return 'unknown'
    if (receipt.status !== '0x0' && receipt.status !== '0x1') return 'unknown'
    const success = receipt.status === '0x1'
    if (success && expected.data && !tokenReceived(receipt, network.token, { ...payment, hash })) return 'unknown'
    releasePayment(network, payment)
    return success ? 'confirmed' : 'reverted'
  } catch {
    return 'unknown'
  }
}
