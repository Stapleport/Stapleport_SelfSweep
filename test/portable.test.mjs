import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeFunctionData, encodeAbiParameters, parseAbi, zeroAddress } from 'viem';
import registry from '../registry.json' with { type: 'json' };
import * as collect from '../src/portable/collect-kit/index.js';
import * as worker from '../src/portable/worker-kit/index.js';

const treasury = '0x' + '11'.repeat(20);
const token = '0x' + '22'.repeat(20);
const path = '0xd4c9fd909a05ae235bc3529560e4dec2d3afee8e874e6dc7935d75d30b931e6e';
const other = '0x' + 'ee'.repeat(32);
const abi = registry.contracts.Imputations.abi;

test('channel range limits and known path vectors match the order protocol', () => {
  assert.equal(collect.NATIVE, zeroAddress);
  assert.ok(collect.isNative(zeroAddress));
  assert.equal(collect.buildOrder('boutique', 4), 'boutique-000004');
  assert.equal(collect.orderToPath('boutique-000004'), path);
  assert.equal(collect.orderToPath('0x1234'), '0x56570de287d73cd1cb6092bb8fdee6173974955fdef345ae579ee9f475ea7432');
  assert.deepEqual(collect.rangeOrders('x', 3, 2), []);
  assert.deepEqual(collect.rangeOrders('x', 0, 99, 2), ['x-000001', 'x-000002']);
  assert.equal(collect.rangeOrders('x', 2, 999).at(-1), 'x-000201');
});

test('both encoders match the registry and the worker call fixes all three cost arguments to zero', () => {
  const entries = new Map([[token, [path, other]], [zeroAddress, [other]]]);
  const args = collect.buildImputationallArgs(treasury, entries);
  assert.deepEqual(args, collect.buildImputationallArgs(treasury, [...entries]));
  const manual = collect.encodeImputationallCalldata(treasury, args[0].tokentasks);
  assert.equal(manual.slice(0, 10), '0x08f9d24c');
  assert.deepEqual(decodeFunctionData({ abi, data: manual }), { functionName: 'imputationall', args });
  const lean = collect.encodeLeanCollect(treasury, token, [other, path]);
  assert.equal(lean.slice(0, 10), '0xd8af2e8f');
  assert.deepEqual(decodeFunctionData({ abi, data: lean }), {
    functionName: 'collectLean', args: [treasury, token, [other, path], 0n, 0n, 0n],
  });
});

test('named and positional results preserve cumulative receipts separately from current balances', () => {
  const address = '0x' + 'aB'.repeat(20);
  const named = [{ accountinfos: [{ path, token: address, account: treasury, balance: 2n, paid_total: 13n, received: 15n }] }];
  const tuples = [[[[path.toUpperCase(), address, treasury, '2', '13', '15']], 15n]];
  for (const result of [named, tuples]) {
    assert.equal(collect.accountOfPath(result, path), treasury);
    assert.equal(collect.balanceOfPath(result, path), 2n);
    assert.equal(collect.paidOfPath(result, path), 13n);
    assert.equal(collect.receivedOfPath(result, path), 15n);
    assert.equal(collect.balanceOfPath(result, other), null);
    assert.equal(collect.balancesByPath(result).get(path), 2n);
    assert.equal(collect.receivedsByPath(result).get(path), 15n);
    assert.equal(collect.balancesByTokenPath(result).get(address.toLowerCase()).get(path), 2n);
    assert.equal(collect.receivedsByTokenPath(result).get(address.toLowerCase()).get(path), 15n);
  }
  assert.equal(collect.accountOfPath(null, other), null);
  assert.equal(collect.balancesByTokenPath([null, {}]).size, 0);
});

test('repeated or differently cased paths cannot inflate a threshold, and empty channels are skipped', () => {
  const paths = [path, other, path.toUpperCase(), path];
  const balances = new Map([
    [token, new Map([[path, 6n], [other, 0n]])],
    [zeroAddress, new Map([[other, 1n], [path, 3n]])],
  ]);
  const thresholds = new Map([[zeroAddress, 4n], [token, 7n]]);
  const qualify = () => worker.qualifyPaths({ paths, balances, thresholds });
  assert.deepEqual([...qualify()], [[zeroAddress, { paths: [path, other], total: 4n }]]);
  thresholds.set(token, 6n);
  assert.deepEqual(qualify().get(token), { paths: [path], total: 6n });
});

test('per-chain gas caps retain zero, reject bad values and isolate V3-only assets by network', () => {
  const env = { MAX_GAS_PRICE_WEI: '18', MAX_GAS_PRICE_WEI_1: '0', MAX_GAS_PRICE_WEI_56: '1 gwei' };
  assert.equal(collect.maxGasPriceWei({}, 1), 50_000_000_000n);
  assert.equal(collect.maxGasPriceWei(env, 1), 0n);
  assert.equal(collect.maxGasPriceWei(env, 8453), 18n);
  assert.throws(() => collect.maxGasPriceWei(env, 56), /MAX_GAS_PRICE_WEI/);
  const eurc = '0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42';
  assert.ok(collect.isEurcV3('8453', eurc.toUpperCase()));
  assert.equal(collect.isV3Candidate(56, { address: eurc }), false);
  assert.ok(collect.isV3Candidate(56, { address: token, v3: true }));
});

test('read failover verifies the backup network before resending a view and never retries a revert', async () => {
  const primary = 'https://base-rpc.publicnode.com';
  const alternate = 'https://base.drpc.org';
  const view = parseAbi(['function decimals() view returns (uint8)']);
  const calls = [];
  let chain = '0x2105';
  let revert = false;
  const fetchImpl = async (url, init) => {
    const { method, params } = JSON.parse(init.body);
    calls.push([url, method]);
    assert.equal(init.redirect, 'manual');
    if (method === 'eth_chainId') return Response.json({ result: chain });
    assert.deepEqual(params, [{ to: token, data: '0x313ce567' }, 'latest']);
    if (revert) return Response.json({ error: { message: 'execution reverted' } });
    if (url === primary) return new Response(null, { status: 429 });
    return Response.json({ result: encodeAbiParameters([{ type: 'uint8' }], [6]) });
  };
  const decimals = () => collect.callView(primary, token, view, 'decimals', [], { fetchImpl });
  assert.equal(await decimals(), 6);
  assert.deepEqual(calls.splice(0), [[primary, 'eth_call'], [alternate, 'eth_chainId'], [alternate, 'eth_call']]);
  chain = '0x1';
  await assert.rejects(decimals(), /chain_mismatch/);
  assert.deepEqual(calls.splice(0), [[primary, 'eth_call'], [alternate, 'eth_chainId']]);
  revert = true;
  await assert.rejects(decimals(), /reverted/);
  assert.deepEqual(calls, [[primary, 'eth_call']]);
});

test('worker RPC accepts pending receipts and reports failure without replaying a broadcast', async () => {
  const url = 'https://rpc.invalid';
  const pending = { fetchImpl: async () => Response.json({ result: null }) };
  assert.equal(await worker.rpc(url, 'eth_getTransactionReceipt', ['0x1234'], pending), null);
  let attempts = 0;
  const fetchImpl = async () => {
    attempts++;
    return new Response(null, { status: 503 });
  };
  await assert.rejects(worker.rpc(url, 'eth_sendRawTransaction', ['0x'], { fetchImpl }), /503/);
  assert.equal(attempts, 1);
  const invalid = { fetchImpl: async () => Response.json({}) };
  await assert.rejects(worker.rpc(url, 'eth_gasPrice', [], invalid), /missing result/);
});

test('precheck simulates the same transaction only when estimation fails', async () => {
  const tx = { from: treasury, to: token, data: '0xdeadbeef' };
  const calls = [];
  let simulate = false;
  const rpcCall = async (method, params) => {
    calls.push([method, params]);
    if (method === 'eth_call') return '0x';
    if (simulate) throw new Error('cannot estimate');
    return '0x5208';
  };
  assert.equal((await worker.gasPrecheck({ tx, rpcCall })).gas, 21_000n);
  assert.equal(calls.length, 1);
  simulate = true;
  const fallback = await worker.gasPrecheck({ tx, rpcCall, defaultGas: 400_000n });
  assert.equal(fallback.gas, 400_000n);
  assert.equal(fallback.source, 'fallback');
  assert.deepEqual(fallback.simulate, { ok: true, result: '0x' });
  assert.deepEqual(calls[1], ['eth_estimateGas', [{ ...tx, value: '0x0' }]]);
  assert.deepEqual(calls[2], ['eth_call', [calls[1][1][0], 'latest']]);
});

test('profit rounds up, reserves include equality and unknown receipt status stays pending', () => {
  const input = { expectedNative: 13n, gasUnits: 11n, gasPriceWei: worker.effectiveGasPrice('0x0') };
  assert.equal(worker.evaluateProfit(input).requiredNative, 14n);
  assert.equal(worker.evaluateProfit(input).ok, false);
  assert.equal(worker.evaluateProfit({ ...input, expectedNative: 14n }).ok, true);
  assert.equal(worker.gasReserveOk(33n, 11n, 3), true);
  assert.equal(worker.gasReserveOk(32n, 11n, 3), false);
  assert.equal(worker.fmtNative(1234567890123456789n), '1.234567');
  assert.equal(worker.receiptStatus({ status: '0x01' }), 'confirmed');
  assert.equal(worker.receiptStatus({ status: '0x00' }), 'reverted');
  assert.equal(worker.receiptStatus({ status: '0x2' }), 'pending');
});

test('lock timing, configuration defaults and early release work without shared storage', () => {
  assert.equal(worker.bigIntVar(' ', 7n), 7n);
  assert.equal(worker.bigIntVar('bad', 7n), 7n);
  assert.equal(worker.bigIntVar('0', 7n), 0n);
  assert.equal(worker.lockMsFromEnv({ TICK_LOCK_SECONDS: '0' }), 55_000);
  const lockMs = worker.lockMsFromEnv({ TICK_LOCK_SECONDS: '-3' });
  assert.equal(lockMs, 1000);
  const lock = worker.createTickLock({ lockMs, log() {} });
  assert.equal(lock.tryAcquire(0), true);
  assert.equal(lock.tryAcquire(999), false);
  assert.equal(lock.tryAcquire(1000), true);
  lock.release();
  assert.equal(lock.tryAcquire(1001), true);
});

test('webhook serializes large amounts precisely and a failed delivery does not fail the tick', async () => {
  const logs = [];
  const messages = [];
  const request = {
    source: 'stapleport-selfsweep', at: 1234, payload: { event: 'arrival', delta: 10n ** 25n },
    log: message => logs.push(message),
    fetchImpl: async (_, init) => {
      messages.push(JSON.parse(init.body));
      throw new Error('offline');
    },
  };
  await worker.notifyWebhook(request);
  assert.equal(messages.length, 0);
  await worker.notifyWebhook({ ...request, url: 'https://hook.invalid' });
  assert.deepEqual(messages, [{ source: request.source, at: request.at, event: 'arrival', delta: '10000000000000000000000000' }]);
  assert.match(logs[0], /offline/);
});
