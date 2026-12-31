import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import connected from '../site/connected.js'
import gateway from '../site/gateway.js'

const host = 'https://self.invalid'
const remote = 'https://lab.invalid:8443'
const prefix = '/api/v1/executor/'
const auth = 'Bearer ssx_' + 'aB_9-'.repeat(8) + '041'
const request = (action = 'status', { base = host, method = 'POST', origin = base, headers, body = '{}' } = {}) => {
  const fields = new Headers({ authorization: auth, 'content-type': 'application/json; charset=utf-8', ...headers })
  if (origin !== null) fields.set('origin', origin)
  return new Request(base + prefix + action, { method, headers: fields, body: method === 'POST' ? body : undefined })
}

function preflight(origin, method = 'POST', names = 'authorization,Content-Type') {
  const headers = new Headers({ 'access-control-request-method': method, 'access-control-request-headers': names })
  if (origin !== null) headers.set('origin', origin)
  return new Request(host + prefix + 'submit', { method: 'OPTIONS', headers })
}

async function check(input, env, status, origin = input.headers.get('origin')) {
  const response = await connected.fetch(input, env)
  assert.equal(response.status, status, input.url)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(response.headers.get('access-control-allow-origin'), origin)
  assert.equal(response.headers.get('access-control-allow-credentials'), null)
  assert.match(response.headers.get('vary'), /Origin/i)
  if (status !== 204) assert.match(response.headers.get('content-type'), /^application\/json/)
  return response
}

async function failure(input, env, status, error, origin) {
  const response = await check(input, env, status, origin)
  assert.deepEqual(await response.json(), { ok: false, error })
}

test('only the separate connected configuration binds to the private Worker, with no secret or scheduler', async () => {
  const config = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'))
  const base = await config('../wrangler.jsonc')
  const privateWorker = await config('../wrangler.sweep.jsonc')
  assert.equal(base.main, 'site/gateway.js')
  assert.equal(base.services, undefined)
  assert.equal(privateWorker.workers_dev, false)
  assert.deepEqual(await config('../wrangler.connected.jsonc'), {
    ...base, name: 'selfsweep-connected', main: 'site/connected.js',
    services: [{ binding: 'SELF_SWEEP', service: privateWorker.name }],
    vars: { CONSOLE_ORIGIN: '' },
  })
  assert.equal((await gateway.fetch(request())).status, 404)
})

test('only the three exact routes reach the service and the public gateway keeps its read-only behavior', async t => {
  const fetch = t.mock.fn()
  const env = { SELF_SWEEP: { fetch }, CONSOLE_ORIGIN: remote }
  for (const path of ['/internal/tick', '/internal/executor/status', '/api/v1/executor', prefix + 'status/',
    prefix + 'Status', prefix + 'tick', prefix + 'submit/extra', prefix + 'preview%2Fsubmit']) {
    const response = await connected.fetch(new Request(host + path, { method: 'POST' }), env)
    assert.equal(response.status, 404)
  }
  const info = new Request(host + '/api/v1/network')
  const original = await gateway.fetch(info)
  const forwarded = await connected.fetch(info, env)
  assert.deepEqual(await forwarded.json(), await original.json())
  assert.equal(forwarded.headers.get('access-control-allow-origin'), null)
  const read = new Request(host + '/rpc', { method: 'POST', headers: { origin: remote } })
  assert.equal((await connected.fetch(read, env)).status, 403)
  assert.equal(fetch.mock.callCount(), 0)
})

test('cross-origin preflight accepts only the configured source, POST, and the two request headers', async t => {
  const fetch = t.mock.fn()
  const env = { SELF_SWEEP: { fetch }, CONSOLE_ORIGIN: remote }
  const response = await check(preflight(remote), env, 204)
  assert.equal(response.headers.get('access-control-allow-methods'), 'POST')
  assert.equal(response.headers.get('access-control-allow-headers'), 'Authorization, Content-Type')
  assert.equal(await response.text(), '')
  await check(preflight(host), {}, 204)
  await failure(preflight(remote), { SELF_SWEEP: { fetch } }, 403, 'origin-mismatch', null)
  await failure(preflight('null'), env, 403, 'origin-mismatch', null)
  await failure(preflight(null), env, 403, 'preflight-denied')
  await failure(preflight(remote, 'DELETE'), env, 403, 'preflight-denied')
  await failure(preflight(remote, 'POST', 'Authorization, X-Forwarded-For'), env, 403, 'preflight-denied')
  assert.equal(fetch.mock.callCount(), 0)
})

test('neither malformed configuration nor a lookalike Origin enables cross-origin access', async t => {
  const fetch = t.mock.fn()
  const env = { SELF_SWEEP: { fetch }, CONSOLE_ORIGIN: remote }
  for (const origin of ['https://lab.invalid', 'https://lab.invalid.evil:8443', 'https://wrong.invalid', 'null', '',
    remote + '/', remote + '?', 'http://localhost:8080', 'http://127.0.0.1:8080']) {
    await failure(request('submit', { origin }), env, 403, 'origin-mismatch', null)
  }
  for (const origin of ['*', 'null', '', remote + '/', remote + '/path', remote + ',https://wrong.invalid',
    'https://user@lab.invalid:8443', 'http://lab.invalid', 'http://localhost.evil', 'http://127.0.0.2', 'data:,']) {
    await failure(request('preview', { origin }), { ...env, CONSOLE_ORIGIN: origin }, 403, 'origin-mismatch', null)
  }
  await failure(request('status', { base: 'http://self.invalid' }), env, 403, 'origin-mismatch', null)
  assert.equal(fetch.mock.callCount(), 0)
})

test('omitting Origin still requires an exact bearer format, JSON and a binding', async t => {
  const fetch = t.mock.fn()
  const env = { SELF_SWEEP: { fetch } }
  for (const authorization of ['', auth + 'x', auth.slice(0, -1), auth.slice(0, -1) + '=', auth.replace('ssx_', ''),
    auth.replace('Bearer ', 'Basic '), auth + ', ' + auth]) {
    await failure(request('status', { origin: null, headers: { authorization } }), env, 401, 'unauthorized')
  }
  await failure(new Request(host + prefix + 'status', { method: 'POST' }), env, 401, 'unauthorized')
  for (const headers of [{ 'content-type': 'text/plain' }, { 'content-type': 'application/json; charset=utf-16' },
    { 'content-encoding': 'gzip' }]) {
    await failure(request('status', { headers }), env, 415, 'expected-json')
  }
  await failure(request('submit?url=https://other.invalid'), env, 400, 'no-query-parameters')
  const response = await check(request('status', { method: 'GET' }), env, 405)
  assert.equal(response.headers.get('allow'), 'POST, OPTIONS')
  await failure(request(), {}, 503, 'executor-not-configured')
  assert.equal(fetch.mock.callCount(), 0)
})

test('the request limit counts streamed UTF-8 bytes and rejects malformed or non-object JSON before forwarding', async t => {
  const fetch = t.mock.fn()
  const env = { SELF_SWEEP: { fetch } }
  for (const body of ['', '{', 'true', '[]', 'null', Uint8Array.of(123, 34, 255, 34, 58, 48, 125)]) {
    await failure(request('status', { body }), env, 400, 'invalid-json')
  }
  await failure(request('preview', { headers: { 'content-length': '2049' } }), env, 413, 'body-too-large')
  await failure(request('submit', { body: JSON.stringify({ id: '支'.repeat(681) }) }), env, 413, 'body-too-large')
  assert.equal(fetch.mock.callCount(), 0)
})

const hash = '0x' + 'ab'.repeat(32)
const account = '0x' + 'cd'.repeat(20)
const input = { chainId: 78756, hub: account, token: account, treasury: account, path: hash, gasMode: 'manual', mode: 'lean' }
const state = {
  ok: true, ...input, account, decimals: 18, dryRun: false, registered: true, authorized: true, scheduled: false,
  gasBalance: '50000000', threshold: '1', maxAdvanceWei: '0', maxShareBps: 0,
}

test('POSTs use only the binding, a fixed internal URL, JSON and the token, with fresh response headers', async t => {
  const globalFetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error() })
  for (const action of ['status', 'preview', 'submit']) {
    const plan = { planId: hash, validUntil: 1900000000, deadline: '1900000000' }
    const args = action === 'submit' ? { ...input, ...plan } : input
    const success = {
      status: state,
      preview: {
        ...state, ...plan, gas: '98000', balance: '900719925474099301', net: '900719925474099301',
        address: account, nonce: '0', paid: '0', fee: '0', gasPrice: '77', gasAdvance: '0', minPayout: '0',
        maxTokenIn: '0', minOut: '0', logic: account, logAddress: null,
      },
      submit: { ok: true, hash },
    }[action]
    const fetch = t.mock.fn(async () => Response.json(success, { headers: {
      'access-control-allow-origin': '*', 'set-cookie': 'session=hidden', 'cache-control': 'public', 'x-internal': 'hidden',
    } }))
    const env = { SELF_SWEEP: { fetch }, CONSOLE_ORIGIN: remote }
    const origin = { status: null, preview: host, submit: remote }[action]
    const body = JSON.stringify(args)
    const response = await check(request(action, {
      origin, body: body.padEnd(2048), headers: { cookie: 'test=value', 'x-internal-token': 'hidden', referer: remote },
    }), env, 200)
    assert.equal(fetch.mock.callCount(), 1)
    const [internal] = fetch.mock.calls[0].arguments
    assert.equal(internal.url, 'https://collect-sweep-private.invalid/internal/executor/' + action)
    assert.equal(internal.method, 'POST')
    assert.equal(internal.redirect, 'manual')
    assert.deepEqual(Object.fromEntries(internal.headers), { authorization: auth, 'content-type': 'application/json' })
    assert.deepEqual(await internal.json(), args)
    assert.equal(response.headers.get('x-internal'), null)
    assert.equal(response.headers.get('set-cookie'), null)
    assert.deepEqual(await response.json(), success)
  }
  assert.equal(globalFetch.mock.callCount(), 0)
})

test('loopback HTTP works only for local development and a matching explicit origin', async t => {
  const fetch = t.mock.fn(async () => Response.json(state))
  const env = { SELF_SWEEP: { fetch }, CONSOLE_ORIGIN: 'http://localhost:8788' }
  for (const base of ['http://127.0.0.1:8787', 'http://localhost:8787']) {
    await check(request('status', { base }), env, 200)
    await check(request('status', { base, origin: env.CONSOLE_ORIGIN }), env, 200)
    await failure(request('status', { base, origin: 'http://localhost:8789' }), env, 403, 'origin-mismatch', null)
  }
  assert.equal(fetch.mock.callCount(), 4)
})

test('the private Worker determines authorization and business errors, without forwarding its diagnostics', async t => {
  for (const [status, error] of [[401, 'unauthorized'], [403, 'not_allowed'], [409, 'plan_expired'], [429, 'busy']]) {
    const fetch = t.mock.fn(async () => Response.json({ ok: false, error, details: auth }, { status }))
    const env = { SELF_SWEEP: { fetch }, CONSOLE_ORIGIN: remote }
    await failure(request('submit', { origin: remote }), env, status, error)
    assert.equal(fetch.mock.callCount(), 1)
  }
})

test('the response limit is 16 KiB, including the declared length and the actual UTF-8 body', async () => {
  const json = JSON.stringify(state)
  const answer = (body, headers) => ({ SELF_SWEEP: { fetch: async () => new Response(body, {
    headers: { 'content-type': 'application/json', ...headers },
  }) } })
  const response = await check(request(), answer(json.padEnd(16384)), 200)
  assert.deepEqual(await response.json(), state)
  for (const env of [answer(json, { 'content-length': '16385' }), answer(json.padEnd(16385)), answer(JSON.stringify({
    ...state, extra: '支'.repeat(5500),
  }))]) {
    await failure(request('preview'), env, 502, 'executor-unavailable')
  }
})

test('invalid, redirected and failed upstream responses never echo internals or retry an uncertain submission', async t => {
  const failures = [
    async () => { throw new Error(auth) },
    async () => Response.redirect('https://other.invalid/', 307),
    async () => new Response('{"ok":true}'),
    async () => new Response(auth, { headers: { 'content-type': 'application/json' } }),
    async () => Response.json({ ok: false, error: 'bad_token' }),
    async () => Response.json({ ok: true }, { status: 500 }),
    async () => Response.json({ ok: false, error: auth }, { status: 401 }),
    async () => Response.json({ ok: false, error: 'a'.repeat(64) }, { status: 409 }),
    async () => Response.json({ error: 'bad_token' }, { status: 401 }),
    async () => Response.json(null),
  ]
  for (const action of ['status', 'preview', 'submit']) {
    for (const mock of failures) {
      const fetch = t.mock.fn(mock)
      await failure(request(action), { SELF_SWEEP: { fetch } }, 502, action === 'submit' ? 'executor-unknown' : 'executor-unavailable')
      assert.equal(fetch.mock.callCount(), 1)
    }
  }
  for (const data of [{ ok: true }, { ok: true, hash: '0x1234' }, { ok: true, hash: [hash] },
    { ok: true, hash: '0x' + '00'.repeat(32) }, { ok: true, hash, error: 'rpc_failed' }]) {
    const fetch = t.mock.fn(async () => Response.json(data))
    await failure(request('submit'), { SELF_SWEEP: { fetch } }, 502, 'executor-unknown')
    assert.equal(fetch.mock.callCount(), 1)
  }
  for (const details of [{ secret: 'hidden' }, { SWEEP_PRIVATE_KEY: 'hidden' }, { networks: [] }, { account: auth },
    { account: { privateKey: 'hidden' } }, { error: 'ignored' }]) {
    const fetch = async () => Response.json({ ...state, ...details })
    await failure(request(), { SELF_SWEEP: { fetch } }, 502, 'executor-unavailable')
  }
})
