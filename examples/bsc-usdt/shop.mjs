import { strict as assert } from 'node:assert'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import {
  createPublicClient, erc20Abi, getAddress, http, isAddress, keccak256,
  maxUint256, parseUnits, stringToBytes, zeroAddress,
} from 'viem'
import config from './collect.json' with { type: 'json' }
import { encodeImputationAll, readChannelReceipt } from './collect.mjs'
import { LEAN_SELECTOR, ZERO_ADDRESS } from './lean.mjs'
import { assertNewChannel, compareAmounts } from './receipts.js'

const { hub, token, abi, decimals, chainId } = config
const list = 'https://api.stapleport.com/v1/chains?project=imputations'
const serialize = v => JSON.stringify(v, (_, x) => typeof x === 'bigint' ? String(x) : x)
const pathOf = channel => keccak256(stringToBytes(channel))

function publicAddress(value) {
  assert(isAddress(value ?? ''), 'Expected a checksummed or lowercase public BSC address')
  const address = getAddress(value)
  assert(![zeroAddress, hub, token].includes(address), 'Invalid public address')
  return address
}

export function units(amount) {
  assert(typeof amount === 'string' && /^(0|[1-9]\d{0,59})(?:\.\d{1,18})?$/.test(amount), 'Invalid USDT amount')
  const due = parseUnits(amount, decimals)
  assert(due > 0n && due < maxUint256, 'Invalid USDT amount')
  return String(due)
}

export function validateRow(wallet, path, groups) {
  const account = publicAddress(wallet)
  const { balance, paidTotal, received } = readChannelReceipt(account, path, groups)
  return { path, token, account, balance, paid_total: paidTotal, received }
}

function evaluate(order, now, receipt) {
  const { baseline, due } = order
  const { received } = now
  if (BigInt(received) < BigInt(baseline)) return { status: 'review', delta: BigInt(received) - BigInt(baseline) }
  const { delta, relation } = compareAmounts({ received, baseline, due })
  if (receipt) return { delta, status: relation === 'exact' ? 'confirmed' : 'review' }
  if (Number(now.timestamp) > order.expires) return { delta, status: relation === 'none' ? 'expired' : 'review' }
  return { delta, status: { none: 'pending', short: 'pending', exact: 'confirmed', excess: 'review' }[relation] }
}

export const classify = (order, now, receipt) => evaluate(order, now, receipt).status

export function quote(gross, exempt, { owner_fee, helper_fee, affiliate_fee }) {
  const rates = [owner_fee, helper_fee, affiliate_fee]
  const protocolFee = 0n
  assert(gross >= 0n, 'Invalid amount')
  return { exempt, rates, fees: rates.map(rate => exempt ? 0n : gross * rate / 10n ** 18n),
    protocolFee, netBeforeGas: gross }
}

export function database(location) {
  const db = new DatabaseSync(location)
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS orders(
      id TEXT PRIMARY KEY, channel TEXT UNIQUE, terms TEXT NOT NULL,
      wallet TEXT UNIQUE, initial TEXT, receipt TEXT
    ) STRICT;`)
  return db
}

export function confirm(db, id, snapshot) {
  return db.prepare('UPDATE orders SET receipt=? WHERE id=? AND receipt IS NULL AND initial IS NOT NULL')
    .run(serialize(snapshot), id).changes === 1
}

async function connect(url) {
  assert(config.schemaVersion === 1 && chainId === 56 && decimals === 18 && config.version === 1 &&
    hub === '0x16C171e909C29d86267150f004bdD26a6b0d2743' &&
    token === '0x55d398326f99059fF775485246999027B3197955', 'Deployment mismatch')
  assert(URL.canParse(url), 'Set RPC_URL to a trusted HTTPS BSC RPC')
  const rpc = new URL(url)
  assert(rpc.protocol === 'https:' && !rpc.username && !rpc.password, 'Use a trusted HTTPS RPC')
  const response = await fetch(list, { redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { 'User-Agent': 'Merchant Collect CLI/1.0' } })
  assert(response.ok, 'Chain list unavailable')
  const data = await response.json()
  const matches = data.chains.filter(c => c.chain_id === chainId && c.source === 'builtin' && c.status === 'active')
  assert(data.success && matches.length === 1 && matches[0].contracts.Imputations === hub, 'Chain list mismatch')
  const client = createPublicClient({ ccipRead: false, cacheTime: 0,
    transport: http(url, { fetchOptions: { redirect: 'error' }, retryCount: 1 }) })
  assert(await client.getChainId() === chainId, 'Wrong chain')
  return client
}

export async function canonical(client, snapshot) {
  const b = await client.getBlock({ blockNumber: BigInt(snapshot.blockNumber) })
  assert(b.hash && snapshot.hash === b.hash, 'Block hash changed. Hold for review')
}

async function snapshot(client, treasury, channel, operator) {
  const path = pathOf(channel)
  const { number: blockNumber, hash, timestamp } = await client.getBlock({ blockTag: 'finalized' })
  assert(hash && blockNumber && timestamp, 'Missing finalized block')
  const read = (functionName, args = []) => client.readContract({ address: hub, abi, functionName, args, blockNumber })
  const [hubCode, tokenCode] = await Promise.all([
    ...[hub, token].map(address => client.getCode({ address, blockNumber })),
  ])
  assert(hubCode?.length > 2 && tokenCode?.length > 2, 'Wrong deployment')
  const [wallet, groups, leanLogic, version, precision] = await Promise.all([
    read('getwalletadd', [treasury, path]),
    read('gettokensreceiveds', [treasury, [{ token, paths: [path] }]]),
    read('logicOf', [LEAN_SELECTOR]),
    read('Stapleport_version'),
    client.readContract({ address: token, abi: erc20Abi, functionName: 'decimals', blockNumber }),
  ])
  assert(leanLogic !== ZERO_ADDRESS, 'collectLean is not registered on this Hub')
  assert(version === 1n && precision === decimals, 'Wrong deployment')
  const { balance, paid_total, received } = validateRow(wallet, path, groups)
  const result = { blockNumber, hash, timestamp, wallet, path, balance, paid_total, received }
  if (operator) {
    const [{ collect_auth }, rates] = await Promise.all([
      read('treasury_settings', [treasury]), read('systeminfo'),
    ])
    assert([zeroAddress, operator].includes(collect_auth) || operator === treasury, 'Unauthorized operator')
    const fees = quote(balance, true, rates)
    const data = encodeImputationAll(treasury, channel)
    if (balance > 0n) await client.call({ account: operator, to: hub, data, value: 0n, blockNumber })
    result.preview = { collect_auth, ...fees, simulation: balance ? 'passed' : 'skipped-empty',
      unsigned: { chainId, from: operator, to: hub, value: '0x0', data } }
  }
  await canonical(client, result)
  return result
}

export async function run(db, client, [action, id, amount, ttl = '1800'], env) {
  assert(['create', 'check', 'preview'].includes(action) && id && id.length <= 128, 'Expected create ID AMOUNT [TTL_SECONDS], check ID or preview ID')
  const treasury = publicAddress(env.TREASURY)
  const deployment = { treasury, chainId, token, hub, decimals }
  const find = () => db.prepare('SELECT * FROM orders WHERE id=?').get(id)
  if (action === 'create') {
    if (!find()) assertNewChannel(id)
    assert(/^[1-9]\d{0,7}$/.test(ttl), 'Invalid TTL seconds')
    const terms = serialize({ ...deployment, due: units(amount), ttl: Number(ttl) })
    db.prepare('INSERT INTO orders(id, channel, terms) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING')
      .run(id, randomBytes(32).toString('hex'), terms)
    assert(find().terms === terms, 'Existing order has different parameters')
  }
  const order = find()
  assert(order && (order.initial || action === 'create'), 'Create the order first')
  const { due, ttl: lifetime, ...saved } = JSON.parse(order.terms)
  assert.deepEqual(saved, deployment, 'Order configuration changed')
  const operator = action === 'preview' ? publicAddress(env.OPERATOR) : undefined
  const now = await snapshot(client, treasury, order.channel, operator)
  if (!order.initial) {
    compareAmounts({ received: now.received, baseline: now.received, due })
    const initial = { ...now, expires: Number(now.timestamp) + lifetime }
    db.prepare('UPDATE orders SET wallet=?, initial=? WHERE id=? AND initial IS NULL')
      .run(now.wallet, serialize(initial), id)
  }
  const stored = find()
  const initial = JSON.parse(stored.initial)
  const receipt = JSON.parse(stored.receipt)
  assert(now.wallet === initial.wallet && now.path === initial.path, 'Address or path changed')
  for (const s of [initial, receipt].filter(Boolean)) {
    assert(now.blockNumber >= BigInt(s.blockNumber), 'Stale RPC')
    await canonical(client, s)
  }
  const terms = { due, expires: initial.expires, baseline: initial.received }
  const { status, delta } = evaluate(terms, now, receipt)
  const newlyConfirmed = action !== 'preview' && status === 'confirmed' && !receipt && confirm(db, id, now)
  return { id, status, newlyConfirmed, ...terms, delta, ...now }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    process.umask(0o077)
    const client = await connect(process.env.RPC_URL)
    const db = database('./orders.sqlite')
    try { console.log(serialize(await run(db, client, process.argv.slice(2), process.env))) }
    finally { db.close() }
  } catch (e) {
    if (e instanceof RangeError && e.message === 'ambiguous_channel') {
      console.error('Ambiguous hex order ID. Choose a name such as invoice-1234.')
    } else console.error(e.name === 'AssertionError' ? e.message.split('\n')[0] : 'Read or storage error. Hold for review.')
    process.exitCode = 1
  }
}
