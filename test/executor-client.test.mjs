import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Script } from 'node:vm'
import { executorBase, executorRequest } from '../site/executor-client.js'

const transport = new Script(readFileSync(new URL('../site/executor-transport.js', import.meta.url), 'utf8'))
const base = 'https://executor.invalid/project'
const token = 'ssx_' + 'x'.repeat(41) + '_-'
const sample = {
  chainId: 78756, hub: '0x' + '1'.repeat(40), token: '0x' + '0'.repeat(40),
  treasury: '0x' + '2'.repeat(40), path: '0x' + 'a'.repeat(64), gasMode: 'manual', mode: 'normal',
}
const plan = { planId: '0x' + 'b'.repeat(64), validUntil: 2000000000, deadline: '1999999999' }
const hash = '0x' + 'c'.repeat(64)
const input = (action = 'status', body = action === 'submit' ? { ...sample, ...plan } : sample) =>
  ({ base, token, action, body })
const denied = (promise, code) => assert.rejects(promise, { code, message: code })
const headers = { 'content-type': 'application/json; charset=utf-8' }

function offline(t, respond = () => Response.json({ ok: true })) {
  const workers = []
  const fetch = t.mock.fn(respond)
  const timeout = t.mock.fn(() => new AbortController().signal)
  const pageFetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected page request') })
  class LocalWorker {
    terminated = 0
    sent = []
    constructor(path, options) {
      workers.push(this)
      this.path = path
      this.options = options
      const self = {
        postMessage: data => this.onmessage({ data: structuredClone(data) }),
        addEventListener: (type, receive, options) => {
          this.type = type
          this.receive = receive
          this.once = options.once
        },
      }
      transport.runInNewContext({ self, fetch, URL, TextEncoder, TextDecoder, AbortSignal: { timeout } })
    }
    postMessage(data) {
      this.sent.push(structuredClone(data))
      this.receive({ data: structuredClone(data) })
    }
    terminate() {
      this.terminated++
    }
  }
  t.after(() => {
    assert.equal(pageFetch.mock.callCount(), 0)
    for (const worker of workers) {
      assert.equal(worker.terminated, 1)
      assert.equal(worker.sent.length, 1)
      assert.equal(worker.type, 'message')
      assert.equal(worker.once, true)
    }
  })
  return { workers, fetch, timeout, LocalWorker, run: request => executorRequest(request, () => new LocalWorker()) }
}

test('canonicalizes absolute HTTPS bases and permits HTTP only for literal local development hosts', () => {
  assert.equal(executorBase(' HTTPS://EXECUTOR.INVALID:443/project/// '), base)
  assert.equal(executorBase('https://executor.invalid/'), 'https://executor.invalid')
  assert.equal(executorBase('https://executor.invalid:9443/one/two/'), 'https://executor.invalid:9443/one/two')
  assert.equal(executorBase('http://localhost:8787/prefix/'), 'http://localhost:8787/prefix')
  assert.equal(executorBase('http://127.0.0.1/'), 'http://127.0.0.1')
  for (const value of [
    null, '', new URL(base), '//executor.invalid', 'https:executor.invalid', 'https:///executor.invalid',
    'http://executor.invalid', 'http://localhost.invalid', 'http://127.1', 'http://[::1]', 'file:///tmp/run',
    'https://user:pass@executor.invalid', 'https://@executor.invalid', 'https://user@executor.invalid',
    'https://executor.invalid\\@other.invalid', base + '?', base + '#', base + '?token=' + token, base + '#debug',
    base + '/\nfoo', base + '/' + token, base + '/%73' + token.slice(1), base + '/0x' + '1'.repeat(64),
  ]) assert.throws(() => executorBase(value), { code: 'executor-url', message: 'executor-url' })
})

test('each request uses a dedicated module Worker and exactly one authenticated POST', async t => {
  const { workers, fetch, timeout, LocalWorker } = offline(t, url => Response.json({ ok: true, action: url.split('/').at(-1), hash }))
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: LocalWorker })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'Worker', original)
    else delete globalThis.Worker
  })
  const requests = [
    input(), { ...input('preview', { ...sample, gasMode: 'auto', mode: 'lean' }), base: 'http://localhost:8787' },
    { ...input('submit'), base: 'http://127.0.0.1:8788/prefix/' },
  ]
  const results = await Promise.all(requests.map(request => executorRequest(request)))
  assert.equal(workers.length, 3)
  assert.equal(fetch.mock.callCount(), 3)
  for (const [index, request] of requests.entries()) {
    const { action, body } = request
    assert.deepEqual(results[index], action === 'submit' ? { ok: true, hash } : { ok: true, action, hash })
    assert.equal(workers[index].path, '/executor-transport.js')
    assert.deepEqual(workers[index].options, { type: 'module' })
    const [url, init] = fetch.mock.calls[index].arguments
    assert.equal(url, executorBase(request.base) + '/api/v1/executor/' + action)
    assert.equal(init.method, 'POST')
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.referrerPolicy, 'no-referrer')
    assert.equal(init.mode, 'cors')
    assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
      authorization: 'Bearer ' + token, 'content-type': 'application/json',
    })
    assert.equal(init.signal, timeout.mock.calls[index].result)
    assert.equal(timeout.mock.calls[index].arguments[0], action === 'submit' ? 60000 : 30000)
    assert.deepEqual(JSON.parse(init.body), body)
    assert.equal(init.body.includes(token), false)
  }
})

test('control token mistakes, unsupported actions, accessors and extra fields fail before dispatch', async t => {
  const { run, workers } = offline(t)
  for (const value of [null, undefined, '', {}, '0x' + 'a'.repeat(64), 'a'.repeat(64),
    token.slice(1), token.slice(0, -1), token + 'a', token + '\n', 'Bearer ' + token, ' ' + token]) {
    await denied(run({ ...input(), token: value }), 'executor-token')
  }
  await denied(run({ ...input(), base: base + '?secret' }), 'executor-url')
  for (const action of ['tick', 'status/', 'constructor', '../submit', null, 1]) {
    await denied(run(input(action)), 'executor-request')
  }
  let accessed = false
  const getter = { ...sample, get hub() { accessed = true; return sample.hub } }
  for (const body of [null, [], new Date(), Object.create(sample), getter, { ...sample, [Symbol()]: true },
    { ...sample, privateKey: 'secret' }, { ...sample, ...plan }, { ...sample, chainId: 0 }, { ...sample, path: token },
    { ...sample, treasury: { toJSON() { accessed = true } } }]) {
    await denied(run(input('preview', body)), 'executor-request')
  }
  await denied(run(input('submit', sample)), 'executor-request')
  await denied(run({ ...input(), rpc: base }), 'executor-request')
  assert.equal(accessed, false)
  assert.equal(workers.length, 0)
})

test('the transport checks addresses, hashes, modes and submission fields before any network call', async t => {
  const { run, fetch } = offline(t)
  for (const change of [
    { hub: sample.token }, { treasury: sample.token }, { token: '0x1' }, { path: '0x123' },
    { gasMode: 'anything' }, { mode: 'other' }, { planId: 'plan' }, { deadline: '1.2' },
    { deadline: '01' }, { deadline: '1234567890123' },
  ]) await denied(run(input('submit', { ...sample, ...plan, ...change })), 'executor-request')
  assert.equal(fetch.mock.callCount(), 0)
})

test('request bodies have a 2048 byte ceiling including JSON syntax and UTF-8 encoding', async t => {
  const { run, workers, fetch } = offline(t)
  const body = { ...sample, ...plan, deadline: '' }
  body.deadline = '1'.repeat(2048 - Buffer.byteLength(JSON.stringify(body)))
  await denied(run(input('submit', body)), 'executor-request')
  assert.equal(Buffer.byteLength(workers[0].sent[0].body), 2048)
  for (const deadline of [body.deadline + '1', '界'.repeat(700)]) {
    await denied(run(input('submit', { ...body, deadline })), 'executor-request')
  }
  assert.equal(workers.length, 1)
  assert.equal(fetch.mock.callCount(), 0)
})

test('streams UTF-8 through 16 KiB and cancels oversized or malformed responses', async t => {
  const payload = { ok: true, note: '测' }
  payload.note += 'x'.repeat(16384 - Buffer.byteLength(JSON.stringify(payload)))
  const bytes = Buffer.from(JSON.stringify(payload))
  const boundary = bytes.indexOf('测') + 1
  let cancelled = 0
  function stream(chunks, length) {
    return new Response(new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk)
        if (!length) controller.close()
      },
      cancel() { cancelled++ },
    }), { headers: length ? { ...headers, 'content-length': length } : headers })
  }
  const queue = [
    stream([bytes.subarray(0, boundary), bytes.subarray(boundary)]),
    stream([bytes], '16385'), stream([bytes], 'unknown'), stream([bytes, Buffer.from(' ')], '4'),
    stream([new Uint8Array([0xff])], '1'),
  ]
  const { run } = offline(t, () => queue.shift())
  assert.deepEqual(await run(input()), payload)
  for (let i = 0; i < 4; i++) await denied(run(input()), 'executor-unavailable')
  assert.equal(cancelled, 4)
})

test('preserves only recognized gateway codes and bounded snake_case application errors', async t => {
  let code
  const { run } = offline(t, () => Response.json({ ok: false, error: code, details: 'not for display' }, { status: 403 }))
  for (code of ['unauthorized', 'preflight-denied', 'executor-not-configured', 'executor-unknown', 'plan_expired', 'gas_too_high']) {
    await denied(run(input('submit')), code)
  }
  for (code of [null, false, ['invalid'], 'raw error', 'a'.repeat(65), 'b'.repeat(64), 'Bad-Token',
    'untrusted-text', token, 'ssx_partial', 'a__b']) {
    await denied(run(input()), 'executor-unavailable')
  }
})

test('malformed or ambiguous replies never imply a failed submission or trigger a retry', async t => {
  const replies = [
    () => { throw new Error(token) }, () => new Response('{}'), () => new Response(null, { status: 204 }),
    () => new Response('{', { headers }), () => Response.json(null), () => Response.json([]),
    () => Response.json({ ok: 'true' }), () => Response.json({ ok: true }, { status: 503 }),
    () => Response.json({ ok: true, error: 'failed' }), () => Response.json({ ok: true, nested: { leaked: token } }),
    () => Response.json({ ok: true, privateKey: 'value' }), () => Response.json({ ok: true, rpcUrl: base }),
    () => Response.json({ ok: false, error: 'redirected' }, { status: 302 }),
    () => new Response('{"ok":true,"__proto__":{"unexpected":true}}', { headers }),
    () => new Response('{"ok":true,"balance":1e999}', { headers }),
  ]
  let reply
  const { run, fetch } = offline(t, () => reply())
  for (reply of replies) {
    await denied(run(input('preview')), 'executor-unavailable')
    await denied(run(input('submit')), 'executor-unknown')
  }
  assert.equal(fetch.mock.callCount(), 2 * replies.length)
})

test('only a valid transaction hash acknowledges a submission', async t => {
  let value
  const { run } = offline(t, () => Response.json({ ok: true, hash: value }))
  for (value of [null, undefined, {}, '0x00', hash.slice(2), hash + 'f']) {
    await denied(run(input('submit')), 'executor-unknown')
  }
})

test('worker initialization, message and crash failures are sanitized and workers reclaimed', async () => {
  await denied(executorRequest(input('submit'), () => { throw new Error(token) }), 'executor-unavailable')
  for (const event of ['postMessage', 'onmessageerror', 'onerror']) {
    let terminated = 0
    const worker = {
      postMessage() {
        if (event === 'postMessage') throw new Error(token)
        this[event]({ message: token, preventDefault() {} })
      },
      terminate() { terminated++ },
    }
    await denied(executorRequest(input('submit'), () => worker), event === 'postMessage' ? 'executor-unavailable' : 'executor-unknown')
    assert.equal(terminated, 1)
  }
})

test('an unresponsive worker is terminated at the deadline without replay', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { run, workers, fetch } = offline(t, () => new Promise(() => {}))
  for (const action of ['status', 'preview', 'submit']) {
    const request = run(input(action))
    t.mock.timers.tick((action === 'submit' ? 60000 : 30000) - 1)
    await Promise.resolve()
    assert.equal(workers.at(-1).terminated, 0)
    t.mock.timers.tick(1)
    await denied(request, action === 'submit' ? 'executor-unknown' : 'executor-unavailable')
    assert.equal(workers.at(-1).terminated, 1)
  }
  assert.equal(fetch.mock.callCount(), 3)
})
