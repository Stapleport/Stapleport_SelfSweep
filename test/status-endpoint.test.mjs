import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';

const INTERNAL = 'unit-internal-token';
const STATUS = 'unit-status-token';

const statusReq = (headers = {}, method = 'GET') =>
  new Request('https://selfsweep.internal/status', { method, headers });
const tickPost = () =>
  new Request('https://selfsweep.internal/internal/tick', { method: 'POST', headers: { 'x-internal-token': INTERNAL } });
const tickGet = () =>
  new Request('https://selfsweep.internal/internal/tick', { method: 'GET', headers: { 'x-internal-token': INTERNAL } });

test('status 口：未设 STATUS_TOKEN → 404（路由隐藏）', async () => {
  const res = await worker.fetch(statusReq({ 'x-status-token': STATUS }), { INTERNAL_TICK_TOKEN: INTERNAL });
  assert.equal(res.status, 404);
});

test('status 口：设了 STATUS_TOKEN 但缺/错头 → 404（只对正确 token 作答）', async () => {
  const env = { STATUS_TOKEN: STATUS, INTERNAL_TICK_TOKEN: INTERNAL };
  assert.equal((await worker.fetch(statusReq(), env)).status, 404);
  assert.equal((await worker.fetch(statusReq({ 'x-status-token': 'wrong' }), env)).status, 404);
});

test('status 口：非 GET → 404', async () => {
  const env = { STATUS_TOKEN: STATUS, INTERNAL_TICK_TOKEN: INTERNAL };
  assert.equal((await worker.fetch(statusReq({ 'x-status-token': STATUS }, 'POST'), env)).status, 404);
});

const ORIGIN = 'https://status.example.pages.dev';
const corsStatusReq = (headers = {}, method = 'GET') =>
  statusReq({ origin: ORIGIN, ...headers }, method);

test('status 口：OPTIONS 预检 → 204，三个 CORS 头齐全且含 x-status-token（不查令牌）', async () => {
  for (const env of [{}, { STATUS_TOKEN: STATUS }]) {
    const res = await worker.fetch(corsStatusReq({}, 'OPTIONS'), env);
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
    assert.equal(res.headers.get('access-control-allow-methods'), 'GET, OPTIONS');
    const allow = (res.headers.get('access-control-allow-headers') ?? '').toLowerCase();
    assert.match(allow, /x-status-token/);
    assert.match(allow, /content-type/);
    assert.equal(res.headers.get('vary'), 'Origin');
  }
});

test('status 口：GET 200 带 Allow-Origin 反射请求 Origin', async () => {
  const env = { STATUS_TOKEN: STATUS, INTERNAL_TICK_TOKEN: INTERNAL };
  const res = await worker.fetch(corsStatusReq({ 'x-status-token': STATUS }), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal((await res.json()).ok, true);
});

test('status 口：GET 缺/错令牌仍 404，且同样带 Allow-Origin', async () => {
  const env = { STATUS_TOKEN: STATUS, INTERNAL_TICK_TOKEN: INTERNAL };
  for (const h of [{}, { 'x-status-token': 'wrong' }]) {
    const res = await worker.fetch(corsStatusReq(h), env);
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
  }
  const unset = await worker.fetch(corsStatusReq({ 'x-status-token': STATUS }), { INTERNAL_TICK_TOKEN: INTERNAL });
  assert.equal(unset.status, 404);
  assert.equal(unset.headers.get('access-control-allow-origin'), ORIGIN);
});

test('status 口：无 Origin 头的请求不带 CORS 头', async () => {
  const env = { STATUS_TOKEN: STATUS, INTERNAL_TICK_TOKEN: INTERNAL };
  const res = await worker.fetch(statusReq({ 'x-status-token': STATUS }), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('status 口：正确 token → 200，返回与 GET /internal/tick 同一份 last_run 摘要', async () => {
  const env = { STATUS_TOKEN: STATUS, INTERNAL_TICK_TOKEN: INTERNAL };
  const t = await worker.fetch(tickPost(), env);
  assert.equal(t.status, 200);

  const res = await worker.fetch(statusReq({ 'x-status-token': STATUS }), env);
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.ok, true);
  const lr = j.last_run;
  assert.ok(lr && Number.isFinite(lr.at) && lr.at > 0, `last_run 缺时间：${JSON.stringify(j)}`);
  assert.equal(typeof lr.executed, 'boolean');
  assert.equal(typeof lr.result, 'string');
  assert.equal(typeof lr.thresholdReached, 'boolean');
  assert.ok(Array.isArray(lr.sweeps), `sweeps 非数组：${JSON.stringify(lr)}`);
  assert.equal(typeof lr.tokens, 'object');
  assert.ok(Array.isArray(lr.chains), `chains 非数组：${JSON.stringify(lr)}`);

  const tickRes = await worker.fetch(tickGet(), env);
  const tj = await tickRes.json();
  assert.deepEqual(tj, j, 'status 与 GET /internal/tick 返回体不一致');
});
