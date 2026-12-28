import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeFunctionData, encodeFunctionResult, parseAbi, toHex, zeroAddress } from 'viem';
import registry from '../registry.json' with { type: 'json' };
import { compensationLimits, quoteCompensation } from '../src/lib/compensation.js';
import { isCompensationGas } from '../src/portable/collect-kit/merchant-compensation.js';

const address = digit => '0x' + digit.repeat(40);
const hub = address('1');
const treasury = address('2');
const account = address('3');
const asset = address('4');
const router = address('5');
const pair = address('6');
const wrapped = address('7');
const factory = address('8');
const paths = ['0x' + 'ab'.repeat(32), '0x' + 'cc'.repeat(32)];
const abi = [
  ...registry.contracts.Imputations.abi,
  ...parseAbi([
    'function WETH() view returns (address)',
    'function factory() view returns (address)',
    'function getPair(address,address) view returns (address)',
    'function token0() view returns (address)',
    'function token1() view returns (address)',
    'function getReserves() view returns (uint112,uint112,uint32)',
    'function getAmountsOut(uint256,address[]) view returns (uint256[])',
    'function getAmountsIn(uint256,address[]) view returns (uint256[])',
  ]),
];
const defaults = {
  hub, chainId: 78756, treasury, token: zeroAddress, paths, account,
  total: 100_000_000n, gasPrice: 3n, maxAdvanceWei: 2_000_000n, maxShareBps: 100,
};
const tokenGroup = { token: asset, total: 500_000_000n, chainId: 56 };
const head = { number: '0x10', timestamp: '0x1', baseFeePerGas: '0x2' };

function fixture(options = {}, overrides = {}) {
  const input = { ...defaults, ...options };
  const calls = [];
  const { token, total } = input;
  const rpcCall = async (method, params) => {
    const [tx, block] = params;
    const data = tx?.data;
    const { functionName, args } = data ? decodeFunctionData({ abi, data }) : {};
    const key = method === 'eth_call' ? functionName : method;
    const entry = { key, method, params, tx, args, block };
    const count = calls.filter(call => call.key === key).length;
    calls.push(entry);
    const fallback = () => {
      switch (key) {
        case 'eth_chainId': return toHex(Number(input.chainId));
        case 'eth_getBlockByNumber': return head;
        case 'gettokensreceiveds': return [{
          accountinfos: paths.map(path => ({
            path, token, account, balance: total / 2n, paid_total: 500n, received: total / 2n + 500n,
          })),
          total_received: total + 1000n,
        }];
        case 'systeminfo': return { owner_fee: 0n, helper_fee: 0n, affiliate_fee: 0n, gas_price_reward: 1n, router };
        case 'WETH': return wrapped;
        case 'factory': return factory;
        case 'getPair': return pair;
        case 'token0': return asset;
        case 'token1': return wrapped;
        case 'getReserves': return [1_000_000_000n, 100_000_000n, 1];
        case 'getAmountsOut': return [args[0], args[0] / 4n];
        case 'getAmountsIn': return [args[0] * 4n, args[0]];
        case 'eth_estimateGas': return toHex(200001n);
        case 'collectLean': return '0x';
        default: throw Error('Unexpected RPC ' + key);
      }
    };
    const result = Object.hasOwn(overrides, key) ? overrides[key](entry, count, fallback) : fallback();
    if (method !== 'eth_call' || key === 'collectLean') return result;
    return encodeFunctionResult({ abi, functionName, result });
  };
  return {
    calls, rpcCall,
    quote: (extra = {}) => quoteCompensation({ ...input, rpcCall, ...extra }),
    byKey: key => calls.filter(call => call.key === key),
  };
}

test('integer limits track the contract budget, extra V2 gas and share rounding across paths', () => {
  const values = { ...defaults, native: true, pathCount: 1, total: 10_001n };
  assert.deepEqual(compensationLimits(values), {
    gasCap: 675_840n * 3n, shareLimit: 100n, contractShare: 150n, minPoolNative: 1_351_680n * 3n,
  });
  assert.equal(compensationLimits({ ...values, native: false, pathCount: 3 }).gasCap,
    (675_840n + 2n * 118_784n + 98_304n) * 3n);
  const large = 10n ** 32n + 99n;
  assert.equal(compensationLimits({ ...values, total: large }).shareLimit, large / 100n);
});

test('invalid or missing opt-in limits, addresses and repeated channels fail before RPC', async () => {
  const f = fixture();
  for (const extra of [
    { maxAdvanceWei: undefined }, { maxAdvanceWei: -1n }, { maxAdvanceWei: '5' }, { maxAdvanceWei: 0n },
    { maxShareBps: 0 }, { maxShareBps: 151 }, { maxShareBps: 1.5 }, { maxShareBps: '150' },
    { gasPrice: 0n }, { total: 0n }, { total: 2n ** 256n }, { chainId: 'bad' }, { hub: zeroAddress },
    { account: zeroAddress }, { treasury: '0x12' }, { token: 'native' }, { paths: [] },
    { paths: ['0x11'] }, { paths: [paths[0], paths[0].toUpperCase()] },
  ]) await assert.rejects(f.quote(extra), { code: 'compensation_invalid' });
  await assert.rejects(f.quote({ total: 1n }), { code: 'share_cap' });
  assert.deepEqual(f.calls, []);
});

test('SP native sweep uses positive estimates, exact reimbursement and a separate rounded gas limit', async () => {
  const f = fixture({ account: { address: account } });
  const q = await f.quote();
  assert.equal(q.estimatedGas, 200_001n);
  assert.equal(q.measuredGas, q.estimatedGas);
  assert.equal(q.gas, 240_002n);
  assert.equal(q.gasAdvance, 600_003n);
  assert.equal(q.maxTokenIn, q.gasAdvance);
  assert.equal(q.quotedTokenIn, q.gasAdvance);
  assert.equal(q.quotedNativeOut, q.gasAdvance);
  assert.equal(q.minPayout, defaults.total - q.gasAdvance);
  assert.equal(q.quotedPayout, q.minPayout);
  assert.equal(q.data.slice(0, 10), '0xd8af2e8f');
  assert.deepEqual(decodeFunctionData({ abi, data: q.data }), {
    functionName: 'collectLean', args: [treasury, zeroAddress, paths, 600_003n, 0n, 0n],
  });
  const estimates = f.byKey('eth_estimateGas');
  assert.deepEqual(estimates.map(call => call.args[3]), [1_000_000n, 600_003n]);
  const tx = { from: account, to: hub, value: '0x0', data: q.data, gasPrice: '0x3' };
  assert.deepEqual(estimates.at(-1).tx, tx);
  assert.deepEqual(f.byKey('collectLean')[0].params, [{ ...tx, gas: toHex(q.gas) }, 'latest']);
  assert.deepEqual(f.byKey('gettokensreceiveds').map(call => call.block), [head.number, 'latest']);
  assert.equal(f.byKey('systeminfo').length, 0);
  assert.ok(f.calls.every(call => ['eth_chainId', 'eth_getBlockByNumber', 'eth_call', 'eth_estimateGas'].includes(call.method)));
});

test('V2 quote checks the hub route, current token spend, conservative payout and refreshed deadline', async t => {
  const now = 1_800_000_047;
  t.mock.method(Date, 'now', () => now * 1000);
  const f = fixture(tokenGroup);
  const q = await f.quote();
  assert.equal(q.router, router);
  assert.equal(q.measuredGas, q.estimatedGas);
  assert.equal(q.pair, pair);
  assert.equal(q.quotedTokenIn, 2_400_012n);
  assert.equal(q.quotedPayout, tokenGroup.total - q.quotedTokenIn);
  assert.equal(q.shareLimit, 5_000_000n);
  assert.equal(q.maxTokenIn, 7_500_000n);
  assert.equal(q.minPayout, tokenGroup.total - 7_500_000n);
  assert.equal(q.minOut, q.gasAdvance);
  assert.equal(q.deadline, 1_800_000_180n);
  assert.deepEqual(decodeFunctionData({ abi, data: q.data }).args,
    [treasury, asset, paths, 600_003n, 600_003n, q.deadline]);
  assert.equal(f.byKey('systeminfo')[0].tx.to, hub);
  assert.equal(f.byKey('getPair')[0].tx.to, factory);
  assert.deepEqual(f.byKey('getPair')[0].args, [asset, wrapped]);
  assert.equal(f.byKey('getReserves')[0].tx.to, pair);
  assert.deepEqual(f.byKey('getAmountsIn')[0].args, [600_003n, [asset, wrapped]]);
  assert.deepEqual(f.byKey('getAmountsOut').map(c => c.args[0]), [q.shareLimit, q.quotedTokenIn]);
  assert.ok(f.byKey('getAmountsOut').every(c => c.tx.to === router));
  assert.equal(f.byKey('collectLean')[0].tx.data, q.data);
  t.mock.method(Date, 'now', () => (now + 30) * 1000);
  assert.equal((await f.quote({ deadline: q.deadline })).data, q.data);
  await assert.rejects(f.quote({ deadline: BigInt(now + 35) }), { code: 'quote_expired' });
  await assert.rejects(f.quote({ deadline: BigInt(now + 5000) }), { code: 'quote_expired' });
});

test('both reserve orders work, including when the latest block is ahead of the system clock', async t => {
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
  const f = fixture(tokenGroup, {
    eth_getBlockByNumber: () => ({ ...head, timestamp: toHex(1_800_000_300n) }),
    token0: () => wrapped, token1: () => asset, getReserves: () => [10_000_000n, 3_000_000n, 1],
  });
  assert.equal((await f.quote()).deadline, 1_800_000_480n);
});

test('a six-decimal V2 input can round native proceeds up without exceeding either configured cap', async () => {
  const tokens = 600_000n * 10n ** 6n;
  const native = 1000n * 10n ** 18n;
  const f = fixture({
    ...tokenGroup, chainId: 8453, total: 100n * 10n ** 6n, gasPrice: 100_000_000n, maxAdvanceWei: 10n ** 16n,
  }, {
    getReserves: () => [tokens, native, 1],
    getAmountsOut: ({ args: [raw] }) => [raw, raw * 997n * native / (tokens * 1000n + raw * 997n)],
    getAmountsIn: ({ args: [wei] }) => [tokens * wei * 1000n / ((native - wei) * 997n) + 1n, wei],
    eth_estimateGas: () => toHex(212_144n),
  });
  const quote = await f.quote();
  assert.equal(quote.quotedTokenIn, 12_767n);
  assert.equal(quote.quotedPayout, 99_987_233n);
  assert.equal(quote.gasAdvance, 21_214_400_000_000n);
  assert.equal(quote.quotedNativeOut, 21_214_497_883_278n);
  assert.ok(quote.quotedNativeOut > quote.minOut);
  await assert.rejects(f.quote({ maxAdvanceWei: quote.gasAdvance }), { code: 'advance_cap' });
});

test('a new head pins both final quotes to one block and rechecks the active router and liquidity', async () => {
  const eth_getBlockByNumber = (_, count) => count ? { ...head, number: '0x11' } : head;
  const f = fixture(tokenGroup, { eth_getBlockByNumber });
  await f.quote();
  assert.deepEqual(f.byKey('systeminfo').map(call => call.block), ['0x10', '0x11']);
  assert.deepEqual(f.byKey('getReserves').map(call => call.block), ['0x10', '0x11']);
  assert.deepEqual(f.byKey('getAmountsOut').map(call => call.block), ['0x10', '0x11']);
  assert.deepEqual(f.byKey('getAmountsIn').map(call => call.block), ['0x11']);
  for (const [changes, code] of [
    [{ systeminfo: (_, count, fallback) => count ? { ...fallback(), router: address('9') } : fallback() }, 'route_unavailable'],
    [{ getReserves: (_, count, fallback) => count ? [1n, 2n, 0] : fallback() }, 'liquidity_low'],
    [{ eth_getBlockByNumber: (_, count) => count ? { ...head, number: '0xf' } : head }, 'quote_unstable'],
    [{ eth_getBlockByNumber: (_, count) => ({ ...head, hash: paths[count] }) }, 'quote_unstable'],
  ]) {
    const scenario = fixture(tokenGroup, { eth_getBlockByNumber, ...changes });
    await assert.rejects(scenario.quote(), { code });
    assert.equal(scenario.byKey('collectLean').length, 0);
  }
});

test('a stale channel, wrong chain or unavailable fee blocks the quote without fallback', async () => {
  for (const [overrides, code] of [
    [{ eth_chainId: () => '0x1' }, 'chain_mismatch'],
    [{ eth_getBlockByNumber: () => null }, 'compensation_rpc'],
    [{ eth_getBlockByNumber: () => ({ ...head, baseFeePerGas: '0x4' }) }, 'gas_price_below_base'],
    [{ gettokensreceiveds: () => [] }, 'balance_changed'],
    [{ gettokensreceiveds: (_, __, fallback) => {
      const rows = fallback();
      rows[0].accountinfos[1].path = paths[0];
      return rows;
    } }, 'balance_changed'],
    [{ gettokensreceiveds: (_, count, fallback) => {
      const rows = fallback();
      if (count) rows[0].accountinfos[0].balance = 0n;
      return rows;
    } }, 'balance_changed'],
    [{ gettokensreceiveds: (_, count, fallback) => {
      const rows = fallback();
      if (count) {
        const [a, b] = rows[0].accountinfos;
        a.balance -= 1n;
        a.received -= 1n;
        b.balance += 1n;
        b.received += 1n;
      }
      return rows;
    } }, 'balance_changed'],
  ]) await assert.rejects(fixture({}, overrides).quote(), { code });
});

test('absolute cap, configured percentage and conservative contract gas budget each stop the group', async () => {
  const f = fixture();
  await assert.rejects(f.quote({ maxAdvanceWei: 600_002n }), { code: 'advance_cap' });
  await assert.rejects(f.quote({ maxShareBps: 60 }), { code: 'share_cap' });
  await assert.rejects(fixture({}, { eth_estimateGas: () => toHex(900_000n) }).quote(), { code: 'contract_cap' });
  assert.equal((await f.quote({ maxAdvanceWei: 600_003n })).gasAdvance, 600_003n);
  assert.ok(f.byKey('eth_estimateGas').every(call => call.args[3] > 0n));
});

test('a missing direct pool, mismatched assets, unreadable reserves and weak liquidity fail closed', async () => {
  for (const [overrides, code] of [
    [{ systeminfo: (_, __, fallback) => ({ ...fallback(), router: zeroAddress }) }, 'route_unavailable'],
    [{ WETH: () => asset }, 'route_unavailable'],
    [{ factory: () => zeroAddress }, 'route_unavailable'],
    [{ getPair: () => zeroAddress }, 'route_unavailable'],
    [{ token0: () => factory }, 'route_unavailable'],
    [{ getReserves: () => { throw Error('pool unavailable'); } }, 'route_unavailable'],
    [{ getReserves: () => [0n, 100_000_000n, 1] }, 'liquidity_low'],
    [{ getReserves: () => [100_000_000n, 4_055_039n, 1] }, 'liquidity_low'],
  ]) {
    const f = fixture(tokenGroup, overrides);
    await assert.rejects(f.quote(), { code });
    assert.equal(f.byKey('eth_estimateGas').length, 0);
  }
});

test('malformed, insufficient or excessive token quotes never produce usable calldata', async () => {
  for (const [overrides, code] of [
    [{ getAmountsOut: () => [1n] }, 'quote_invalid'],
    [{ getAmountsOut: () => [5_000_000n, 0n] }, 'quote_invalid'],
    [{ getAmountsOut: () => [5_000_000n, 600_002n] }, 'share_cap'],
    [{ getAmountsIn: () => [1n, 30n] }, 'quote_invalid'],
    [{ getAmountsIn: () => [5_000_001n, 600_003n] }, 'share_cap'],
    [{ getAmountsIn: () => [2_400_000n, 600_003n] }, 'quote_invalid'],
    [{ getAmountsOut: ({ args }, count, fallback) => count ? [args[0], 2_000_001n] : fallback() }, 'advance_cap'],
  ]) {
    const f = fixture(tokenGroup, overrides);
    await assert.rejects(f.quote(), { code });
    assert.equal(f.byKey('collectLean').length, 0);
  }
});

test('estimates are repeated for new calldata and a final simulation is mandatory even on success', async () => {
  const f = fixture({}, { eth_estimateGas: (_, count) => toHex(count === 0 ? 200_002n : 200_001n) });
  const q = await f.quote();
  assert.deepEqual(f.byKey('eth_estimateGas').map(c => c.args[3]), [1_000_000n, 600_006n, 600_003n]);
  assert.equal(q.data, f.byKey('collectLean')[0].tx.data);
  for (const [overrides, code] of [
    [{ eth_estimateGas: () => '0x0' }, 'estimate_failed'],
    [{ eth_estimateGas: () => '0x5208' }, 'estimate_failed'],
    [{ eth_estimateGas: () => { throw Error('execution reverted'); } }, 'estimate_failed'],
    [{ eth_estimateGas: (_, count) => toHex(200_000 + count) }, 'quote_unstable'],
    [{ collectLean: () => '0x01' }, 'simulate_revert'],
    [{ collectLean: () => { throw Error('sim failed'); } }, 'simulate_revert'],
  ]) await assert.rejects(fixture({}, overrides).quote(), { code });
});

const lowPrice = { token: asset, gasPrice: 1000n, total: 300_000_000_000n, maxAdvanceWei: 700_000_000n };
const lowPricePool = { getReserves: () => [400_000_000_000n, 100_000_000_000n, 1] };

test('SP at 1000 wei rechecks the upper advance and simulates the same calldata at the buffered upper gas limit', async () => {
  for (const native of [false, true]) {
    const low = (native ? 544_308n : 544_296n) * lowPrice.gasPrice;
    const high = 544_320n * lowPrice.gasPrice;
    const input = { ...lowPrice, token: native ? zeroAddress : asset };
    const f = fixture(input, {
      ...lowPricePool,
      eth_estimateGas: ({ args }) => {
        const words = args.slice(3, native ? 4 : 5);
        const bytes = words.flatMap(word => toHex(word, { size: 32 }).slice(2).match(/../g));
        const nonzero = bytes.filter(byte => byte !== '00').length;
        return toHex(544_320 - (4 * words.length - nonzero) * 12);
      },
    });
    const q = await f.quote();
    const estimates = f.byKey('eth_estimateGas');
    assert.deepEqual(estimates.map(call => call.args[3]), [input.maxAdvanceWei, low, high, high]);
    assert.equal(q.gasAdvance, high);
    assert.equal(q.minOut, native ? 0n : high);
    assert.equal(q.estimatedGas, 544_320n);
    assert.equal(q.measuredGas, low / input.gasPrice);
    assert.equal(q.gas, 653_184n);
    assert.equal(q.quotedTokenIn, native ? high : high * 4n);
    assert.deepEqual(estimates.at(-1).tx, estimates.at(-2).tx);
    assert.deepEqual(f.byKey('collectLean')[0].tx, { ...estimates.at(-1).tx, gas: toHex(q.gas) });
    assert.equal(q.data, estimates.at(-1).tx.data);
    const plan = { native, gasPrice: input.gasPrice, gasAdvance: q.gasAdvance, gas: q.gas };
    assert.ok(isCompensationGas(plan));
    assert.equal(isCompensationGas({ ...plan, gasAdvance: low }), false);
    assert.equal(isCompensationGas({ ...plan, gas: q.gas + 1n }), false);
    assert.equal(isCompensationGas({ ...plan, gasAdvance: high + 1n }), false);
    assert.equal(isCompensationGas({ ...plan, gas: (q.measuredGas * 12n + 9n) / 10n }), false);
    assert.equal((await f.quote({ deadline: q.deadline })).data, q.data);
  }
});

test('a cycle in reverse order also rechecks the upper advance and enforces every cap', async () => {
  const low = 544_296n;
  const high = 544_320n;
  const cycle = ({ args }) => toHex(args[3] === high * 1000n ? low : high);
  const f = fixture(lowPrice, { ...lowPricePool, eth_estimateGas: cycle });
  const q = await f.quote();
  assert.equal(q.gasAdvance, high * 1000n);
  assert.equal(q.estimatedGas, high);
  assert.equal(q.measuredGas, low);
  assert.deepEqual(f.byKey('eth_estimateGas').map(call => call.args[3]),
    [lowPrice.maxAdvanceWei, high * 1000n, low * 1000n, high * 1000n, high * 1000n]);
  for (const [overrides, code] of [
    [{ eth_estimateGas: (_, count) => toHex(count % 2 ? 544_321n : 544_297n) }, 'quote_unstable'],
    [{ eth_estimateGas: (_, count) => toHex(count % 2 ? high : high - 48n) }, 'quote_unstable'],
    [{ eth_estimateGas: (_, count) => toHex(count % 2 ? high : high - 12n) }, 'quote_unstable'],
    [{ eth_estimateGas: (entry, count) => count === 4 ? toHex(low + 1n) : cycle(entry) }, 'quote_unstable'],
    [{ eth_estimateGas: (entry, count) => count === 4 ? '0x0' : cycle(entry) }, 'estimate_failed'],
    [{ eth_estimateGas: (entry, count) => count === 4 ? toHex(701_000n) : cycle(entry) }, 'advance_cap'],
    [{ eth_estimateGas: (entry, count) => count === 4 ? toHex(900_000n) : cycle(entry) }, 'contract_cap'],
    [{ collectLean: () => '0x01' }, 'simulate_revert'],
  ]) {
    const scenario = fixture(lowPrice, { ...lowPricePool, eth_estimateGas: cycle, ...overrides });
    await assert.rejects(scenario.quote(), { code });
    assert.equal(scenario.byKey('collectLean').length, code === 'simulate_revert' ? 1 : 0);
  }
  await assert.rejects(f.quote({ maxAdvanceWei: low * 1000n }), { code: 'advance_cap' });
  const capped = fixture({ ...lowPrice, total: low * 400_000n }, { ...lowPricePool, eth_estimateGas: cycle });
  await assert.rejects(capped.quote(), { code: 'share_cap' });
  const exact = await f.quote({ maxAdvanceWei: high * 1000n });
  assert.equal(exact.gasAdvance, high * 1000n);
  assert.equal(exact.measuredGas, low);
});

test('multiple zero bytes can explain a larger cycle, but the measured difference must be exact', async () => {
  const low = 532_432n;
  const high = 532_480n;
  const estimate = delta => ({ args }) => toHex(args[3] === high * 1000n ? low + delta : high);
  const f = fixture(lowPrice, { ...lowPricePool, eth_estimateGas: estimate(0n) });
  const q = await f.quote();
  assert.equal(q.estimatedGas - q.measuredGas, 48n);
  assert.equal(q.gasAdvance, high * 1000n);
  assert.equal(q.minOut, q.gasAdvance);
  assert.equal(q.data, f.byKey('eth_estimateGas').at(-1).tx.data);
  assert.equal(q.data, f.byKey('collectLean')[0].tx.data);
  const wrong = fixture(lowPrice, { ...lowPricePool, eth_estimateGas: estimate(1n) });
  await assert.rejects(wrong.quote(), { code: 'quote_unstable' });
  assert.equal(wrong.byKey('collectLean').length, 0);
});

test('the URL transport only sends JSON-RPC reads and does not expose RPC credentials on errors', async t => {
  const f = fixture();
  const rpcUrl = 'https://rpc.invalid/fake-key';
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, rpcUrl);
    assert.equal(init.redirect, 'manual');
    const { method, params, id } = JSON.parse(init.body);
    return Response.json({ jsonrpc: '2.0', id, result: await f.rpcCall(method, params) });
  });
  const q = await quoteCompensation({ ...defaults, rpcUrl });
  assert.equal(q.gasAdvance, 600_003n);
  assert.ok(f.calls.every(c => ['eth_chainId', 'eth_getBlockByNumber', 'eth_call', 'eth_estimateGas'].includes(c.method)));
  t.mock.method(globalThis, 'fetch', async () => { throw Error(rpcUrl); });
  await assert.rejects(quoteCompensation({ ...defaults, rpcUrl }), error =>
    error.code === 'compensation_rpc' && !error.message.includes('fake-key'));
});
