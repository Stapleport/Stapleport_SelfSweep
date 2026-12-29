import { getAddress, isAddress, maxUint256, zeroAddress } from 'viem'
import { orderToPath } from '@stapleport/collect-kit'
import { assertNewChannel, compareAmounts } from '../src/portable/collect-kit/receipts.js'

function fail(code, message) {
  throw Object.assign(new Error(message), { code })
}

export function newOrder() {
  if (typeof globalThis.crypto?.randomUUID !== 'function') {
    fail('random-unavailable', 'Use a secure browser context to generate an invoice.')
  }
  return 'inv-' + globalThis.crypto.randomUUID()
}

const uint = value => typeof value === 'bigint' && value >= 0n && value <= maxUint256

export function units(amount, decimals) {
  const text = typeof amount === 'string' ? amount.trim() : ''
  if (!/^\d+(?:\.\d+)?$/.test(text)) fail('invalid-amount', 'Enter a positive decimal amount.')
  const [whole, fraction = ''] = text.split('.')
  const integer = whole.replace(/^0+/, '')
  if (fraction.length > decimals || integer.length > 78) {
    fail('invalid-amount', 'Check the amount and the token precision.')
  }
  const value = BigInt(integer + fraction.padEnd(decimals, '0'))
  if (!uint(value) || value === 0n) fail('invalid-amount', 'The amount must fit a positive uint256.')
  return value
}

function account(value, nativeAllowed = false) {
  if (typeof value !== 'string' || !isAddress(value) || (!nativeAllowed && value === zeroAddress)) {
    fail('invalid-snapshot', 'Invalid address in invoice data.')
  }
  return getAddress(value)
}

function read(snapshot, network, previous) {
  const { chainId, token, decimals, hub } = network ?? {}
  const { order, path, treasury, address, blockNumber, blockHash, balance, paid, received } = snapshot ?? {}
  if (!Number.isSafeInteger(chainId) || chainId <= 0 || !Number.isInteger(decimals) || decimals < 0 || decimals > 255 ||
      typeof order !== 'string' || !order.trim() || typeof path !== 'string') {
    fail('invalid-snapshot', 'Missing or invalid invoice data.')
  }
  const identity = {
    chainId, token: account(token, true), decimals, hub: account(hub),
    order, path: path.toLowerCase(), treasury: account(treasury), address: account(address),
  }
  if (identity.path !== orderToPath(order) ||
      (previous && Object.keys(identity).some(key => previous[key] !== identity[key]))) {
    fail('invoice-mismatch', 'Check the network, token and invoice channel.')
  }
  if (!uint(blockNumber) || typeof blockHash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(blockHash) ||
      !uint(balance) || !uint(paid) || !uint(received) || balance + paid !== received) {
    fail('invalid-snapshot', 'Check the finalized block and cumulative amounts.')
  }
  return { ...identity, blockNumber, blockHash: blockHash.toLowerCase(), balance, paid, received }
}

export function createInvoice(snapshot, amount, network) {
  assertNewChannel(snapshot?.order)
  const current = read(snapshot, network)
  const expected = units(amount, current.decimals)
  if (current.received !== 0n) fail('channel-used', 'Choose a fresh channel with no prior receipts.')
  return Object.freeze({ ...current, expected, status: 'waiting' })
}

export function updateInvoice(invoice, snapshot, network) {
  if (!uint(invoice?.expected) || invoice.expected === 0n) fail('invoice-mismatch', 'Missing invoice amount.')
  const current = read(snapshot, network, invoice)
  const { blockNumber, blockHash, received, paid } = current
  const sameBlock = blockNumber === invoice.blockNumber
  if (blockNumber < invoice.blockNumber || received < invoice.received || paid < invoice.paid ||
      (sameBlock && (blockHash !== invoice.blockHash || received !== invoice.received || paid !== invoice.paid))) {
    fail('stale-snapshot', 'The finalized block or cumulative receipts conflict with the last read.')
  }
  const { expected } = invoice
  const { relation } = compareAmounts({ received, baseline: 0n, due: expected })
  const status = { none: 'waiting', short: 'partial', exact: 'paid', excess: 'overpaid' }[relation]
  return Object.freeze({ ...current, expected, status })
}
