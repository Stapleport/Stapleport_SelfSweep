import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSweepConfig } from '../src/validate.js';

const TREASURY = '0x' + '11'.repeat(20);

const base = () => ({
  TREASURY,
  CHAIN_IDS: '56,31339',
  CHANNEL_SECRET: 'myshop',
  CHANNEL_FROM: '1',
  CHANNEL_TO: '20',
  MIN_SWEEP: '{"native":"0.01"}',
  GAS_BUFFER_X10: '12',
  MAX_TX_PER_TICK: '1',
  TICK_LOCK_SECONDS: '55',
  MAX_GAS_PRICE_WEI: '50000000000',
  DRY_RUN: 'false',
});

test('合法配置：ok=true、errors 为空', () => {
  const r = validateSweepConfig(base());
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.errors, []);
});

test('合法配置（CHANNEL_ORDERS 代替号段）：ok=true', () => {
  const cfg = base();
  delete cfg.CHANNEL_SECRET;
  delete cfg.CHAIN_FROM;
  delete cfg.CHANNEL_FROM;
  delete cfg.CHANNEL_TO;
  cfg.CHANNEL_ORDERS = 'shop-000001,shop-000002';
  const r = validateSweepConfig(cfg);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test('TREASURY 缺失/非法：ok=false', () => {
  for (const bad of [undefined, '', '0x123', 'not-an-address']) {
    const cfg = base();
    cfg.TREASURY = bad;
    const r = validateSweepConfig(cfg);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.includes('TREASURY')), JSON.stringify(r.errors));
  }
});

test('both execution modes require nonzero valid wallet addresses and allow an omitted executor', () => {
  const good = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
  const badChecksum = good.replace('C5', 'c5');
  for (const DRY_RUN of ['true', 'false']) {
    const cfg = { ...base(), TREASURY: good, DRY_RUN };
    for (const EXECUTOR_ADDRESS of [undefined, '', '  ', good.toLowerCase(), ` ${good} `]) {
      assert.deepEqual(validateSweepConfig({ ...cfg, EXECUTOR_ADDRESS }), { ok: true, errors: [] });
    }
    for (const key of ['TREASURY', 'EXECUTOR_ADDRESS']) {
      for (const bad of ['0x' + '00'.repeat(20), '0x123', '0x' + 'gg'.repeat(20), badChecksum]) {
        const result = validateSweepConfig({ ...cfg, [key]: bad });
        assert.equal(result.ok, false);
        assert.equal(result.errors.length, 1);
        assert.ok(result.errors[0].startsWith(key));
      }
    }
  }
});

test('CHAIN_IDS 为空或含非数字：ok=false', () => {
  const empty = base();
  empty.CHAIN_IDS = '';
  assert.equal(validateSweepConfig(empty).ok, false);

  const bad = base();
  bad.CHAIN_IDS = '56,abc';
  const r = validateSweepConfig(bad);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('CHAIN_IDS')), JSON.stringify(r.errors));
});

test('通道来源缺失 / 占位密语：ok=false', () => {
  const none = base();
  delete none.CHANNEL_SECRET;
  none.CHANNEL_ORDERS = '';
  const r = validateSweepConfig(none);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('通道配置缺失')), JSON.stringify(r.errors));

  const ph = base();
  ph.CHANNEL_SECRET = '<SET_ME>';
  assert.equal(validateSweepConfig(ph).ok, false);
});

test('号段区间非法（TO<FROM / 超 200）：ok=false', () => {
  const lt = base();
  lt.CHANNEL_FROM = '10';
  lt.CHANNEL_TO = '5';
  assert.equal(validateSweepConfig(lt).ok, false);

  const over = base();
  over.CHANNEL_FROM = '1';
  over.CHANNEL_TO = '500';
  assert.equal(validateSweepConfig(over).ok, false);
});

test('MIN_SWEEP 非法 JSON / 无非有效阈值：ok=false', () => {
  const badJson = base();
  badJson.MIN_SWEEP = 'not json';
  assert.equal(validateSweepConfig(badJson).ok, false);

  const noValid = base();
  noValid.MIN_SWEEP = '{"native":"-5"}';
  const r = validateSweepConfig(noValid);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('MIN_SWEEP')), JSON.stringify(r.errors));
});

test('DRY_RUN / WEBHOOK_URL / 数值开关非法：ok=false', () => {
  const dry = base();
  dry.DRY_RUN = 'yes';
  assert.equal(validateSweepConfig(dry).ok, false);

  const hook = base();
  hook.WEBHOOK_URL = 'notaurl';
  assert.equal(validateSweepConfig(hook).ok, false);

  const num = base();
  num.MAX_TX_PER_TICK = '0';
  assert.equal(validateSweepConfig(num).ok, false);
});

test('按链覆盖项：RPC_URL/IMPUTATIONS/MIN_SWEEP_/MAX_GAS_PRICE_WEI_ 校验', () => {
  const good = base();
  good.RPC_URL_56 = 'https://rpc.example.com';
  good.IMPUTATIONS_56 = '0x' + '22'.repeat(20);
  good.MIN_SWEEP_56 = '{"native":"0.02"}';
  good.MAX_GAS_PRICE_WEI_56 = '30000000000';
  assert.equal(validateSweepConfig(good).ok, true, JSON.stringify(validateSweepConfig(good).errors));

  const badUrl = base();
  badUrl.RPC_URL_56 = 'ftp://rpc';
  assert.equal(validateSweepConfig(badUrl).ok, false);

  const badAddr = base();
  badAddr.IMPUTATIONS_56 = '0xbad';
  assert.equal(validateSweepConfig(badAddr).ok, false);

  const offChain = base();
  offChain.RPC_URL_999 = 'https://rpc.example.com';
  const r = validateSweepConfig(offChain);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('RPC_URL_999')), JSON.stringify(r.errors));
});

test('空对象不抛异常且返回 {ok:false, errors:[...]}', () => {
  const r = validateSweepConfig({});
  assert.equal(r.ok, false);
  assert.ok(Array.isArray(r.errors) && r.errors.length > 0);
  const r2 = validateSweepConfig(null);
  assert.equal(r2.ok, false);
});
