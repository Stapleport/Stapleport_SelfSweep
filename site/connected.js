import gateway from './gateway.js'
import { readJson } from './read-rpc.js'

const route = /^\/api\/v1\/executor\/(status|preview|submit)$/
const requestLimit = 2 * 1024
const responseLimit = 16 * 1024
const publicKeys = new Set([
  'ok', 'chainId', 'hub', 'token', 'treasury', 'path', 'account', 'decimals', 'mode', 'gasMode', 'dryRun',
  'scheduled', 'registered', 'authorized', 'gasBalance', 'threshold', 'maxAdvanceWei', 'maxShareBps',
  'address', 'nonce', 'balance', 'paid', 'fee', 'net', 'gas', 'gasPrice', 'gasAdvance', 'minPayout',
  'maxTokenIn', 'minOut', 'deadline', 'logic', 'logAddress', 'router', 'pair', 'gasReserveX', 'extraWei', 'pendingTx', 'pendingStatus', 'validUntil', 'planId',
])
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const json = message => /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(message.headers.get('content-type') ?? '')
  && !message.headers.has('content-encoding')

function validOrigin(value) {
  try {
    const url = new URL(value)
    if (url.origin !== value || value.includes(',')) return false
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
  } catch {
    return false
  }
}

function preflightAllowed(headers) {
  if (headers.get('access-control-request-method') !== 'POST') return false
  const names = headers.get('access-control-request-headers')
  return names === null || names.toLowerCase().split(',').every(name => ['authorization', 'content-type'].includes(name.trim()))
}

function publicField([key, value]) {
  return publicKeys.has(key) && (value === null || typeof value === 'boolean' || Number.isSafeInteger(value)
    || (typeof value === 'string' && !/ssx_[A-Za-z0-9_-]{43}/.test(value)))
}

function encode(data, limit) {
  const bytes = new TextEncoder().encode(JSON.stringify(data))
  return bytes.byteLength <= limit ? bytes : null
}

async function relay(request, env, url, action) {
  const origin = request.headers.get('origin')
  const headers = new Headers({
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    vary: 'Origin',
  })
  const fail = (status, error) => Response.json({ ok: false, error }, { status, headers })
  if (!validOrigin(url.origin)) return fail(403, 'origin-mismatch')
  if (origin !== null) {
    if (!validOrigin(origin) || (origin !== url.origin && origin !== env?.CONSOLE_ORIGIN)) return fail(403, 'origin-mismatch')
    headers.set('access-control-allow-origin', origin)
  }
  if (url.search) return fail(400, 'no-query-parameters')
  if (request.method === 'OPTIONS') {
    headers.set('vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers')
    if (!origin || !preflightAllowed(request.headers)) return fail(403, 'preflight-denied')
    headers.set('access-control-allow-methods', 'POST')
    headers.set('access-control-allow-headers', 'Authorization, Content-Type')
    return new Response(null, { status: 204, headers })
  }
  if (request.method !== 'POST') {
    headers.set('allow', 'POST, OPTIONS')
    return fail(405, 'method-not-allowed')
  }
  const authorization = request.headers.get('authorization')
  if (!/^Bearer ssx_[A-Za-z0-9_-]{43}$/.test(authorization)) return fail(401, 'unauthorized')
  if (!json(request)) return fail(415, 'expected-json')
  let body
  try {
    const data = await readJson(request, requestLimit)
    if (!record(data)) return fail(400, 'invalid-json')
    body = encode(data, requestLimit)
    if (!body) return fail(413, 'body-too-large')
  } catch (error) {
    return error?.code === 'body-too-large' ? fail(413, 'body-too-large') : fail(400, 'invalid-json')
  }
  if (typeof env?.SELF_SWEEP?.fetch !== 'function') return fail(503, 'executor-not-configured')
  const unavailable = () => fail(502, action === 'submit' ? 'executor-unknown' : 'executor-unavailable')
  try {
    const upstream = await env.SELF_SWEEP.fetch(new Request('https://collect-sweep-private.invalid/internal/executor/' + action, {
      method: 'POST', redirect: 'manual', headers: { authorization, 'content-type': 'application/json' }, body,
    }))
    if (upstream.redirected || (upstream.status >= 300 && upstream.status < 400) || !json(upstream)) {
      upstream.body?.cancel().catch(() => {})
      return unavailable()
    }
    const data = await readJson(upstream, responseLimit)
    if (!record(data) || data.ok !== upstream.ok) return unavailable()
    if (!data.ok) {
      if (typeof data.error !== 'string' || data.error.length > 64 || !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(data.error)
        || data.error.includes('ssx_') || /^[a-f0-9]{64}$/.test(data.error)) return unavailable()
      return fail(upstream.status, data.error)
    }
    if (action === 'submit') {
      if (Object.hasOwn(data, 'error') || typeof data.hash !== 'string' ||
        !/^0x[0-9a-fA-F]{64}$/.test(data.hash) || BigInt(data.hash) === 0n) return unavailable()
      return Response.json({ ok: true, hash: data.hash }, { status: upstream.status, headers })
    }
    if (!Object.entries(data).every(publicField)) return unavailable()
    const payload = encode(data, responseLimit)
    if (!payload) return unavailable()
    headers.set('content-type', 'application/json; charset=utf-8')
    return new Response(payload, { status: upstream.status, headers })
  } catch {
    return unavailable()
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const match = route.exec(url.pathname)
    return match ? relay(request, env, url, match[1]) : gateway.fetch(request, env)
  },
}
