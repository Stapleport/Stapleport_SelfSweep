import { createReader } from './chain-read.js'
import { availableAssets, markets, testnet } from './networks.js'
import { readJson, readRpc } from './read-rpc.js'

const routes = new Map(availableAssets.map(m => [m.readRpc, m]))
routes.set('/rpc/' + testnet.chainId, testnet)
const channel = '/api/v1/channel'
const logs = '/api/v1/logs'
const strings = (_, value) => typeof value === 'bigint' ? String(value) : value

function reply(status, data, headers) {
  return new Response(JSON.stringify({ ok: status === 200, ...data }, strings), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
  })
}

function only(body, keys) {
  return body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).every(key => keys.includes(key))
}

function resolveUpstream(network, env) {
  const override = env?.['RPC_URL_' + network.chainId]
  if (override === undefined) return network
  const url = new URL(override)
  if (typeof override !== 'string' || url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('Invalid RPC endpoint.')
  }
  return { ...network, rpc: url.href }
}

async function handle(request, env) {
  const { pathname, origin, search } = new URL(request.url)
  if (search) return reply(400, { error: 'no-query-parameters' })
  if (pathname === '/api/v1/network') {
    if (request.method !== 'GET') return reply(405, { error: 'method-not-allowed' }, { Allow: 'GET' })
    return reply(200, { ...testnet, networks: markets, assets: availableAssets, channel, logs })
  }
  const upstream = routes.get(pathname)
  if (!upstream && ![channel, logs].includes(pathname)) return reply(404, { error: 'not-found' })
  if (request.method !== 'POST') return reply(405, { error: 'method-not-allowed' }, { Allow: 'POST' })
  const source = request.headers.get('origin')
  if (source && source !== origin) return reply(403, { error: 'origin-mismatch' })
  const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') return reply(415, { error: 'expected-json' })
  if (upstream) return readRpc(request, resolveUpstream(upstream, env))
  const body = await readJson(request, 1024)
  const base = body?.chainId === undefined ? testnet : markets.find(m => m.chainId === body.chainId)
  if (!base) return reply(400, { error: 'unsupported-network' })
  const network = body?.asset === undefined ? base
    : availableAssets.find(m => m.chainId === base.chainId && m.asset === body.asset)
  if (!network) return reply(400, { error: 'unsupported-asset' })
  const { readPath, readTreasuryLogs } = createReader(resolveUpstream(network, env))
  if (pathname === channel) {
    if (!only(body, ['treasury', 'path', 'chainId', 'asset'])) return reply(400, { error: 'expected-treasury-and-path' })
    const snapshot = await readPath(body.treasury, body.path)
    return reply(200, { ...network, ...snapshot, logError: snapshot.logError ? 'logs-unavailable' : null })
  }
  if (!only(body, ['treasury', 'offset', 'chainId', 'asset'])) return reply(400, { error: 'expected-treasury-and-offset' })
  const offset = body.offset === undefined ? 0 : body.offset
  if (!Number.isSafeInteger(offset) || offset < 0) return reply(400, { error: 'invalid-offset' })
  const records = await readTreasuryLogs(body.treasury, { offset: BigInt(offset) })
  if (records.logError) return reply(502, { error: 'logs-unavailable' })
  return reply(200, { ...network, ...records, offset })
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env)
    } catch (error) {
      if (['invalid-path', 'invalid-address', 'invalid-json', 'body-too-large', 'invalid-offset'].includes(error.code)) {
        return reply(error.code === 'body-too-large' ? 413 : 400, { error: error.code })
      }
      return reply(502, { error: 'upstream-unavailable' })
    }
  },
}
