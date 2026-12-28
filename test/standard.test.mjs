import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeFunctionData, encodeEventTopics, encodeFunctionResult, erc20Abi, getAddress, toHex, zeroAddress,
} from 'viem';
import { logAbi } from '../site/chain-read.js';
import { quoteStandard, verifyStandard } from '../src/lib/standard.js';
import { ABI, encodeImputationall } from '../src/lib/tx.js';
import { preflightGroup } from '../src/sweep.js';

const account = '0x' + '11'.repeat(20);
const treasury = '0x' + '22'.repeat(20);
const hub = '0x' + '33'.repeat(20);
const logic = '0x' + '44'.repeat(20);
const logAddress = '0x' + '55'.repeat(20);
const token = getAddress('0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42');
const tx = '0x' + 'aa'.repeat(32);
const blockHash = '0x' + 'bb'.repeat(32);
const parentHash = '0x' + 'cc'.repeat(32);
const timestamp = 1700000000n;
const rates = { owner_fee: 5n * 10n ** 15n, helper_fee: 15n * 10n ** 15n,
  affiliate_fee: 10n ** 16n, gas_price_reward: 0n, router: zeroAddress };
const defaultAmount = 123456789123456789n;
const feeOf = amount => amount / 200n + amount * 3n / 200n + amount / 100n;

function packedFields(name, chunks) {
  return chunks.join('').match(/.{1,64}/g).map(data =>
    ({ name, subId: 1n, amount: BigInt('0x' + data.padEnd(64, '0')) }));
}

function setup(t, { asset = zeroAddress, amounts = [defaultAmount], exempt = false, index = 0n } = {}) {
  const paths = amounts.map((_, i) => toHex((BigInt(i + 1) << 240n) + BigInt(i), { size: 32 }));
  const total = amounts.reduce((sum, value) => sum + value, 0n);
  const fee = exempt ? 0n : feeOf(total);
  const net = total - fee;
  const input = {
    rpcUrl: 'https://standard.invalid', hub, chainId: 8453, treasury, token: asset.toLowerCase(), paths,
    account, total, gasPrice: 1000n,
  };
  const data = encodeImputationall(treasury, [{ token: asset, paths }]);
  const entry = {
    id: 0n, timestamp, user: treasury, actionId: 0n, kind: 'Collect_token',
    uints: [
      { subId: 0n, name: 'amount', amount: total },
      ...packedFields('paths8', paths.map(path => path.slice(-8))),
      ...(paths.length === 1 ? [] : packedFields('paid2', paths.map((path, i) =>
        path.slice(-8) + amounts[i].toString(16).padStart(24, '0').slice(-24)))),
    ],
    addresses: [{ subId: 2n, name: 'token', target: asset }], datas: [],
  };
  const mined = {
    hash: tx, from: account, to: hub, chainId: '0x2105', value: '0x0', input: data,
    blockHash, blockNumber: '0x10', transactionIndex: toHex(index),
  };
  const receipt = {
    transactionHash: tx, from: account, to: hub, status: '0x1', blockNumber: '0x10', transactionIndex: toHex(index),
    blockHash, logs: asset === zeroAddress ? [] : [{
      address: asset, blockHash, transactionHash: tx, data: toHex(net, { size: 32 }),
      topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: hub, to: treasury } }),
    }],
  };
  const state = {
    calls: [], views: [], auth: account, logic, code: '0x6001', chain: '0x2105', eventMode: false, exempt,
    logAddress, history: [], records: [entry], rates, amounts: [...amounts], paid: [...amounts], delta: net,
    funds: 10n ** 18n, estimate: 200001n, simulation: '0x', entry, receipt, mined, input, data, fee, net,
  };
  function contract([request, tag]) {
    const abi = request.to === hub ? ABI : request.to === asset ? erc20Abi : logAbi;
    const { functionName, args } = decodeFunctionData({ abi, data: request.data });
    const encode = result => encodeFunctionResult({ abi, functionName, result });
    state.views.push({ request, tag, functionName, args });
    if (state.fail === functionName) throw Error('contract unavailable');
    const post = tag === '0x10';
    switch (functionName) {
      case 'logicOf': return encode(state.logic);
      case 'treasuryView': return encode([zeroAddress, zeroAddress, 0n, state.eventMode, false, false,
        state.auth, state.exempt, 5, 30]);
      case 'systeminfo': return encode(state.rates);
      case 'long_system_log': return encode(post && state.newLedger ? state.newLedger : state.logAddress);
      case 'getUserLogs': {
        if (state.failedLog) throw Error('unavailable');
        const rows = post ? [...state.records, ...state.history] : state.history;
        return encode({ logs: rows.slice(0, 1), totalCount: BigInt(rows.length), hasMore: rows.length > 1 });
      }
      case 'gettokensreceiveds': {
        const accountinfos = paths.map((path, i) => {
          const balance = post ? 0n : state.amounts[i];
          const paid_total = 333n + (post ? state.paid[i] : 0n);
          return { account: toHex(100 + i, { size: 20 }), path, token: asset, balance, paid_total,
            received: balance + paid_total + (state.badAccounting ? 1n : 0n) };
        });
        if (state.reversed) accountinfos.reverse();
        return encode([{ accountinfos, total_received: accountinfos.reduce((sum, row) => sum + row.received, 0n) }]);
      }
      case 'balanceOf': return encode(10000n + (post ? state.delta : 0n));
      case 'imputationall': return state.simulation;
      default: throw Error('unexpected call ' + functionName);
    }
  }
  function answer({ method, params }) {
    state.calls.push({ method, params });
    if (state.fail === method) throw Error('RPC failed');
    switch (method) {
      case 'eth_chainId': return state.chain;
      case 'eth_getBlockByNumber': {
        const number = params[0] === 'latest' ? '0xf' : params[0];
        const hash = state.reorg && !params[1] && params[0] !== 'latest' ? tx : number === '0x10' ? blockHash : parentHash;
        return { number, hash, timestamp: toHex(timestamp), transactions: params[1] ? [...Array(Number(index)), mined] : [] };
      }
      case 'eth_getCode': return state.code;
      case 'eth_gasPrice': return toHex(input.gasPrice);
      case 'eth_getBalance': return toHex(params[1] === 'pending' ? state.funds : 10000n + (params[1] === '0x10' ? state.delta : 0n));
      case 'eth_estimateGas': return toHex(state.estimate);
      case 'eth_call': return contract(params);
      default: throw Error('unexpected method ' + method);
    }
  }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, input.rpcUrl);
    const call = JSON.parse(options.body);
    try {
      return Response.json({ id: call.id, result: answer(call) });
    } catch (error) {
      return Response.json({ id: call.id, error: { message: error.message } });
    }
  });
  state.quote = changes => quoteStandard({ ...input, ...changes });
  state.verify = changes => verifyStandard({ ...input, tx, data, receipt, ...changes });
  return state;
}

test('standard quote reads a pinned snapshot and simulates the exact zero-value transaction without signing', async t => {
  const s = setup(t, { asset: token, amounts: [defaultAmount, 900n] });
  const quote = await s.quote();
  assert.deepEqual(quote, { data: s.data, gas: 240002n, estimatedGas: 200001n, fee: s.fee, net: s.net, logAddress, logic });
  assert.equal(quote.data.slice(0, 10), '0x08f9d24c');
  const byName = name => s.views.find(view => view.functionName === name);
  assert.deepEqual(byName('logicOf').args, ['0x08f9d24c']);
  assert.deepEqual(byName('getUserLogs').args, [hub, treasury, 0n, 1n]);
  assert.equal(byName('getUserLogs').request.to, logAddress);
  assert.deepEqual(byName('gettokensreceiveds').args, [treasury, [{ token, paths: s.input.paths }]]);
  assert.deepEqual(byName('imputationall').args, [{ treasury, tokentasks: [{ token, paths: s.input.paths }] }]);
  assert.ok(s.views.every(view => view.tag === (view.functionName === 'imputationall' ? 'latest' : '0xf')));
  const plan = { from: account, to: hub, data: s.data, gasPrice: '0x3e8', value: '0x0' };
  assert.deepEqual(s.calls.find(call => call.method === 'eth_estimateGas').params, [plan]);
  assert.deepEqual(byName('imputationall').request, { ...plan, gas: toHex(quote.gas) });
  assert.ok(s.calls.every(call => /^(eth_chainId|eth_getBlockByNumber|eth_getBalance|eth_getCode|eth_estimateGas|eth_call)$/.test(call.method)));
});

test('explicit standard quotes respect fee exemption, Solidity rounding, open permission and the exact gas ceiling', async t => {
  const s = setup(t, { amounts: [199n] });
  s.auth = zeroAddress;
  s.estimate = 5000000n;
  assert.equal((await s.quote()).fee, 3n);
  s.exempt = true;
  s.auth = hub;
  const plan = await s.quote({ account: treasury });
  assert.equal(plan.gas, 6000000n);
  assert.equal(plan.fee, 0n);
  assert.equal(plan.net, 199n);
});

test('invalid, duplicate, empty or malformed paths never reach the RPC', async t => {
  const s = setup(t);
  for (const patch of [{ paths: [] }, { paths: [tx, tx] }, { paths: [account] }, { total: 0n },
    { account: zeroAddress }, { hub: zeroAddress }, { treasury: zeroAddress }, { token: 'bad' }]) {
    await assert.rejects(s.quote(patch), { code: 'invalid_group' });
  }
  await assert.rejects(s.quote({ gasPrice: 0n }), { code: 'invalid_gas' });
  assert.equal(s.calls.length, 0);
});

test('executor only uses standard when explicitly selected, with no fallback or automatic compensation', async t => {
  const s = setup(t, { asset: token, amounts: [defaultAmount, 15n] });
  const chain = { rpcUrl: s.input.rpcUrl, imputations: hub };
  const cfg = { bufferX10: 12, gasReserveX: 3 };
  const run = env => preflightGroup(env, cfg, chain, { address: account }, s.input, 6);
  const normal = { SWEEP_MODE: 'normal', GAS_MODE: 'manual' };
  const plan = await run(normal);
  assert.equal(plan.ok, true);
  assert.equal(plan.data, s.data);
  assert.equal(plan.gasAdvance, 0n);
  assert.equal(plan.minPayout, s.net);
  assert.equal(plan.fee, s.fee);
  s.failedLog = true;
  assert.equal((await run(normal)).status, 'log_unavailable');
  s.failedLog = false;
  s.eventMode = true;
  assert.equal((await run(normal)).status, 'event_mode');
  const count = s.calls.length;
  assert.equal((await run({ ...normal, GAS_MODE: 'auto', MAX_GAS_ADVANCE_WEI: '10' })).status, 'policy_invalid');
  assert.equal(s.calls.length, count);
  assert.equal(s.views.filter(view => view.functionName === 'imputationall').length, 1);
  assert.ok(!s.views.some(view => view.functionName === 'collectLean'));
  assert.ok(!s.calls.some(call => call.method.startsWith('eth_send')));
});

test('quote rejects unverified contracts, changed funds, inaccessible records, unsafe gas and failed simulations', async t => {
  const s = setup(t, { amounts: [100n, 200n] });
  for (const [field, value, code] of [
    ['chain', '0x1', 'chain_mismatch'], ['logic', zeroAddress, 'implementation_unverified'],
    ['fail', 'logicOf', 'implementation_unverified'], ['fail', 'eth_getCode', 'implementation_unverified'],
    ['fail', 'long_system_log', 'log_unavailable'], ['fail', 'imputationall', 'simulate_revert'],
    ['code', '0x', 'implementation_unverified'], ['auth', hub, 'auth_denied'], ['eventMode', true, 'event_mode'],
    ['logAddress', zeroAddress, 'log_unavailable'], ['failedLog', true, 'log_unavailable'],
    ['amounts', [200n, 0n], 'balance_changed'], ['amounts', [100n, 201n], 'balance_changed'],
    ['badAccounting', true, 'balance_changed'], ['reversed', true, 'balance_changed'],
    ['rates', { ...rates, owner_fee: 10n ** 18n }, 'invalid_fee'], ['funds', 239000000n, 'gas_reserve'],
    ['estimate', 20999n, 'invalid_gas'], ['estimate', 5000001n, 'invalid_gas'],
    ['fail', 'eth_estimateGas', 'simulate_revert'], ['simulation', '0x01', 'simulate_revert'],
    ['fail', 'eth_getBlockByNumber', 'rpc_failed'], ['reorg', true, 'rpc_failed'],
  ]) {
    const saved = s[field];
    s[field] = value;
    await assert.rejects(s.quote(), { code }, field);
    s[field] = saved;
  }
  assert.ok(!s.views.some(view => view.functionName === 'collectLean'));
});

test('native settlement requires the first transaction, a new matching record and the exact credited amount', async t => {
  const s = setup(t);
  assert.deepEqual(await s.verify(), { swept: s.input.total, paidOut: s.net, logId: 0n });
  assert.deepEqual(await s.verify({ receipt: { ...s.receipt, transactionIndex: '0x1' } }), { review: true });
  s.delta--;
  assert.deepEqual(await s.verify(), { review: true });
});

test('native credit excludes the network gas and L1 fee when the treasury itself submitted the transaction', async t => {
  const s = setup(t, { exempt: true });
  s.receipt.from = treasury;
  s.mined.from = treasury;
  s.receipt.gasUsed = toHex(320000n);
  s.receipt.effectiveGasPrice = toHex(1000n);
  s.receipt.l1Fee = toHex(5200n);
  s.delta -= 320005200n;
  assert.deepEqual(await s.verify({ account: treasury }), { swept: s.input.total, paidOut: s.net, logId: 0n });
  delete s.receipt.l1Fee;
  assert.deepEqual(await s.verify({ account: treasury }), { review: true });
  s.delta += 5200n;
  assert.deepEqual(await s.verify({ account: treasury }), { swept: s.input.total, paidOut: s.net, logId: 0n });
});

test('batched token payouts check the entire calldata, packed fingerprints, paid pairs and Transfer attribution', async t => {
  const amounts = [1n << 101n, 52n, 70n, 80n, 21n, 12n, 16n, 9n, 35n];
  const s = setup(t, { asset: token, amounts, index: 2n, exempt: true });
  s.history = [{ ...s.entry, id: 100n }];
  s.entry.id = 102n;
  assert.deepEqual(await s.verify(), { swept: s.input.total, paidOut: s.input.total, logId: 102n });
  assert.deepEqual(await s.verify({ paths: [...s.input.paths].reverse() }), { review: true });
  for (const field of s.entry.uints) {
    field.amount++;
    assert.deepEqual(await s.verify(), { review: true }, field.name);
    field.amount--;
  }
  const [transfer] = s.receipt.logs;
  for (const logs of [[], [transfer, transfer], [{ ...transfer, data: toHex(1n, { size: 32 }) }],
    [{ ...transfer, removed: true }], [{ ...transfer, address: hub }], [{ ...transfer, transactionHash: parentHash }]]) {
    assert.deepEqual(await s.verify({ receipt: { ...s.receipt, logs } }), { review: true });
  }
  s.delta--;
  assert.deepEqual(await s.verify(), { review: true });
});

test('mismatched receipt, transaction, chain, log, balance or canonical block stays under review', async t => {
  const s = setup(t, { asset: token, index: 1n });
  assert.deepEqual(await s.verify(), { swept: s.input.total, paidOut: s.net, logId: 0n });
  const mismatches = [
    [s.receipt, { status: '0x0', blockNumber: '0x0', blockHash: parentHash, from: hub, to: treasury, transactionHash: blockHash, logs: null }],
    [s.mined, { chainId: '0x1', transactionIndex: '0x0', input: '0x', hash: blockHash, value: '0x1',
      from: treasury, to: account, blockNumber: '0xa', blockHash: parentHash }],
    [s.entry, { timestamp: 99n, kind: 'Other', user: account, addresses: [], uints: [] }],
    [s, { chain: '0x1', failedLog: true, records: [], history: [s.entry], newLedger: hub, eventMode: true,
      badAccounting: true, paid: [0n], fail: 'eth_call', reorg: true }],
  ];
  for (const [obj, patch] of mismatches) {
    for (const [key, value] of Object.entries(patch)) {
      const prior = obj[key];
      obj[key] = value;
      assert.deepEqual(await s.verify(), { review: true }, key);
      obj[key] = prior;
    }
  }
  s.records.push({ ...s.entry, id: 1n });
  assert.deepEqual(await s.verify(), { review: true });
});
