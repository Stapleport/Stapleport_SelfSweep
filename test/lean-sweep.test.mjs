import test from 'node:test';
import assert from 'node:assert/strict';
import { privateKeyToAccount } from 'viem/accounts';
import { decodeFunctionData, encodeAbiParameters, keccak256, toHex, zeroAddress } from 'viem';
import {
  ABI,
  LEAN_SELECTOR,
  LEAN_COLLECT_TOPIC,
  encodeCollectLean,
  leanCollectEvents,
  checkLeanImplementation,
} from '../src/lib/tx.js';
import {
  buildLeanGroups,
  groupKey,
  isV3OnlyToken,
  preflightLeanGroup,
  resolveChain,
  sweepChain,
  sweepGroup,
} from '../src/sweep.js';
import { loadConfig } from '../src/config.js';
import worker, { executeTick, resetWorkerStateForTest } from '../src/worker.js';
import { NATIVE, orderToPath } from '../src/lib/imputations.js';

const TREASURY = '0x' + '11'.repeat(20);
const HUB = '0x' + '22'.repeat(20);
const TOKEN_A = '0x' + '33'.repeat(20);
const TOKEN_B = '0x' + '44'.repeat(20);
const V3_EURC_ETH = '0x1abaea1f7c830bd89acc67ec4af516284b1bc33c';
const V3_EURC_BASE = '0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42';
const LOGIC = '0x' + '55'.repeat(20);
const PK = '0x' + 'ab'.repeat(32);
const WALLET = privateKeyToAccount(PK);
const CHANNELS = ['shop-000001', 'shop-000002', 'shop-000003'];
const PATHS = CHANNELS.map(orderToPath);
const RPC_URL = 'https://rpc.mock.invalid/56';
const CHAIN_ID = '56';
const UNIT = 10n ** 18n;

function baseEnv(extra = {}) {
  return {
    TREASURY,
    CHAIN_IDS: CHAIN_ID,
    CHANNEL_ORDERS: CHANNELS.join(','),
    MIN_SWEEP: JSON.stringify({ [NATIVE]: '0.01', [TOKEN_A]: '1', [TOKEN_B]: '2' }),
    RPC_URL_56: RPC_URL,
    IMPUTATIONS_56: HUB,
    MAX_GAS_PRICE_WEI: '50000000000',
    GAS_BUFFER_X10: '12',
    MAX_TX_PER_TICK: '1',
    WALLET_GAS_RESERVE_X: '3',
    DEFAULT_GAS: '200000',
    TICK_LOCK_SECONDS: '1',
    DRY_RUN: 'false',
    SWEEP_PRIVATE_KEY: PK,
    INTERNAL_TICK_TOKEN: 'unit-tick-token',
    ...extra,
  };
}

function makeRpc(options = {}) {
  const state = {
    chainId: options.chainId ?? '0x38',
    logic: options.logic ?? LOGIC,
    auth: options.auth ?? zeroAddress,
    gasPrice: options.gasPrice ?? 2n * 10n ** 9n,
    estimateGas: options.estimateGas ?? 200000n,
    estimateError: options.estimateError ?? null,
    simulateOk: options.simulateOk ?? true,
    walletBalance: options.walletBalance ?? 100n * UNIT,
    pendingNonce: options.pendingNonce ?? 7n,
    latestNonce: options.latestNonce ?? 7n,
    sendError: options.sendError ?? null,
    txCount: 0,
    sent: [],
    calls: [],
    balances: options.balances ?? new Map([
      [NATIVE, new Map([[PATHS[0], 2n * UNIT]])],
      [TOKEN_A, new Map([[PATHS[0], 10n * UNIT], [PATHS[1], 0n]])],
      [TOKEN_B, new Map([[PATHS[2], 8n * UNIT]])],
    ]),
    receipts: options.receipts ?? new Map(),
  };
  const encodeResult = (value) => encodeAbiParameters([{ type: 'bytes' }], [value]);
  const rpcCall = async (method, params = []) => {
    state.calls.push({ method, params });
    switch (method) {
      case 'eth_getBlockByNumber': return { number: '0x10', hash: '0x' + '21'.repeat(32), timestamp: '0x1' };
      case 'eth_chainId': return state.chainId;
      case 'eth_gasPrice': return '0x' + state.gasPrice.toString(16);
      case 'eth_getBalance': return '0x' + state.walletBalance.toString(16);
      case 'eth_getTransactionCount': return '0x' + (params[1] === 'pending' ? state.pendingNonce : state.latestNonce).toString(16);
      case 'eth_estimateGas':
        if (state.estimateError) throw new Error(state.estimateError);
        return '0x' + state.estimateGas.toString(16);
      case 'eth_call': {
        const data = String(params[0]?.data ?? '');
        if (data.startsWith(LEAN_SELECTOR)) {
          if (!state.simulateOk) throw new Error('execution reverted: collect closed');
          return '0x';
        }
        if (data.startsWith('0x9ccfa66f')) {
          return encodeAbiParameters([{ type: 'address' }], [state.logic]);
        }
        if (data.startsWith('0x4b1dcfeb')) {
          return encodeAbiParameters(
            [{ type: 'tuple', components: [{ type: 'address' }, { type: 'uint64' }, { type: 'bool' }, { type: 'bool' }, { type: 'address' }] }],
            [[state.auth, 0, false, false, state.auth]],
          );
        }
        if (data.startsWith('0x313ce567')) {
          return encodeAbiParameters([{ type: 'uint8' }], [options.decimals ?? 18]);
        }
        if (data.startsWith('0xebbc6bfb') || data.startsWith('0x' + keccak256(toHex('gettokensreceiveds(address,(address,bytes32[])[])')).slice(2, 10))) {
          const [, queries] = decodeFunctionData({ abi: ABI, data }).args;
          const groups = queries.map(({ token, paths }) => {
            const accountinfos = paths.map(path => {
              const balance = state.balances.get(token.toLowerCase())?.get(path) ?? 0n;
              return { path, token, account: WALLET.address, balance, paid_total: 0n, received: balance };
            });
            return { accountinfos, total_received: accountinfos.reduce((sum, row) => sum + row.received, 0n) };
          });
          options.changeReceipts?.(groups);
          return encodeAbiParameters(
            [{ type: 'tuple[]', components: [
              { type: 'tuple[]', name: 'accountinfos', components: [
                { type: 'bytes32', name: 'path' }, { type: 'address', name: 'token' }, { type: 'address', name: 'account' },
                { type: 'uint256', name: 'balance' }, { type: 'uint256', name: 'paid_total' }, { type: 'uint256', name: 'received' },
              ] },
              { type: 'uint256', name: 'total_received' },
            ] }],
            [groups],
          );
        }
        throw new Error('unexpected eth_call selector ' + data.slice(0, 10));
      }
      case 'eth_sendRawTransaction': {
        if (state.sendError) throw new Error(state.sendError);
        state.txCount += 1;
        const txHash = '0x' + String(state.txCount).padStart(64, '0');
        state.sent.push({ txHash, raw: params[0] });
        return txHash;
      }
      case 'eth_getTransactionReceipt':
        return state.receipts.get(params[0]) ?? null;
      default:
        throw new Error('unexpected RPC ' + method);
    }
  };
  return { state, rpcCall };
}

function mockFetch(rpcCall) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    const result = await rpcCall(body.method, body.params);
    return Response.json({ jsonrpc: '2.0', id: body.id, result });
  };
}

function leanReceipt({ treasury = TREASURY, token, swept = 10n * UNIT, paidOut = swept, helperEth = 0n, paths = [PATHS[0]], hub = HUB, status = '0x1' } = {}) {
  const data = encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes32[]' }],
    [swept, paidOut, helperEth, paths],
  );
  const topic = (addr) => '0x' + addr.toLowerCase().padStart(64, '0');
  return {
    to: hub,
    status,
    logs: [{ address: hub, topics: [LEAN_COLLECT_TOPIC, topic(treasury), topic(token)], data }],
  };
}

async function withMockRpc(options, fn, hooks = {}) {
  const { state, rpcCall } = makeRpc(options);
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (hooks.fetch) return hooks.fetch(url, init, mockFetch(rpcCall));
    return mockFetch(rpcCall)(url, init);
  };
  try {
    return await fn({ state, rpcCall });
  } finally {
    globalThis.fetch = orig;
  }
}

function cfg(env = baseEnv()) {
  return loadConfig(env);
}

test('encodeCollectLean: zero-advance selector 0xd8af2e8f and six exact args', () => {
  const data = encodeCollectLean(TREASURY, TOKEN_A, [PATHS[0], PATHS[1]]);
  assert.equal(data.slice(0, 10), LEAN_SELECTOR);
  assert.equal(LEAN_SELECTOR, '0xd8af2e8f');
  const { functionName, args } = decodeFunctionData({ abi: ABI, data });
  assert.equal(functionName, 'collectLean');
  assert.equal(args[0].toLowerCase(), TREASURY);
  assert.equal(args[1].toLowerCase(), TOKEN_A);
  assert.deepEqual(args[2], [PATHS[0], PATHS[1]]);
  assert.equal(args[3], 0n);
  assert.equal(args[4], 0n);
  assert.equal(args[5], 0n);
  assert.equal(LEAN_COLLECT_TOPIC, keccak256(toHex('LeanCollect(address,address,uint256,uint256,uint256,bytes32[])')));
});

test('leanCollectEvents: valid LeanCollect only, treasury/token/hub checked', () => {
  const receipt = leanReceipt({ token: TOKEN_A, swept: 10n * UNIT, paidOut: 10n * UNIT, paths: [PATHS[0]] });
  const ok = leanCollectEvents(receipt, { hub: HUB, treasury: TREASURY, token: TOKEN_A, paths: [PATHS[0]] });
  assert.equal(ok.length, 1);
  assert.equal(ok[0].paidOut, 10n * UNIT);
  assert.equal(leanCollectEvents(receipt, { hub: HUB, treasury: TOKEN_B }).length, 0);
  assert.equal(leanCollectEvents(receipt, { hub: HUB, token: TOKEN_B }).length, 0);
  assert.equal(leanCollectEvents(receipt, { hub: TOKEN_A }).length, 0);
  assert.equal(leanCollectEvents({ ...receipt, logs: [] }, { hub: HUB }).length, 0);
  assert.equal(leanCollectEvents({ status: '0x1', logs: [] }, { hub: HUB }).length, 0);
});

test('buildLeanGroups: dedupe paths, exclude empty, exclude V3-only tokens', () => {
  assert.equal(isV3OnlyToken(1, V3_EURC_ETH), true);
  assert.equal(isV3OnlyToken(8453, V3_EURC_BASE), true);
  assert.equal(isV3OnlyToken(56, TOKEN_A), false);
  assert.equal(isV3OnlyToken('56', NATIVE), false);
  const chain = { rpcUrl: RPC_URL, imputations: HUB };
  const groups = buildLeanGroups(cfg(), 1, chain, new Map([
    [TOKEN_A, { paths: [PATHS[0], PATHS[0], PATHS[1]], total: 10n * UNIT }],
    [V3_EURC_ETH, { paths: [PATHS[0]], total: 5n * UNIT }],
  ]));
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].paths, [PATHS[0], PATHS[1]]);
  assert.equal(groupKey(groups[0]), `1:${HUB.toLowerCase()}:${TREASURY}:${TOKEN_A}`);
});

test('checkLeanImplementation: rejects missing collectLean routing', async () => {
  await withMockRpc({ logic: zeroAddress }, async ({ rpcCall }) => {
    assert.equal(await checkLeanImplementation(RPC_URL, HUB), zeroAddress);
  });
  await withMockRpc({ logic: LOGIC }, async ({ rpcCall }) => {
    assert.equal(await checkLeanImplementation(RPC_URL, HUB), LOGIC);
  });
});

test('single token: real calldata estimateGas and zero advance', async () => {
  await withMockRpc({}, async ({ state }) => {
    const c = cfg();
    const chain = resolveChain(c, CHAIN_ID);
    const group = buildLeanGroups(c, CHAIN_ID, chain, new Map([
      [TOKEN_A, { paths: [PATHS[0]], total: 10n * UNIT }],
    ]))[0];
    const out = await sweepGroup(baseEnv(), c, WALLET, group, 18);
    assert.equal(out.status, 'swept');
    assert.equal(out.sent.length, 1);
    assert.equal(out.sent[0].gasAdvance, '0');
    assert.deepEqual(out.sent[0].tokens, [TOKEN_A]);
    const estimate = state.calls.find((x) => x.method === 'eth_estimateGas');
    const { data } = decodeFunctionData({ abi: ABI, data: estimate.params[0].data });
    assert.equal(data, undefined);
    assert.equal(estimate.params[0].data.slice(0, 10), LEAN_SELECTOR);
    assert.equal(estimate.params[0].value, '0x0');
    assert.equal(state.sent.length, 1);
  });
});

test('incomplete or inconsistent receipts stop a batch before signing', async () => {
  for (const changeReceipts of [
    groups => groups.pop(),
    groups => groups[0].accountinfos.pop(),
    groups => groups[0].total_received++,
    groups => groups[0].accountinfos[0].paid_total++,
  ]) {
    await withMockRpc({ changeReceipts }, async ({ state }) => {
      const env = baseEnv();
      await assert.rejects(sweepChain(env, cfg(env), WALLET, CHAIN_ID), RangeError);
      assert.equal(state.txCount, 0);
      assert.equal(state.sent.length, 0);
    });
  }
});

test('DRY_RUN signs nothing and broadcasts nothing', async () => {
  await withMockRpc({}, async ({ state }) => {
    const env = baseEnv({ DRY_RUN: 'true' });
    const out = await sweepChain(env, cfg(env), WALLET, CHAIN_ID);
    assert.equal(out.status, 'dry_run');
    assert.equal(out.sent.length, 0);
    assert.equal(state.txCount, 0);
    assert.equal(state.sent.length, 0);
  });
});

test('six-decimal ERC-20 uses its own balance threshold and still checks native gas reserves and caps', async () => {
  const token = '0x' + '66'.repeat(20);
  const env = baseEnv({ MIN_SWEEP: JSON.stringify({ [token]: '1' }) });
  const balances = new Map([[token, new Map([[PATHS[0], 999999n]])]]);
  await withMockRpc({ decimals: 6, balances }, async ({ state }) => {
    const run = () => sweepChain(env, cfg(env), WALLET, CHAIN_ID);
    assert.equal((await run()).status, 'below_threshold');
    balances.get(token).set(PATHS[1], 1n);
    state.walletBalance = 0n;
    assert.equal((await run()).status, 'gas_reserve');
    state.walletBalance = UNIT;
    state.gasPrice = 60000000000n;
    assert.equal((await run()).status, 'gas_price_cap');
    assert.equal(state.txCount, 0);
    state.gasPrice = 2000000000n;
    const out = await run();
    assert.equal(out.status, 'swept');
    assert.equal(out.sent[0].totalByToken[token], '1000000');
    assert.deepEqual(out.sent[0].paths, PATHS.slice(0, 2));
    assert.equal(state.txCount, 1);
  });
});

test('only the treasury or its authorized operator may sweep when collect_auth is set', async () => {
  const env = baseEnv({ DRY_RUN: 'true' });
  await withMockRpc({ auth: TREASURY }, async ({ state }) => {
    const run = (address) => sweepChain(env, cfg(env), { address }, CHAIN_ID);
    assert.equal((await run(WALLET.address)).status, 'auth_denied');
    state.auth = TOKEN_B;
    assert.equal((await run(TREASURY)).status, 'dry_run');
    assert.equal((await run(TOKEN_B)).status, 'dry_run');
    assert.equal(state.txCount, 0);
  });
});

test('gas price cap, gas reserve, simulate revert and implementation unverified stop that token', async () => {
  await withMockRpc({ gasPrice: 60n * 10n ** 9n }, async () => {
    const env = baseEnv();
    const out = await sweepChain(env, cfg(env), WALLET, CHAIN_ID);
    assert.equal(out.status, 'gas_price_cap');
    assert.equal(out.sent.length, 0);
  });
  await withMockRpc({ walletBalance: 100000n }, async () => {
    const env = baseEnv();
    const out = await sweepChain(env, cfg(env), WALLET, CHAIN_ID);
    assert.equal(out.status, 'gas_reserve');
    assert.equal(out.sent.length, 0);
  });
  await withMockRpc({ estimateError: 'revert', simulateOk: false }, async () => {
    const env = baseEnv();
    const out = await sweepChain(env, cfg(env), WALLET, CHAIN_ID);
    assert.equal(out.status, 'simulate_revert');
    assert.equal(out.sent.length, 0);
  });
  await withMockRpc({ logic: zeroAddress }, async () => {
    const env = baseEnv();
    const out = await sweepChain(env, cfg(env), WALLET, CHAIN_ID);
    assert.equal(out.status, 'implementation_unverified');
    assert.equal(out.sent.length, 0);
  });
  await withMockRpc({ auth: TOKEN_B }, async () => {
    const env = baseEnv();
    const out = await sweepChain(env, cfg(env), WALLET, CHAIN_ID);
    assert.equal(out.status, 'auth_denied');
    assert.equal(out.sent.length, 0);
  });
});

test('native cost check uses collectible amount, no old protocol fee deduction', async () => {
  await withMockRpc({
    balances: new Map([[NATIVE, new Map([[PATHS[0], 1000000000000000n]])]]),
    estimateGas: 2000000n,
    gasPrice: 60n * 10n ** 9n,
    walletBalance: 100n * UNIT,
  }, async () => {
    const env = baseEnv({ MIN_SWEEP: JSON.stringify({ [NATIVE]: '0.0000001' }), MAX_GAS_PRICE_WEI: '100000000000' });
    const chain = resolveChain(cfg(env), CHAIN_ID);
    const group = buildLeanGroups(cfg(env), CHAIN_ID, chain, new Map([[NATIVE, { paths: [PATHS[0]], total: 1000000000000000n }]]))[0];
    const pf = await preflightLeanGroup(env, cfg(env), chain, WALLET, group, 18);
    assert.equal(pf.status, 'unprofitable');
    assert.match(pf.reason, /缓冲/);
  });
  await withMockRpc({
    balances: new Map([[NATIVE, new Map([[PATHS[0], 2n * UNIT]])]]),
    estimateGas: 200000n,
  }, async ({ state }) => {
    const env = baseEnv();
    const out = await sweepChain(env, cfg(env), WALLET, CHAIN_ID);
    assert.equal(out.status, 'swept');
    assert.equal(out.sent[0].totalByToken[NATIVE], (2n * UNIT).toString());
    assert.equal(state.txCount, 1);
  });
});

test('nonce mismatch stops broadcast', async () => {
  await withMockRpc({ pendingNonce: 8n, latestNonce: 7n }, async ({ state }) => {
    const env = baseEnv();
    const out = await sweepChain(env, cfg(env), WALLET, CHAIN_ID);
    assert.equal(out.status, 'nonce_mismatch');
    assert.equal(state.txCount, 0);
  });
});

test('maxTxPerTick rotates qualifying tokens across rounds and first-token failure does not block later rounds', async () => {
  await withMockRpc({}, async ({ state }) => {
    const env = baseEnv();
    const c = cfg(env);
    const chain = resolveChain(c, CHAIN_ID);
    const q = new Map([
      [TOKEN_A, { paths: [PATHS[0]], total: 10n * UNIT }],
      [TOKEN_B, { paths: [PATHS[2]], total: 8n * UNIT }],
      [NATIVE, { paths: [PATHS[0]], total: 2n * UNIT }],
    ]);
    const all = buildLeanGroups(c, CHAIN_ID, chain, q);
    assert.equal(all.length, 3);
    const seen = [];
    for (let cursor = 0; cursor < 3; cursor++) {
      const out = await sweepChain(env, c, WALLET, CHAIN_ID, { maxTx: 1, cursor, rotate: true });
      assert.equal(out.sent.length, 1);
      seen.push(out.sent[0].tokens[0]);
    }
    assert.deepEqual(new Set(seen), new Set([TOKEN_A, TOKEN_B, NATIVE]));
    assert.equal(state.txCount, 3);
  });

  await withMockRpc({
    balances: new Map([
      [TOKEN_A, new Map([[PATHS[0], 10n * UNIT]])],
      [TOKEN_B, new Map([[PATHS[2], 8n * UNIT]])],
    ]),
  }, async ({ state }) => {
    const env = baseEnv();
    const first = await sweepChain(env, cfg(env), WALLET, CHAIN_ID, { maxTx: 1, cursor: 0, rotate: true });
    assert.equal(first.status, 'swept');
    state.balances.get(TOKEN_A).set(PATHS[0], 0n);
    const second = await sweepChain(env, cfg(env), WALLET, CHAIN_ID, { maxTx: 1, cursor: 1, rotate: true });
    assert.equal(second.status, 'swept');
    assert.deepEqual(second.sent[0].tokens, [TOKEN_B]);
  });
});

test('worker: only a matching zero-advance LeanCollect receipt sends confirmation', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const events = [];
  const waitUntil = (p) => p;
  const fetchHook = async (url, init, rpcFetch) => {
    if (String(url).startsWith('https://hook.invalid')) {
      events.push(JSON.parse(init.body));
      return Response.json({ ok: true });
    }
    return rpcFetch(url, init);
  };
  for (const invalid of [
    { status: '0x1', logs: [], to: HUB },
    leanReceipt({ token: NATIVE, paths: [PATHS[1]] }),
    leanReceipt({ token: NATIVE, paths: PATHS.slice(0, 2) }),
    leanReceipt({ token: NATIVE, helperEth: 1n }),
    leanReceipt({ token: TOKEN_A }),
  ]) {
    await withMockRpc({}, async ({ state }) => {
      events.length = 0;
      resetWorkerStateForTest();
      const env = baseEnv({ WEBHOOK_URL: 'https://hook.invalid/notify', TICK_LOCK_SECONDS: '1' });
      const tick1 = await executeTick(env, { waitUntil });
      assert.equal(tick1.sweeps.length, 1);
      const tx = tick1.sweeps[0].tx;
      state.receipts.set(tx, { ...invalid, transactionHash: tx, from: WALLET.address, blockHash: '0x' + '21'.repeat(32), blockNumber: '0x10' });
      state.balances = new Map();
      now += 1100;
      const tick2 = await executeTick(env, { waitUntil });
      assert.equal(tick2.executed, true);
      assert.deepEqual(events.map(e => e.event), ['sweep_sent', 'sweep_empty']);
      assert.equal(state.txCount, 1);
    }, { fetch: fetchHook });
  }

  await withMockRpc({}, async ({ state }) => {
    resetWorkerStateForTest();
    const env = baseEnv({ WEBHOOK_URL: 'https://hook.invalid/notify', TICK_LOCK_SECONDS: '1' });
    const tick1 = await executeTick(env, { waitUntil });
    const tx = tick1.sweeps[0].tx;
    state.receipts.set(tx, { ...leanReceipt({ token: NATIVE, swept: 2n * UNIT, paidOut: 2n * UNIT, paths: [PATHS[0]] }), transactionHash: tx, from: WALLET.address, blockHash: '0x' + '21'.repeat(32), blockNumber: '0x10' });
    state.balances = new Map();
    now += 1100;
    await executeTick(env, { waitUntil });
    const confirmed = events.filter((e) => e.event === 'sweep_confirmed');
    assert.equal(confirmed.length, 1);
    assert.equal(confirmed[0].paidOut, (2n * UNIT).toString());
    assert.equal(confirmed[0].helperEth, '0');
  }, { fetch: fetchHook });
});

test('worker: pending tx blocks抢发, duplicate trigger hits tick lock', async () => {
  await withMockRpc({}, async ({ state }) => {
    resetWorkerStateForTest();
    const env = baseEnv({ TICK_LOCK_SECONDS: '60' });
    const waitUntil = () => {};
    const first = await worker.fetch(
      new Request('https://selfsweep.internal/internal/tick', {
        method: 'POST', headers: { 'x-internal-token': env.INTERNAL_TICK_TOKEN },
      }),
      env,
      { waitUntil },
    );
    assert.equal(first.status, 200);
    const j1 = await first.json();
    assert.equal(j1.sweeps.length, 1);
    const second = await worker.fetch(
      new Request('https://selfsweep.internal/internal/tick', {
        method: 'POST', headers: { 'x-internal-token': env.INTERNAL_TICK_TOKEN },
      }),
      env,
      { waitUntil },
    );
    assert.equal((await second.json()).reason, 'tick_locked');
    assert.equal(state.txCount, 1);
  });
  await withMockRpc({}, async ({ state }) => {
    resetWorkerStateForTest();
    const env = baseEnv({ TICK_LOCK_SECONDS: '1' });
    const waitUntil = () => {};
    await executeTick(env, { waitUntil });
    await new Promise(r => setTimeout(r, 1100));
    state.balances.set(TOKEN_B, new Map([[PATHS[2], 8n * UNIT]]));
    const next = await executeTick(env, { waitUntil });
    assert.equal(next.chains[0].status, 'pending_tx');
    assert.equal(state.txCount, 1);
  });
});

test('worker: dry run signs nothing, /health exposes lean method', async () => {
  await withMockRpc({}, async ({ state }) => {
    resetWorkerStateForTest();
    const env = baseEnv({ DRY_RUN: 'true' });
    const out = await executeTick(env, { waitUntil() {} });
    assert.equal(out.chains[0].status, 'dry_run');
    assert.equal(out.sweeps.length, 0);
    assert.equal(state.txCount, 0);
    const health = await worker.fetch(new Request('https://selfsweep.internal/health'), env);
    const j = await health.json();
    assert.equal(j.method, 'collectLean');
    assert.equal(j.maxTxPerTick, 1);
  });
});

test('worker: SP 78756 public executor dry run never reads a secret or enters the signing path', async () => {
  const sp = SP_CHAINS.find(chain => chain.chainId === '78756');
  await withMockRpc({ chainId: sp.chainIdHex, auth: TOKEN_B }, async ({ state }) => {
    for (const mode of ['true', undefined, '', 'False', 'false ']) {
      resetWorkerStateForTest();
      const env = {
        TREASURY,
        CHAIN_IDS: sp.chainId,
        CHANNEL_SECRET: 'shop',
        CHANNEL_FROM: '1',
        CHANNEL_TO: '3',
        MIN_SWEEP_78756: '{"native":"0.01"}',
        DRY_RUN: mode,
        EXECUTOR_ADDRESS: TOKEN_B,
      };
      Object.defineProperty(env, 'SWEEP_PRIVATE_KEY', { get() { assert.fail('unexpected access to signer key'); } });
      const out = await executeTick(env);
      assert.equal(out.chains[0].chainId, 78756);
      assert.equal(out.chains[0].status, 'dry_run');
      assert.deepEqual(out.sweeps, []);
    }
    const estimates = state.calls.filter(x => x.method === 'eth_estimateGas');
    assert.equal(estimates.length, 5);
    assert.ok(estimates.every(x => x.params[0].from.toLowerCase() === TOKEN_B));
    assert.ok(estimates.every(x => x.params[0].to.toLowerCase() === sp.hub.toLowerCase()));
    const { args } = decodeFunctionData({ abi: ABI, data: estimates[0].params[0].data });
    assert.deepEqual(args, [TREASURY, NATIVE, [PATHS[0]], 0n, 0n, 0n]);
    assert.equal(state.calls.some(x => ['eth_getTransactionCount', 'eth_sendRawTransaction'].includes(x.method)), false);
    assert.equal(state.txCount, 0);
  });
});

test('worker: malformed or missing executor configuration fails before any RPC or broadcast', async () => {
  await withMockRpc({}, async ({ state }) => {
    for (const [overrides, reason] of [
      [{ DRY_RUN: 'true', SWEEP_PRIVATE_KEY: '' }, 'executor_address_missing'],
      [{ DRY_RUN: 'true', EXECUTOR_ADDRESS: zeroAddress }, 'executor_address_invalid'],
      [{ DRY_RUN: 'true', EXECUTOR_ADDRESS: 'wrong' }, 'executor_address_invalid'],
      [{ SWEEP_PRIVATE_KEY: '', EXECUTOR_ADDRESS: TOKEN_B }, 'private_key_missing'],
      [{ SWEEP_PRIVATE_KEY: 'malformed' }, 'private_key_invalid'],
      [{ SWEEP_PRIVATE_KEY: '0x' + '00'.repeat(32) }, 'private_key_invalid'],
      [{ EXECUTOR_ADDRESS: TOKEN_B }, 'executor_address_mismatch'],
      [{ TREASURY: zeroAddress }, 'treasury_missing'],
    ]) {
      resetWorkerStateForTest();
      const out = await executeTick(baseEnv(overrides));
      assert.equal(out.result, 'not_configured');
      assert.equal(out.reason, reason);
    }
    assert.equal(state.calls.length, 0);
    resetWorkerStateForTest();
    const out = await executeTick(baseEnv({ EXECUTOR_ADDRESS: WALLET.address.toLowerCase() }));
    assert.equal(out.sweeps.length, 1);
    assert.equal(state.txCount, 1);
  });
});

test('an address without a signer cannot broadcast even when live mode is passed directly', async () => {
  await withMockRpc({}, async ({ state }) => {
    const env = baseEnv();
    const out = await sweepChain(env, cfg(env), { address: WALLET.address }, CHAIN_ID);
    assert.equal(out.status, 'signer_missing');
    assert.equal(state.txCount, 0);
  });
});

test('worker: receipt after broadcast failure preserves hash and notification', async () => {
  const events = [];
  const fetchHook = async (url, init, rpcFetch) => {
    if (String(url).startsWith('https://hook.invalid')) {
      events.push(JSON.parse(init.body));
      return Response.json({ ok: true });
    }
    return rpcFetch(url, init);
  };
  await withMockRpc({}, async ({ state }) => {
    resetWorkerStateForTest();
    const env = baseEnv({ WEBHOOK_URL: 'https://hook.invalid/notify', TICK_LOCK_SECONDS: '1' });
    const tick1 = await executeTick(env, { waitUntil: (p) => Promise.resolve(p) });
    const tx = tick1.sweeps[0].tx;
    state.receipts.set(tx, { status: '0x0', logs: [] });
    await new Promise(r => setTimeout(r, 1100));
    await executeTick(env, { waitUntil: (p) => Promise.resolve(p) });
    assert.equal(events.filter((e) => e.event === 'sweep_sent' && e.tx === tx).length, 1);
    assert.equal(events.filter((e) => e.event === 'sweep_failed' && e.tx === tx).length, 1);
  }, { fetch: fetchHook });
});

test('config: RPC_URL_56 and IMPUTATIONS_56 overrides take effect over registry', () => {
  const env = baseEnv({ RPC_URL_56: 'https://custom-bsc.invalid', IMPUTATIONS_56: '0x' + '66'.repeat(20) });
  const c = cfg(env);
  assert.equal(c.rpcUrl(CHAIN_ID), 'https://custom-bsc.invalid');
  assert.equal(c.imputations(CHAIN_ID), '0x' + '66'.repeat(20));
  const chain = resolveChain(c, CHAIN_ID);
  assert.equal(chain.rpcUrl, 'https://custom-bsc.invalid');
  assert.equal(chain.imputations, '0x' + '66'.repeat(20));
  const registryChain = resolveChain(cfg(baseEnv({ RPC_URL_56: '', IMPUTATIONS_56: '' })), CHAIN_ID);
  assert.equal(registryChain.rpcUrl, 'https://bsc-dataseed.bnbchain.org');
  assert.equal(registryChain.imputations.toLowerCase(), '0x16C171e909C29d86267150f004bdD26a6b0d2743'.toLowerCase());
});

const SP_CHAINS = [
  {
    chainId: '78756',
    chainIdHex: '0x133a4',
    hub: '0xC8E7104416d30Bd58782D373EC59B4D4066fc8f1',
    rpc: 'https://rpc-test.stapleport.com',
  },
  {
    chainId: '78753',
    chainIdHex: '0x133a1',
    hub: '0x37ebcdf8a0CE6fF4352DfA624d5a089d07E66b5d',
    rpc: 'https://rpc.stapleport.com',
  },
];
const SP78756_LOGIC = '0x9b894fb82af211dc4fcddbca38471e7a2aa7c95f';

for (const sp of SP_CHAINS) {
  test(`SP chain ${sp.chainId}: registry hub/rpc, collectLean calldata and logicOf check`, async () => {
    assert.equal(Number(sp.chainIdHex), Number(sp.chainId));
    const env = baseEnv({ CHAIN_IDS: sp.chainId });
    const c = cfg(env);
    const chain = resolveChain(c, sp.chainId);
    assert.ok(chain, `registry must resolve chain ${sp.chainId}`);
    assert.equal(chain.imputations.toLowerCase(), sp.hub.toLowerCase());
    assert.equal(chain.rpcUrl, sp.rpc);

    const data = encodeCollectLean(TREASURY, TOKEN_A, [PATHS[0], PATHS[1]]);
    assert.equal(data.slice(0, 10), '0xd8af2e8f');
    const decoded = decodeFunctionData({ abi: ABI, data });
    assert.equal(decoded.functionName, 'collectLean');

    await withMockRpc({ chainId: sp.chainIdHex, logic: SP78756_LOGIC }, async ({ state }) => {
      assert.equal(
        (await checkLeanImplementation(chain.rpcUrl, chain.imputations)).toLowerCase(),
        SP78756_LOGIC,
      );
      const logicCall = state.calls.find((x) => x.method === 'eth_call' && String(x.params[0]?.data).startsWith('0x9ccfa66f'));
      assert.ok(logicCall, 'logicOf call must be issued');
      assert.equal(logicCall.params[0].to.toLowerCase(), sp.hub.toLowerCase());
    });
  });
}
