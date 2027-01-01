import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { resetWorkerStateForTest } from '../src/worker.js';

const TOKEN = 'unit-tick-token';
const req = (path, { method = 'POST', token = TOKEN } = {}) =>
  new Request(`https://selfsweep.internal${path}`, { method, headers: token === null ? {} : { 'x-internal-token': token } });

beforeEach(resetWorkerStateForTest);

test('tick 口：正确 token POST=200+执行摘要（空 env=未配 TREASURY 空转轮）', async () => {
  const res = await worker.fetch(req('/internal/tick'), { INTERNAL_TICK_TOKEN: TOKEN });
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.ok, true);
  assert.ok(Number.isFinite(j.at) && j.at > 0, `摘要缺时间戳：${JSON.stringify(j)}`);
  assert.equal(j.executed, true);
});

test('tick rejects zero or incorrectly checksummed wallet addresses before any RPC', async (t) => {
  const guard = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected RPC'));
  const good = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
  for (const DRY_RUN of ['true', 'false']) {
    for (const bad of ['0x' + '00'.repeat(20), good.replace('C5', 'c5')]) {
      for (const [key, reason] of [['TREASURY', 'treasury_missing'], ['EXECUTOR_ADDRESS', 'executor_address_invalid']]) {
        resetWorkerStateForTest();
        const env = { INTERNAL_TICK_TOKEN: TOKEN, TREASURY: good, EXECUTOR_ADDRESS: good, DRY_RUN, [key]: bad };
        const res = await worker.fetch(req('/internal/tick'), env);
        const body = await res.json();
        assert.equal(body.result, 'not_configured');
        assert.equal(body.reason, reason);
        assert.deepEqual(body.sweeps, []);
      }
    }
  }
  assert.equal(guard.mock.callCount(), 0);
});

test('tick 口：锁回落轮 executed=false+reason=tick_locked（55s 默认锁窗内连点）', async () => {
  const env = { INTERNAL_TICK_TOKEN: TOKEN };
  const first = await worker.fetch(req('/internal/tick'), env);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).executed, true);
  const res = await worker.fetch(req('/internal/tick'), env);
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.executed, false);
  assert.equal(j.reason, 'tick_locked');
});

test('tick 口：错 token=401（含 env 未配 INTERNAL_TICK_TOKEN、空白与 <SET_ME> 的 fail-closed）', async () => {
  const wrong = await worker.fetch(req('/internal/tick', { token: 'wrong' }), { INTERNAL_TICK_TOKEN: TOKEN });
  assert.equal(wrong.status, 401);
  const unset = await worker.fetch(req('/internal/tick'), {});
  assert.equal(unset.status, 401);
  const none = await worker.fetch(req('/internal/tick', { token: null }), { INTERNAL_TICK_TOKEN: TOKEN });
  assert.equal(none.status, 401);
  assert.equal((await worker.fetch(req('/internal/tick', { token: '' }), { INTERNAL_TICK_TOKEN: '' })).status, 401);
  assert.equal((await worker.fetch(req('/internal/tick', { token: '   ' }), { INTERNAL_TICK_TOKEN: '   ' })).status, 401);
  assert.equal((await worker.fetch(req('/internal/tick', { token: '<SET_ME>' }), { INTERNAL_TICK_TOKEN: '<SET_ME>' })).status, 401);
});

test('tick 口：模板 combined 与 executor 同等拒绝空、<SET_ME> 与错 token', async () => {
  for (const modPath of ['../templates/combined/src/worker.js', '../templates/executor/src/worker.js']) {
    const mod = await import(modPath);
    mod.resetWorkerStateForTest();
    assert.equal((await mod.default.fetch(req('/internal/tick', { token: '<SET_ME>' }), { INTERNAL_TICK_TOKEN: '<SET_ME>' })).status, 401);
    assert.equal((await mod.default.fetch(req('/internal/tick', { token: '   ' }), { INTERNAL_TICK_TOKEN: '   ' })).status, 401);
    assert.equal((await mod.default.fetch(req('/internal/tick', { token: 'wrong' }), { INTERNAL_TICK_TOKEN: TOKEN })).status, 401);
    assert.equal((await mod.default.fetch(req('/internal/tick', { token: TOKEN }), { INTERNAL_TICK_TOKEN: TOKEN })).status, 200);
  }
});

test('tick 口：未知路径与非 GET/POST 方法一律 404（token 对错不影响）', async () => {
  assert.equal((await worker.fetch(req('/internal/other'), { INTERNAL_TICK_TOKEN: TOKEN })).status, 404);
  assert.equal((await worker.fetch(req('/nope', { token: 'wrong' }), { INTERNAL_TICK_TOKEN: TOKEN })).status, 404);
  assert.equal((await worker.fetch(req('/internal/tick', { method: 'DELETE' }), { INTERNAL_TICK_TOKEN: TOKEN })).status, 404);
});

test('tick 口：GET=last_run 只读查询（同 token 门；不触发执行）', async () => {
  const env = { INTERNAL_TICK_TOKEN: TOKEN };
  const read = () => worker.fetch(req('/internal/tick', { method: 'GET' }), env);
  const initial = await read();
  assert.deepEqual(await initial.json(), { ok: true, last_run: null });
  const post = await worker.fetch(req('/internal/tick'), env);
  const { ok, ...lastRun } = await post.json();
  assert.equal(ok, true);
  assert.equal(lastRun.executed, true);
  assert.ok(Number.isFinite(lastRun.at) && lastRun.at > 0);
  const res = await read();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, last_run: lastRun });
  const bad = await worker.fetch(req('/internal/tick', { method: 'GET', token: 'wrong' }), env);
  assert.equal(bad.status, 401);
  assert.deepEqual(await (await read()).json(), { ok: true, last_run: lastRun });
});

test('回归：/health 存活口既有语义零改动（照旧 200 带 service 字段）', async () => {
  const res = await worker.fetch(new Request('https://selfsweep.internal/health'), {});
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.ok, true);
  assert.equal(j.service, 'stapleport-selfsweep');
});
