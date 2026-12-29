import { isAddress, maxUint256, zeroAddress } from 'viem'
import { orderToPath } from '@stapleport/collect-kit'
import { isAmbiguousChannel } from '../src/portable/collect-kit/receipts.js'
import { availableAssets, testToken } from './networks.js'

const api = 'https://api.stapleport.com/v1'
const options = { cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' }
const inFlight = new Set()
const issue = (code, message) => Object.assign(new Error(message), { code })
const unsupported = () => issue('managed-network', 'Check the network, contract and asset before registering.')
const invalid = () => issue('invalid-snapshot', 'Refresh the channel and verify its details.')
const unknown = () => issue('managed-unknown', 'The registration result could not be verified.')
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{4,40}$/.test(value)
const same = (value, expected) => typeof value === 'string' && typeof expected === 'string' && value.toLowerCase() === expected.toLowerCase()
const address = value => typeof value === 'string' && isAddress(value) && value !== zeroAddress
const uint = value => typeof value === 'bigint' && value >= 0n && value <= maxUint256

const findMarket = (chainId, token) => availableAssets.find(m => m.chainId === chainId && same(m.token, token))
const symbolMatches = (market, symbol) => symbol === market.asset || (market === testToken && symbol === 'Test_usdt')

export function prepareRegistration(input) {
  const { network, snapshot } = input ?? {}
  const market = findMarket(network?.chainId, network?.token)
  if (!market ||
      ['asset', 'decimals', 'testnet', 'gas'].some(key => network[key] !== market[key]) ||
      !same(network.hub, market.hub) || !same(network.token, market.token)) throw unsupported()
  if (!snapshot || typeof snapshot !== 'object') throw invalid()
  const { treasury, order, path, address: wallet, balance, paid, received, collectAuth, blockNumber, blockHash } = snapshot
  if (!identifier(order) || isAmbiguousChannel(order)) {
    throw issue('managed-channel', 'Use the exact channel ID with 4–40 letters, numbers, hyphens or underscores.')
  }
  if (!address(treasury) || !address(wallet) || same(treasury, wallet) || !same(path, orderToPath(order)) ||
      !uint(blockNumber) || typeof blockHash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(blockHash) ||
      !uint(balance) || !uint(paid) || !uint(received) || balance + paid !== received ||
      ('chainId' in snapshot && snapshot.chainId !== market.chainId) ||
      ('hub' in snapshot && !same(snapshot.hub, market.hub)) ||
      ('token' in snapshot && !same(snapshot.token, market.token))) throw invalid()
  if (collectAuth !== zeroAddress) {
    throw issue('managed-auth', 'The official executor requires unrestricted collection permission.')
  }
  const body = Object.freeze({ kind: 'channel', chain_id: market.chainId, treasury, channel: order, token: market.token })
  return Object.freeze({ url: api + '/orders', body })
}

async function checkMarket(market) {
  let data
  try {
    const response = await fetch(api + '/chains?project=imputations', {
      ...options, method: 'GET', signal: AbortSignal.timeout(12000),
    })
    if (response.status === 200) data = await response.json()
  } catch {}
  if (data?.success !== true || !Array.isArray(data.chains)) {
    throw issue('managed-unavailable', 'Could not verify official network support. No registration was sent.')
  }
  const matches = data.chains.filter(row => row?.chain_id === market.chainId)
  const [chain] = matches
  const envMatches = chain?.env === (market.testnet ? 'test' : 'main') ||
    (market.chainId === 78753 && chain?.env === null)
  if (matches.length !== 1 || chain.source !== 'builtin' || chain.status !== 'active' ||
      !envMatches || !same(chain.contracts?.Imputations, market.hub) ||
      !Array.isArray(chain.tokens)) throw unsupported()
  const tokens = chain.tokens.filter(t => same(t?.address, market.token))
  if (tokens.length !== 1 || !symbolMatches(market, tokens[0].symbol) || tokens[0].decimals !== market.decimals ||
      tokens[0].collection_mode != null) throw unsupported()
}

async function sendOnce({ url, body }, market, { address: wallet, path, received }) {
  let status, data
  try {
    const response = await fetch(url, {
      ...options, method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    status = response.status
    data = await response.json()
  } catch {
    throw unknown()
  }
  if (data?.success === false) {
    if (status === 409 && data.error === 'channel_taken') {
      throw issue('managed-conflict', 'This channel already has a conflicting registration.')
    }
    if (status === 429 && data.error === 'rate_limited') {
      throw issue('managed-rate', 'The registration limit was reached. Try again later.')
    }
    if (status === 400 || status === 404) {
      throw issue('managed-rejected', 'The official service rejected the network, asset or channel.')
    }
  }
  const order = data?.order
  const reused = status === 200 && data?.reused === true
  const created = status === 201 && data?.reused === undefined
  const pending = order?.status === 'pending' && order.listed === false
  const funded = reused && order?.status === 'funded' && typeof order.listed === 'boolean'
  if ((!created && !reused) || data?.success !== true || (!pending && !funded) || !identifier(order.id) ||
      order.kind !== 'channel' || order.chain_id !== body.chain_id || order.channel !== body.channel ||
      !same(order.treasury, body.treasury) || !same(order.wallet_address, wallet) || !same(order.path, path) ||
      !same(order.token?.address, body.token) || !symbolMatches(market, order.token.symbol) ||
      order.token.decimals !== market.decimals || order.token.is_native !== (body.token === zeroAddress) ||
      order.collection_mode != null || order.expect_amount !== '0' || order.expires_at !== null ||
      typeof order.received_base !== 'string' || !/^(0|[1-9]\d{0,77})$/.test(order.received_base) ||
      !uint(BigInt(order.received_base)) || (created && BigInt(order.received_base) < received)) {
    throw unknown()
  }
  return { reused, listed: order.listed }
}

export async function registerChannel(input) {
  const request = prepareRegistration(input)
  const { chain_id, token, treasury } = request.body
  const market = findMarket(chain_id, token)
  const { address, path, received } = input.snapshot
  const key = [chain_id, token, treasury, path].join(':').toLowerCase()
  if (inFlight.has(key)) throw issue('managed-busy', 'This channel is already being registered.')
  inFlight.add(key)
  try {
    await checkMarket(market)
    const current = prepareRegistration(input)
    if (JSON.stringify(current.body) !== JSON.stringify(request.body) ||
        address !== input.snapshot.address || received !== input.snapshot.received) throw invalid()
    return await sendOnce(request, market, { address, path, received })
  } finally {
    inFlight.delete(key)
  }
}
