import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { encodeEventTopics, encodeFunctionData, erc20Abi, getAddress, toHex, zeroAddress, zeroHash } from 'viem'
import { channelInput } from '../site/chain-read.js'
import { testnet, testToken } from '../site/networks.js'
import { checkPayment, releasePayment, sendPayment } from '../site/wallet-payment.js'

const { outputFiles } = await build({
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['site/quick/WalletPay.jsx'], format: 'esm', platform: 'node', bundle: true,
  write: false, alias: { '@quick-engine': './site' },
})
const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
const { paymentStore, requestPayment } = await import(moduleUrl)
const reopened = await import(moduleUrl + '#new-tab')
const account = '0x' + '22'.repeat(20)
const hash = '0x' + 'a3'.repeat(32)
const otherHash = '0x' + 'b1'.repeat(32)
const amount = 1000n
const saved = (tx = hash) => JSON.stringify({ account, amount: String(amount), hash: tx })
let channel = 100

function storage() {
  const values = new Map()
  return {
    get length() { return values.size },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  }
}

function setup(t, locks) {
  for (const [key, value] of Object.entries({ localStorage: storage(), sessionStorage: storage(), navigator: { locks } })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else delete globalThis[key]
    })
  }
  const address = getAddress(toHex(++channel, { size: 20 }))
  const snapshot = {
    ...channelInput({ treasury: account, order: 'quick-wallet-test' }), address,
    blockNumber: 12n, blockHash: '0x' + 'd1'.repeat(32), balance: 0n, paid: 0n, received: 0n,
  }
  const session = {
    network: testnet, checkWallet: async () => {}, verifyBlock: async () => {},
    signerBalance: async () => amount + 100n, blockAt: async () => snapshot, channelAt: async () => snapshot,
  }
  const store = paymentStore(testnet, address)
  const reports = []
  const send = (request, current = store, signal) => requestPayment(current, {
    getProvider: () => ({ request }), session, snapshot, account, amount, signal,
  }, state => reports.push(state))
  return { store, key: store.key, address, send, reports, session, snapshot }
}

test('wallet results and errors normalize verified hashes and only a matching payment releases the engine', async t => {
  const upper = '0x' + hash.slice(2).toUpperCase()
  for (const wrapped of [false, true]) {
    const { session, snapshot } = setup(t)
    let requests = 0
    const provider = { request: () => {
      requests++
      if (wrapped) throw Object.assign(Error('submitted'), { receipt: { transactionHash: upper } })
      return upper
    } }
    const send = () => sendPayment({ session, snapshot, account, amount, provider })
    const payment = await send()
    assert.equal(payment.hash, hash)
    for (const change of [
      { hash: null }, { hash: otherHash }, { amount: amount + 1n }, { account: snapshot.address }, { target: account },
    ]) {
      releasePayment(testnet, { ...payment, ...change })
      await assert.rejects(send(), { code: 'receipt-pending' })
    }
    releasePayment(testToken, payment)
    await assert.rejects(send(), { code: 'receipt-pending' })
    assert.equal(requests, 1)
    releasePayment(testnet, { ...payment, hash: upper })
    await send()
    assert.equal(requests, 2)
  }
})

test('receipt, transaction and token log hashes allow case differences and still require complete matching evidence', async t => {
  const { session, snapshot, address } = setup(t)
  session.network = testToken
  const upper = '0x' + hash.slice(2).toUpperCase()
  const blockHash = snapshot.blockHash
  const upperBlock = '0x' + blockHash.slice(2).toUpperCase()
  const payment = { account, target: address, amount, hash: upper }
  const tx = {
    hash: upper, blockHash, from: account, to: testToken.token, chainId: toHex(testToken.chainId), value: '0x0',
    input: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [address, amount] }),
  }
  const log = {
    transactionHash: upper, blockHash, address: testToken.token, removed: false, data: toHex(amount, { size: 32 }),
    topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: account, to: address } }),
  }
  const receipt = {
    transactionHash: upper, blockHash: upperBlock, blockNumber: toHex(snapshot.blockNumber), transactionIndex: '0x0',
    from: account, to: testToken.token, status: '0x1', logs: [log],
  }
  const check = (change = {}, transaction = tx) => checkPayment({
    ...session,
    rpc: async (method, params) => {
      assert.equal(method, 'eth_getTransactionReceipt')
      assert.deepEqual(params, [hash])
      return { ...receipt, ...change }
    },
    blockAt: async () => ({ ...snapshot, transactions: [transaction] }),
  }, snapshot, payment)
  assert.equal(await check(), 'confirmed')
  assert.equal(await check({ status: '0x0' }), 'reverted')
  for (const invalid of [otherHash, undefined, [], '0x1234', zeroHash.toUpperCase()]) {
    assert.equal(await check({ transactionHash: invalid }), 'unknown')
    assert.equal(await check({}, { ...tx, hash: invalid }), 'unknown')
    assert.equal(await check({ logs: [{ ...log, transactionHash: invalid }] }), 'unknown')
  }
  for (const change of [
    { from: address }, { blockHash: otherHash }, { logs: [] }, { logs: [{ ...log, removed: true }] },
    { logs: [{ ...log, data: toHex(amount - 1n, { size: 32 }) }] },
  ]) assert.equal(await check(change), 'unknown')
  assert.equal(await check({}, { ...tx, chainId: '0x1' }), 'unknown')
})

test('a peer review releases the exact persisted hash even after a missed storage event or temporary read failure', async t => {
  for (const missed of [false, true]) {
    const { store, key, address, send } = setup(t)
    const peer = reopened.paymentStore(testnet, address)
    let sends = 0
    const submit = () => send(() => ++sends === 1 ? hash : otherHash)
    await submit()
    const pending = peer.read().record
    assert.equal(pending.payment.hash, hash)
    assert.equal(peer.replace(pending, null).record, null)
    if (!missed) {
      const { getItem } = localStorage
      localStorage.getItem = () => { throw Error('blocked') }
      await submit()
      assert.equal(sends, 1)
      assert.equal(store.read().record.payment.hash, hash)
      localStorage.getItem = getItem
    }
    assert.equal(paymentStore(testnet, address).read().record, null)
    await submit()
    assert.equal(sends, 2)
    assert.equal(localStorage.getItem(key), saved(otherHash))
  }
})

test('before a wallet send, store a review and restore just the receipt fields in a new tab', async t => {
  const { store, key, address, send } = setup(t)
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const first = send(async ({ method }) => {
    started.resolve(method)
    return gate.promise
  })
  assert.equal(await started.promise, 'eth_sendTransaction')
  const review = JSON.parse(localStorage.getItem(key))
  assert.match(review.attempt, /^[0-9a-f]{32}$/)
  assert.deepEqual(review, { account, amount: String(amount), hash: null, attempt: review.attempt })
  assert.equal(sessionStorage.getItem(key), null)
  const second = reopened.paymentStore(testnet, address)
  assert.equal(second.read().record.status, 'unknown')
  let duplicate = 0
  await send(() => { duplicate++ }, second)
  assert.equal(duplicate, 0)
  gate.resolve(hash)
  await first
  assert.equal(localStorage.getItem(key), saved())
  assert.deepEqual(second.read().record.payment, { account, amount, hash, target: address })
  assert.equal(paymentStore(testToken, address).read().record, null)
  assert.equal(paymentStore({ ...testnet, chainId: 1 }, address).read().record, null)
  assert.equal(paymentStore(testnet, account).read().record, null)
  const checked = second.read().record
  second.replace(checked, null)
  assert.equal(store.read().record, null)
})

test('migrate only validated fields and remove only the verified legacy entry', t => {
  const { store, key } = setup(t)
  const legacy = JSON.stringify({ account, amount: String(amount), hash, unexpected: 'discard' })
  sessionStorage.setItem(key, legacy)
  sessionStorage.setItem('other', legacy)
  const set = localStorage.setItem
  localStorage.setItem = () => {}
  assert.equal(store.read(true).warning, true)
  assert.equal(sessionStorage.getItem(key), legacy)
  assert.equal(localStorage.getItem(key), null)
  localStorage.setItem = set
  assert.equal(store.read(true).record.payment.hash, hash)
  assert.equal(localStorage.getItem(key), saved())
  assert.equal(sessionStorage.getItem(key), null)
  assert.equal(sessionStorage.getItem('other'), legacy)
  sessionStorage.setItem(key, saved(otherHash))
  assert.equal(store.read(true).record.payment.hash, hash)
  assert.equal(sessionStorage.getItem(key), null)
  assert.equal(localStorage.getItem(key + '#' + otherHash), saved(otherHash))
  store.replace(store.read().record, null)
  assert.equal(store.read(true).record.payment.hash, otherHash)
  assert.equal(localStorage.getItem(key), null)
  assert.equal(localStorage.getItem(key + '#' + otherHash), saved(otherHash))
})

test('closing the old tab keeps every distinct verified reminder for separate review', t => {
  const { store, key, address } = setup(t)
  const prefix = key + '#'
  const third = '0x' + 'c3'.repeat(32)
  localStorage.setItem(key, saved())
  for (const tx of [otherHash, third, null]) {
    sessionStorage.setItem(key, saved(tx))
    assert.equal(store.read(true).record.payment.hash, hash)
    assert.equal(sessionStorage.getItem(key), null)
  }
  assert.equal(localStorage.length, 4)
  const later = reopened.paymentStore(testnet, address)
  const first = later.read().record
  assert.equal(first.payment.hash, hash)
  later.replace(first, null)
  const remaining = new Set([otherHash, third, null])
  while (remaining.size) {
    const next = later.read().record
    assert.equal(next.backup, true)
    assert.equal(remaining.delete(next.payment.hash), true)
    if (!next.payment.hash) assert.match(next.id, /^[0-9a-f]{32}$/)
    assert.equal(localStorage.getItem(prefix + next.id), next.value)
    later.replace(next, null)
    assert.equal(localStorage.getItem(prefix + next.id), null)
  }
  assert.equal(later.read().record, null)
  assert.equal(localStorage.length, 0)
})

test('checking a hash clears its case-only copy while preserving every other payment', t => {
  const upper = '0x' + hash.slice(2).toUpperCase()
  for (const [primary, copy] of [[upper, hash], [hash, upper]]) {
    const { store, key } = setup(t)
    const duplicate = key + '#' + hash
    const other = key + '#' + otherHash
    localStorage.setItem(key, saved(primary))
    localStorage.setItem(duplicate, saved(copy))
    localStorage.setItem(other, saved(otherHash))
    sessionStorage.setItem(key, saved(copy))
    const first = store.read(true).record
    assert.equal(first.payment.hash, hash)
    assert.equal(sessionStorage.getItem(key), null)
    const { removeItem } = localStorage
    localStorage.removeItem = name => { if (name !== duplicate) removeItem(name) }
    const blocked = store.replace(first, null)
    assert.equal(blocked.warning, true)
    assert.equal(blocked.record.payment.hash, hash)
    assert.equal(localStorage.getItem(duplicate), saved(copy))
    localStorage.removeItem = removeItem
    const next = store.replace(first, null)
    assert.equal(next.record.payment.hash, otherHash)
    assert.equal(localStorage.getItem(key), null)
    assert.equal(localStorage.getItem(duplicate), null)
    assert.equal(localStorage.getItem(other), saved(otherHash))
    assert.equal(store.replace(next.record, null).record, null)
  }
})

test('same hash with a changed amount is never removed as a duplicate', t => {
  const { store, key } = setup(t)
  const changed = JSON.stringify({ account, amount: '2000', hash })
  localStorage.setItem(key, saved())
  localStorage.setItem(key + '#' + hash, changed)
  const next = store.replace(store.read().record, null)
  assert.equal(next.record.payment.amount, 2000n)
  assert.equal(localStorage.getItem(key + '#' + hash), changed)
})

test('backup migration preserves a changed destination, protects failed writes and validates the suffix', t => {
  const { store, key } = setup(t)
  const dest = key + '#' + otherHash
  const changed = JSON.stringify({ account, amount: '2000', hash: otherHash })
  localStorage.setItem(key, saved())
  localStorage.setItem(dest, changed)
  sessionStorage.setItem(key, saved(otherHash))
  assert.equal(store.read(true).warning, true)
  assert.equal(localStorage.getItem(dest), changed)
  assert.equal(sessionStorage.getItem(key), saved(otherHash))
  localStorage.removeItem(dest)
  const set = localStorage.setItem
  localStorage.setItem = () => {}
  assert.equal(store.read(true).warning, true)
  assert.equal(sessionStorage.getItem(key), saved(otherHash))
  localStorage.setItem = set
  assert.equal(store.read(true).warning, false)
  assert.equal(sessionStorage.getItem(key), null)
  store.replace(store.read().record, null)
  const backup = store.read().record
  localStorage.setItem(dest, changed)
  assert.equal(store.replace(backup, null).record.payment.amount, 2000n)
  assert.equal(localStorage.getItem(dest), changed)
  localStorage.setItem(dest, saved())
  assert.equal(store.read().record, null)
  assert.equal(localStorage.getItem(dest), saved())
})

test('a failed legacy cleanup never restores a settled copy or discards a different payment', t => {
  for (const different of [false, true]) {
    const { store, key, address } = setup(t)
    const { removeItem } = sessionStorage
    sessionStorage.setItem(key, saved())
    sessionStorage.removeItem = () => {}
    assert.equal(store.read(true).warning, true)
    assert.equal(localStorage.getItem(key), saved())
    assert.equal(sessionStorage.getItem(key), saved())
    if (different) sessionStorage.setItem(key, saved(otherHash))
    localStorage.removeItem(key)
    const { getItem } = localStorage
    localStorage.getItem = () => { throw Error('blocked') }
    const remounted = paymentStore(testnet, address)
    assert.equal(remounted.read(true).record.payment.hash, hash)
    assert.equal(getItem(key), null)
    assert.equal(sessionStorage.getItem(key), different ? saved(otherHash) : saved())
    localStorage.getItem = getItem
    const event = remounted.read()
    assert.equal(event.record?.payment.hash, different ? otherHash : undefined)
    assert.equal(localStorage.getItem(key), null)
    sessionStorage.removeItem = removeItem
    remounted.read(true)
    assert.equal(localStorage.getItem(key), different ? saved(otherHash) : null)
    assert.equal(sessionStorage.getItem(key), null)
  }
})

test('ignore malformed payment entries, zero hashes, invalid accounts and out-of-range amounts', t => {
  const { store, key } = setup(t)
  for (const data of [
    'bad', null, { hash: zeroHash }, { hash: [hash] }, { hash: '0x1234' }, { account: zeroAddress },
    { amount: '0' }, { amount: '1.0' }, { amount: 12 }, { amount: String(1n << 256n) },
  ]) {
    const raw = !data || typeof data === 'string' ? String(data) : JSON.stringify({ ...JSON.parse(saved()), ...data })
    sessionStorage.setItem(key, raw)
    assert.equal(store.read(true).record, null)
    assert.equal(sessionStorage.getItem(key), raw)
    assert.equal(localStorage.getItem(key), null)
  }
})

test('keep the review on wallet ambiguity, clear on rejection and compare the attempt when unlocking', async t => {
  const { store, key, send } = setup(t)
  await assert.rejects(send(() => { throw Object.assign(new Error(), { code: 4001 }) }), { code: 'user-rejected' })
  assert.equal(localStorage.getItem(key), null)
  await send(() => zeroHash)
  const first = store.read().record
  assert.equal(first.status, 'unknown')
  store.replace(first, null)
  await send(() => { throw Error('wallet disconnected') })
  const second = store.read().record
  assert.equal(second.status, 'unknown')
  assert.notEqual(second.value, first.value)
  store.replace(first, null)
  assert.equal(localStorage.getItem(key), second.value)
  store.replace(second, null)
  assert.equal(store.read().record, null)
})

test('a late rejection, successful send or receipt cannot overwrite another tab’s payment', async t => {
  for (const fail of [true, false]) {
    const { store, key, send } = setup(t)
    const work = send(() => {
      localStorage.setItem(key, saved(otherHash))
      if (fail) throw Object.assign(new Error(), { code: 4001 })
      return hash
    })
    if (fail) await assert.rejects(work, { code: 'user-rejected' })
    else await work
    assert.equal(localStorage.getItem(key), saved(otherHash))
    const checked = store.read().record
    localStorage.setItem(key, saved())
    assert.equal(store.replace(checked, null).record.payment.hash, hash)
    assert.equal(localStorage.getItem(key), saved())
  }
})

test('a payment changed during preflight never reaches the wallet', async t => {
  const { store, key, send, session } = setup(t)
  session.verifyBlock = async () => localStorage.setItem(key, saved(otherHash))
  let count = 0
  await send(() => { count++ })
  assert.equal(count, 0)
  assert.equal(store.read().record.payment.hash, otherHash)
})

test('a blocked or silently discarded write keeps the live tab locked with a warning', async t => {
  for (const failure of ['read', 'write', 'discard', 'hash']) {
    const { store, key, send, address, reports } = setup(t)
    const original = localStorage.setItem
    if (failure === 'read') localStorage.getItem = () => { throw Error('unavailable') }
    if (failure === 'write') localStorage.setItem = () => { throw Error('quota') }
    if (failure === 'discard') localStorage.setItem = () => {}
    if (failure === 'hash') localStorage.setItem = (key, value) => {
      if (JSON.parse(value).hash === null) original(key, value)
    }
    let count = 0
    await send(() => { count++; return hash })
    await send(() => { count++; return otherHash })
    assert.equal(count, 1)
    assert.equal(reports.at(-1).warning, true)
    const samePage = paymentStore(testnet, address)
    assert.equal(samePage.read().record.payment.hash, hash)
    assert.equal(store.replace(samePage.read().record, null).record, null)
    if (failure !== 'read') assert.equal(localStorage.getItem(key), null)
  }
})

test('Web Locks refuse simultaneous sends and manual clearing during an active wallet request', async t => {
  const held = new Set()
  const locks = {
    async request(name, options, callback) {
      assert.deepEqual(options, { ifAvailable: true })
      if (held.has(name)) return callback(null)
      held.add(name)
      try { return await callback({ name }) } finally { held.delete(name) }
    },
  }
  const { store, key, send } = setup(t, locks)
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const first = send(() => {
    started.resolve()
    return gate.promise
  })
  await started.promise
  assert.ok(held.has(key))
  assert.equal(await send(() => hash), false)
  assert.equal(await store.exclusive(() => store.replace(store.read().record, null)), false)
  assert.ok(localStorage.getItem(key))
  gate.resolve(null)
  await first
  assert.equal(await store.exclusive(() => store.replace(store.read().record, null)), true)
  assert.equal(localStorage.getItem(key), null)
  let calls = 0
  await assert.rejects(send(() => {
    calls++
    throw Object.assign(new Error(), { code: 4001 })
  }), { code: 'user-rejected' })
  assert.equal(calls, 1)
})

test('a storage outage during wallet confirmation retains the returned hash in this tab', async t => {
  const { store, send, key } = setup(t)
  const get = localStorage.getItem
  await send(() => {
    localStorage.getItem = () => { throw Error('privacy settings changed') }
    return hash
  })
  assert.equal(store.read().record.payment.hash, hash)
  assert.equal(store.read().warning, true)
  localStorage.getItem = get
  assert.equal(store.read().record.payment.hash, hash)
  assert.equal(JSON.parse(localStorage.getItem(key)).hash, null)
  store.replace(store.read().record, null)
  assert.equal(localStorage.getItem(key), null)
})

test('a later shared payment supersedes the in-memory fallback without resurrecting it on removal', async t => {
  const { store, send, key } = setup(t)
  const set = localStorage.setItem
  localStorage.setItem = () => {}
  await send(() => null)
  assert.equal(store.read().record.status, 'unknown')
  set(key, saved(otherHash))
  assert.equal(store.read().record.payment.hash, otherHash)
  localStorage.removeItem(key)
  assert.equal(store.read().record, null)
})

test('a restored hash stays locked on failed reads or removals and can be checked again after recovery', t => {
  for (const failure of ['read', 'throw', 'discard']) {
    const { store, key } = setup(t)
    localStorage.setItem(key, saved())
    const original = store.read().record
    const { getItem, removeItem } = localStorage
    if (failure === 'read') localStorage.getItem = () => { throw Error('blocked') }
    let attempts = 0
    localStorage.removeItem = () => {
      attempts++
      if (failure === 'throw') throw Error('blocked')
    }
    assert.equal(store.read().record.payment.hash, hash)
    const failed = store.replace(original, null)
    assert.equal(failed.warning, true)
    assert.equal(failed.record.payment.hash, hash)
    assert.equal(getItem(key), saved())
    assert.equal(attempts, failure === 'read' ? 0 : 1)
    Object.assign(localStorage, { getItem, removeItem })
    assert.equal(store.replace(failed.record, null).record, null)
    assert.equal(getItem(key), null)
  }
})

test('without Web Locks, concurrent tabs elect one owner and reject unlocks while it signs', async t => {
  const { store, key, address, send } = setup(t)
  const other = reopened.paymentStore(testnet, address)
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  let calls = 0
  const wallet = () => {
    calls++
    started.resolve()
    return gate.promise
  }
  const first = send(wallet)
  const second = send(wallet, other)
  try {
    await started.promise
    assert.equal(await other.exclusive(() => other.replace(other.read().record, null)), false)
    assert.equal(await paymentStore(testToken, address).exclusive(() => {}), true)
    assert.ok(localStorage.getItem(key))
    assert.equal(calls, 1)
  } finally {
    gate.resolve(null)
  }
  assert.deepEqual((await Promise.all([first, second])).sort(), [false, true])
  assert.equal(await store.exclusive(() => store.replace(store.read().record, null)), true)
  assert.equal(localStorage.getItem(key), null)
})

test('a blocked Web Locks API falls back to tab coordination without calling the action twice', async t => {
  const { store, send, key } = setup(t, { request: () => { throw Error('disabled') } })
  const outcomes = await Promise.all([store.exclusive(() => {}), store.exclusive(() => {})])
  assert.deepEqual(outcomes.sort(), [false, true])
  let calls = 0
  await assert.rejects(send(() => {
    calls++
    throw Object.assign(new Error(), { code: 4001 })
  }), { code: 'user-rejected' })
  assert.equal(calls, 1)
  assert.equal(localStorage.getItem(key), null)
})

test('a native lock and a tab denied Web Locks each prevent the other from unlocking', async t => {
  const native = { request: (name, options, action) => action({ name }) }
  const blocked = { request: () => Promise.reject(new DOMException('Restricted', 'SecurityError')) }
  for (const [owner, peer] of [[native, blocked], [blocked, native]]) {
    const { key, address, send } = setup(t, owner)
    const other = reopened.paymentStore(testnet, address)
    const gate = Promise.withResolvers()
    const started = Promise.withResolvers()
    const first = send(() => {
      started.resolve()
      return gate.promise
    })
    try {
      await started.promise
      navigator.locks = peer
      const before = localStorage.getItem(key)
      assert.ok(before)
      assert.equal(await other.exclusive(() => other.replace(other.read().record, null)), false)
      assert.equal(localStorage.getItem(key), before)
    } finally {
      gate.resolve(null)
      await first
    }
    assert.equal(await other.exclusive(() => other.replace(other.read().record, null)), true)
    assert.equal(localStorage.getItem(key), null)
  }
})

test('leaving during coordination or preflight cancels the send, but a submitted hash is still recorded', async t => {
  for (const phase of ['coordinating', 'preflight', 'submitted']) {
    const { store, send, key, session } = setup(t)
    const request = new AbortController()
    if (phase === 'preflight') session.verifyBlock = async () => request.abort()
    let calls = 0
    const work = send(() => {
      calls++
      request.abort()
      return hash
    }, store, request.signal)
    if (phase === 'coordinating') request.abort()
    await work
    assert.equal(calls, phase === 'submitted' ? 1 : 0)
    assert.equal(localStorage.getItem(key), phase === 'submitted' ? saved() : null)
  }
})

test('denied IndexedDB and unavailable Web Locks and messaging still leave a shared reminder', async t => {
  const { store, key, address, send } = setup(t)
  const channel = globalThis.BroadcastChannel
  const database = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  globalThis.BroadcastChannel = undefined
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    get() { throw new DOMException('Restricted', 'SecurityError') },
  })
  t.after(() => {
    globalThis.BroadcastChannel = channel
    if (database) Object.defineProperty(globalThis, 'indexedDB', database)
    else delete globalThis.indexedDB
  })
  let calls = 0
  const wallet = () => { calls++; return hash }
  await send(wallet, store)
  await send(wallet, reopened.paymentStore(testnet, address))
  assert.equal(calls, 1)
  assert.equal(localStorage.getItem(key), saved())
})
