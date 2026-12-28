import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsvList, parseMinSweep, humanToRaw, resolveOrders, loadConfig, isAddress } from '../src/config.js';
import { NATIVE } from '../src/lib/imputations.js';

test('parseCsvList：小写化 + 去空', () => {
  assert.deepEqual(parseCsvList(' A, b ,,0xABC '), ['a', 'b', '0xabc']);
  assert.deepEqual(parseCsvList(''), []);
  assert.deepEqual(parseCsvList(null), []);
});

test('parseMinSweep：native 别名 + 非法回落', () => {
  const m = parseMinSweep('{"native":"0.01","0xAbC0000000000000000000000000000000000001":"100"}');
  assert.equal(m.get(NATIVE), '0.01');
  assert.equal(m.get('0xabc0000000000000000000000000000000000001'), '100');

  for (const bad of ['', 'not json', '{}', '{"native":"-5"}', '{"native":"abc"}']) {
    const fb = parseMinSweep(bad);
    assert.equal(fb.get(NATIVE), '0.01');
  }
  assert.equal(parseMinSweep('{"native":0.5}').get(NATIVE), '0.5');
});

test('humanToRaw：按 decimals 缩位、超位截断', () => {
  assert.equal(humanToRaw('0.01', 18), 10n ** 16n);
  assert.equal(humanToRaw('100', 18), 100n * 10n ** 18n);
  assert.equal(humanToRaw('1.5', 6), 1_500_000n);
  assert.equal(humanToRaw('0.1234567', 6), 123456n);
  assert.equal(humanToRaw('7', 0), 7n);
  assert.throws(() => humanToRaw('-1', 18));
  assert.throws(() => humanToRaw('0x10', 18));
});

test('resolveOrders：显式 csv 优先，号段含端点且有上限', () => {
  const a = resolveOrders({ CHANNEL_ORDERS: 'shop-000001, shop-000002' });
  assert.deepEqual(a.orders, ['shop-000001', 'shop-000002']);

  assert.deepEqual(resolveOrders({ CHANNEL_ORDERS: 'Demo-01, demo-01,Demo-01, ' }).orders, ['Demo-01', 'demo-01']);

  const b = resolveOrders({ CHANNEL_SECRET: 'demo', CHANNEL_FROM: '3', CHANNEL_TO: '5' });
  assert.deepEqual(b.orders, ['demo-000003', 'demo-000004', 'demo-000005']);

  const c = resolveOrders({ CHANNEL_SECRET: 's', CHANNEL_FROM: '1', CHANNEL_TO: '99999' });
  assert.equal(c.orders.length, 200);

  assert.deepEqual(resolveOrders({}).orders, []);
});

test('loadConfig：空串回落 + treasury 归一化', () => {
  const good = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
  const cfg = loadConfig({
    TREASURY: good,
    CHAIN_IDS: '31337, 31339',
    MIN_SWEEP: '{"native":"0.5"}',
    IMPUTATIONS_31337: '0x528749edd316c3734680889982B278A83b07EB29',
    IMPUTATIONS_999: 'not-an-address',
  });
  assert.equal(cfg.treasury, good.toLowerCase());
  assert.deepEqual(cfg.chainIds, ['31337', '31339']);
  assert.equal(cfg.minSweep.get(NATIVE), '0.5');
  assert.equal(cfg.imputations('31337'), '0x528749edd316c3734680889982B278A83b07EB29');
  assert.equal(cfg.imputations('999'), null);
  assert.equal(cfg.bufferX10, 12);
  assert.equal(cfg.dryRun, true);
  assert.equal(loadConfig({ DRY_RUN: 'off' }).dryRun, true);
  assert.equal(loadConfig({ DRY_RUN: 'false' }).dryRun, false);
  assert.equal(cfg.webhookUrl, null);

  assert.equal(loadConfig({ TREASURY: '' }).treasury, null);
  assert.equal(loadConfig({ TREASURY: '0x123' }).treasury, null);
  assert.equal(isAddress(good), true);
});

test('treasury parsing checks the original checksum and rejects zero without changing native token handling', () => {
  const good = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
  const badChecksum = good.replace('C5', 'c5');
  for (const DRY_RUN of ['true', 'false']) {
    for (const TREASURY of [good.toLowerCase(), ` ${good} `]) {
      assert.equal(loadConfig({ TREASURY, DRY_RUN }).treasury, good.toLowerCase());
    }
    for (const TREASURY of [NATIVE, '0x' + 'gg'.repeat(20), badChecksum, [good]]) {
      assert.equal(loadConfig({ TREASURY, DRY_RUN }).treasury, null);
    }
  }
  assert.equal(parseMinSweep(JSON.stringify({ [NATIVE]: '1' }), true).get(NATIVE), '1');
});

test('chain-specific thresholds override global tokens without leaking into other networks', () => {
  const token = '0x' + 'ab'.repeat(20);
  const cfg = loadConfig({ MIN_SWEEP: '{"native":"1"}', MIN_SWEEP_1: JSON.stringify({ [token]: '1.5' }), MIN_SWEEP_56: 'bad' });
  assert.equal(cfg.forChain(1).minSweep.get(token), '1.5');
  assert.equal(cfg.forChain(1).minSweep.has(NATIVE), false);
  assert.equal(cfg.forChain(56).minSweep.size, 0);
  assert.equal(cfg.forChain(8453).minSweep.get(NATIVE), '1');
});

test('same address may have different decimals on different chains and failures do not cache 18', async t => {
  const { tokenDecimals } = await import('../src/sweep.js');
  const token = '0x' + 'cd'.repeat(20);
  let result = '0x';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ result }));
  await assert.rejects(tokenDecimals(1, 'https://rpc.invalid', token));
  result = '0x' + '6'.padStart(64, '0');
  assert.equal(await tokenDecimals(1, 'https://rpc.invalid', token), 6);
  result = '0x' + '12'.padStart(64, '0');
  assert.equal(await tokenDecimals(56, 'https://rpc.invalid', token), 18);
  assert.equal(await tokenDecimals(1, 'https://rpc.invalid', token), 6);
});
