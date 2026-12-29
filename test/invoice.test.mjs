import assert from 'node:assert/strict'
import test from 'node:test'
import { maxUint256, toHex, zeroAddress } from 'viem'
import { orderToPath } from '@stapleport/collect-kit'
import { createInvoice, newOrder, updateInvoice } from '../site/invoice.js'

const address = '0x' + '11'.repeat(20)
const treasury = '0x' + '22'.repeat(20)
const network = { chainId: 78756, token: zeroAddress, decimals: 18, hub: '0x' + '33'.repeat(20) }
const order = 'inv-8679e9a8-7451-4267-86ea-a2a131fd8678'
const path = orderToPath(order)

function snapshot(blockNumber = 1n, balance = 0n, paid = 0n) {
  return {
    address, treasury, order, path, blockNumber, blockHash: toHex(blockNumber, { size: 32 }),
    balance, paid, received: balance + paid,
  }
}

test('new invoices have distinct UUID channels within the 40-character limit', () => {
  const id = newOrder()
  assert.match(id, /^inv-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.notEqual(orderToPath(id), orderToPath(newOrder()))
})

test('amounts stay exact at token and uint256 boundaries', () => {
  const invoice = (value, decimals) => createInvoice(snapshot(), value, { ...network, decimals })
  assert.equal(invoice('0.000000000000000001', 18).expected, 1n)
  assert.equal(invoice('9007199254740993.000001', 6).expected, 9007199254740993000001n)
  assert.equal(invoice(maxUint256.toString(), 0).expected, maxUint256)
  assert.equal(invoice('0.' + '0'.repeat(254) + '1', 255).expected, 1n)
  for (const value of ['', '   ', '.', '1.', '0.0', '0', '-4', '+1', '1e5', '0xff', '1,2', '1.001', '1.000', '9'.repeat(79), 1, 1n]) {
    assert.throws(() => invoice(value, 2), { code: 'invalid-amount' })
  }
  assert.throws(() => invoice(String(maxUint256 + 1n), 0), { code: 'invalid-amount' })
  assert.throws(() => invoice(String(maxUint256), 1), { code: 'invalid-amount' })
})

test('a channel with prior payments is unavailable even after a full sweep', () => {
  for (const used of [snapshot(1n, 1n), snapshot(1n, 0n, 1n)]) {
    assert.throws(() => createInvoice(used, '1', network), { code: 'channel-used' })
  }
})

test('new invoices reject ambiguous hex names while old invoices retain their byte paths', () => {
  for (const id of ['0x1234', '0XaBc', '0x', ' 0Xab ']) {
    assert.throws(() => createInvoice({ ...snapshot(), order: id }, '1', network), /ambiguous_channel/)
  }
  const old = { order: '0x1234', path: '0x56570de287d73cd1cb6092bb8fdee6173974955fdef345ae579ee9f475ea7432' }
  const invoice = { ...snapshot(), ...network, ...old, expected: 5n }
  assert.equal(updateInvoice(invoice, { ...snapshot(2n, 1n), ...old }, network).status, 'partial')
})

test('split payments survive a sweep, repeated reads, and a subsequent overpayment', () => {
  const initial = snapshot()
  const invoice = createInvoice(initial, '0.000000000000000005', network)
  initial.balance = 5n
  assert.equal(invoice.balance, 0n)
  assert.equal(invoice.status, 'waiting')
  assert.ok(Object.isFrozen(invoice))
  const partial = updateInvoice(invoice, snapshot(2n, 2n), network)
  assert.equal(partial.status, 'partial')
  const swept = updateInvoice(partial, snapshot(3n, 0n, 2n), network)
  assert.equal(swept.received, 2n)
  assert.equal(swept.status, 'partial')
  const paid = updateInvoice(swept, snapshot(4n, 3n, 2n), network)
  assert.equal(paid.status, 'paid')
  const empty = updateInvoice(paid, snapshot(5n, 0n, 5n), network)
  assert.equal(empty.status, 'paid')
  const replay = updateInvoice(empty, snapshot(5n, 0n, 5n), network)
  assert.deepEqual(replay, empty)
  assert.notEqual(replay, empty)
  assert.ok(Object.isFrozen(replay))
  const extra = updateInvoice(replay, snapshot(6n, 1n, 5n), network)
  assert.equal(extra.status, 'overpaid')
  assert.equal(extra.expected, 5n)
  assert.equal(extra.received, 6n)
})

test('network, contract, asset, channel and order identity are pinned', () => {
  const invoice = createInvoice(snapshot(), '1', network)
  for (const change of [{ chainId: 56 }, { token: address }, { decimals: 6 }, { hub: treasury }]) {
    assert.throws(() => updateInvoice(invoice, snapshot(), { ...network, ...change }), { code: 'invoice-mismatch' })
  }
  for (const change of [{ address: treasury }, { treasury: address }, { order: 'other' },
    { path: orderToPath('other') }, { order: 'other', path: orderToPath('other') }]) {
    assert.throws(() => updateInvoice(invoice, { ...snapshot(), ...change }, network), { code: 'invoice-mismatch' })
  }
})

test('an ERC-20 invoice uses its own decimals and records a fully swept payment', () => {
  const usd = { ...network, chainId: 1, token: '0x' + 'ab'.repeat(20), decimals: 6 }
  const invoice = createInvoice(snapshot(), '3.000001', usd)
  const paid = updateInvoice(invoice, snapshot(2n, 0n, 3000001n), usd)
  assert.equal(paid.expected, 3000001n)
  assert.equal(paid.status, 'paid')
  assert.equal(paid.token.toLowerCase(), usd.token)
})

test('old blocks, conflicting reads at one height and decreasing totals are rejected', () => {
  const invoice = createInvoice(snapshot(), '1', network)
  const current = updateInvoice(invoice, snapshot(3n, 2n, 2n), network)
  for (const stale of [
    snapshot(2n, 2n, 2n), { ...snapshot(3n, 2n, 2n), blockHash: path },
    snapshot(3n, 3n, 2n), snapshot(3n, 1n, 3n), snapshot(4n, 0n, 2n), snapshot(4n, 5n, 1n),
  ]) {
    assert.throws(() => updateInvoice(current, stale, network), { code: 'stale-snapshot' })
  }
})

test('malformed data cannot qualify as an unused channel', () => {
  for (const change of [
    { blockNumber: -1n }, { blockHash: '0x0' }, { balance: 1n }, { paid: -1n, balance: 1n },
    { balance: 0 }, { address: zeroAddress }, { treasury: '' }, { received: maxUint256 + 1n },
  ]) {
    assert.throws(() => createInvoice({ ...snapshot(), ...change }, '1', network), { code: 'invalid-snapshot' })
  }
  for (const change of [{ decimals: 256 }, { decimals: -1 }, { chainId: 0 }, { hub: zeroAddress }, { token: null }]) {
    assert.throws(() => createInvoice(snapshot(), '1', { ...network, ...change }), { code: 'invalid-snapshot' })
  }
})
