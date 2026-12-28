import test from 'node:test';
import assert from 'node:assert/strict';
import { keccak256 } from 'viem';
import { createMerchantDispatch } from '../src/portable/worker-kit/merchant-dispatch.js';

const day = 86400000;
const raw = '0xfacade0011';
const tx = keccak256(raw);
const blockHash = '0x' + 'ac'.repeat(32);
const token = '0x' + '00'.repeat(20);
const sent = {
  chainId: 56, account: '0x' + '11'.repeat(20), hub: '0x' + '22'.repeat(20),
  treasury: '0x' + '33'.repeat(20), tokens: [token], paths: ['0x' + 'bc'.repeat(32)],
  totalByToken: { [token]: '1234' }, mode: 'lean', gasMode: 'manual', gasAdvance: '0',
  data: '0xdeadbeef', gasCostNative: '100000000000000001', nonce: 7n,
};

function operations(data) {
  return {
    async get(key) { return structuredClone(data.get(key)); },
    async put(key, value) { data.set(key, structuredClone(value)); },
    async delete(key) { return data.delete(key); },
    async list({ prefix }) {
      return structuredClone(new Map([...data].filter(([key]) => key.startsWith(prefix))));
    },
  };
}

function memory() {
  const data = new Map();
  let queue = Promise.resolve();
  return {
    ...operations(data),
    data,
    syncs: 0,
    async sync() { this.syncs++; },
    transaction(run) {
      const result = queue.then(async () => {
        if (this.retry) await run(operations(structuredClone(data)));
        const draft = structuredClone(data);
        const value = await run(operations(draft));
        if (this.rejectCommit?.(draft)) throw Error('storage unavailable');
        data.clear();
        for (const [key, row] of draft) data.set(key, row);
        return value;
      });
      queue = result.catch(() => {});
      return result;
    },
  };
}

function setup() {
  const storage = memory();
  const state = { time: day * 10, signs: 0, sends: 0 };
  const open = () => createMerchantDispatch({ storage, now: () => state.time });
  const dispatch = open();
  const input = {
    sent: structuredClone(sent),
    sign() { state.signs++; return raw; },
    broadcast(value) { state.sends++; return keccak256(value); },
  };
  const submit = overrides => dispatch.submit({ ...input, ...overrides });
  return { storage, state, open, dispatch, input, submit };
}

function evidence(record, options = {}) {
  const { chainId, tx, account, hub } = record;
  const block = { number: '0x10', hash: blockHash };
  const receipt = {
    blockNumber: block.number, blockHash, transactionHash: tx,
    from: account, to: hub, logs: [], status: '0x1', ...options.receipt,
  };
  const calls = [];
  const rpc = async (method, params) => {
    calls.push([method, ...params]);
    if (method === 'eth_chainId') return options.id ?? '0x' + chainId.toString(16);
    if (method === 'eth_getTransactionReceipt') return options.wait ? null : receipt;
    if (method === 'eth_getBlockByNumber') return params[0] === 'finalized' ? options.head ?? block : options.block ?? block;
    throw Error('unexpected method');
  };
  const verify = () => ({ event: 'sweep_confirmed', chainId, tx });
  return { sent: record, calls, rpc, verify };
}

test('registers only public transaction metadata and flushes the local hash before a single broadcast', async () => {
  const { storage, input, dispatch, submit, state } = setup();
  storage.retry = true;
  const secret = 'never-store-this';
  Object.assign(input.sent, { tx: blockHash, at: 1, raw, privateKey: secret, wallet: { secret } });
  input.sent.totalByToken.extra = secret;
  let before;
  const result = await submit({
    async broadcast(value) {
      state.sends++;
      before = { value, syncs: storage.syncs, record: await dispatch.pending('56') };
      return '0x' + tx.slice(2).toUpperCase();
    },
  });
  assert.deepEqual(before, {
    value: raw, syncs: 1, record: { ...sent, nonce: '7', tx, at: state.time, status: 'registered' },
  });
  assert.deepEqual(result, { status: 'swept', sent: [{ ...before.record, status: 'submitted' }] });
  assert.equal(state.signs, 1);
  assert.equal(state.sends, 1);
  const snapshot = JSON.stringify([...storage.data]);
  for (const value of [raw, secret, 'privateKey', 'wallet']) assert.equal(snapshot.includes(value), false);
  assert.deepEqual(await dispatch.list(), result.sent);
});

test('a preparation lease excludes concurrent callers on one chain while another chain can proceed', async () => {
  const { dispatch, open, state, input, submit } = setup();
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const first = submit({ sign() { started.resolve(); return release.promise; } });
  await started.promise;
  assert.equal((await open().submit(input)).status, 'busy');
  assert.equal(state.signs, 0);
  assert.equal((await submit({ sent: { ...sent, chainId: 1 } })).status, 'swept');
  release.resolve(raw);
  assert.equal((await first).status, 'swept');
  assert.equal((await open().submit(input)).status, 'pending_tx');
  assert.deepEqual((await dispatch.list()).map(s => s.chainId).sort(), [1, 56]);
  assert.equal(state.signs, 1);
  assert.equal(state.sends, 2);
});

test('a stalled signer cannot register or broadcast after a newer reservation', async () => {
  const { submit, state, dispatch } = setup();
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const stalled = submit({ sign() { started.resolve(); return release.promise; } });
  await started.promise;
  state.time += 180001;
  assert.equal((await submit()).status, 'swept');
  release.resolve('0xaabb');
  assert.equal((await stalled).status, 'busy');
  assert.equal((await dispatch.pending(56)).tx, tx);
  assert.equal(state.sends, 1);
});

test('failed signing releases the reservation without consuming quotas or exposing errors', async () => {
  const { dispatch, submit, state } = setup();
  for (const sign of [() => { throw Error('sensitive signer details'); }, () => '0x', () => '0x1', () => ({ raw })]) {
    assert.deepEqual(await submit({ sign }), { status: 'signing', sent: [] });
    assert.deepEqual(await dispatch.list(), []);
  }
  assert.equal(state.sends, 0);
  assert.equal((await submit({ dailyLimit: 1, minIntervalMs: day })).status, 'swept');
});

test('registration failure or missing durable acknowledgement never sends bytes to the RPC', async () => {
  const { storage, submit, dispatch, state } = setup();
  storage.rejectCommit = draft => [...draft.values()].some(row => row.tx === tx);
  await assert.rejects(submit(), /storage unavailable/);
  assert.deepEqual(await dispatch.list(), []);
  state.time += 180001;
  storage.rejectCommit = null;
  storage.sync = async () => { throw Error('flush failed'); };
  assert.deepEqual(await submit(), { status: 'submission_unknown', sent: [], hash: tx });
  assert.equal((await dispatch.pending(56)).tx, tx);
  assert.equal((await submit()).status, 'pending_tx');
  assert.equal(state.sends, 0);
});

test('a failed post-send update leaves the durable registration intact for receipt lookup', async () => {
  const { storage, submit, open, state } = setup();
  storage.rejectCommit = draft => [...draft.values()].some(row => row.status === 'submitted');
  assert.deepEqual(await submit(), { status: 'submission_unknown', sent: [], hash: tx });
  const saved = await open().pending(56);
  assert.equal(saved.status, 'registered');
  assert.equal(saved.tx, tx);
  assert.equal((await submit()).status, 'pending_tx');
  assert.equal(state.sends, 1);
  assert.equal((await open().reconcile(evidence(saved))).event, 'sweep_confirmed');
});

test('lost replies, malformed replies and different RPC hashes retain the local hash through restarts', async () => {
  for (const reply of [null, '', '0xdead', blockHash, Error('timeout ' + raw)]) {
    const { open, submit, state, input } = setup();
    const result = await submit({ broadcast() {
      state.sends++;
      if (reply instanceof Error) throw reply;
      return reply;
    } });
    assert.deepEqual(result, { status: 'submission_unknown', sent: [], hash: tx });
    const rebooted = open();
    const record = await rebooted.pending(56);
    assert.equal(record.status, 'submission_unknown');
    const waiting = evidence(record, { wait: true });
    assert.equal(await rebooted.reconcile(waiting), null);
    assert.deepEqual(waiting.calls, [['eth_chainId'], ['eth_getTransactionReceipt', tx]]);
    state.time += 9 * day;
    assert.equal((await rebooted.reconcile(waiting)).event, 'sweep_unconfirmed');
    assert.equal(await open().reconcile(waiting), null);
    assert.equal((await open().submit(input)).status, 'pending_tx');
    assert.equal(state.signs, 1);
    assert.equal(state.sends, 1);
    assert.equal((await open().reconcile(evidence(record))).event, 'sweep_confirmed');
    assert.deepEqual(await open().list(), []);
  }
});

test('rejects invalid public fields and unsafe limits before calling the signer', async () => {
  const { dispatch, submit, state } = setup();
  for (const values of [
    { chainId: 0 }, { gasAdvance: -1n }, { gasCostNative: '0' }, { nonce: 1.5 }, { account: sent.treasury },
    { tokens: [] }, { paths: ['0xa'] }, { totalByToken: {} }, { mode: 'invalid' }, { data: {} },
  ]) assert.equal((await submit({ sent: { ...sent, ...values } })).status, 'invalid_record');
  for (const limits of [
    { dailyLimit: -1 }, { minIntervalMs: '' }, { minIntervalMs: Number.MAX_SAFE_INTEGER + 1 },
    { dailyGasLimitWei: '1e18' }, { dailyGasLimitWei: 0.01 }, { dailyLimit: false },
  ]) assert.equal((await submit(limits)).status, 'invalid_limits');
  for (const limits of [{ dailyLimit: 0 }, { dailyGasLimitWei: '0' }, { dailyGasLimitWei: BigInt(sent.gasCostNative) - 1n }]) {
    assert.equal((await submit(limits)).status, 'daily_limit');
  }
  assert.deepEqual(await dispatch.list(), []);
  assert.equal(state.signs, 0);
  assert.equal(state.sends, 0);
});

test('per-chain UTC counters charge the registered estimate exactly and interval survives midnight', async () => {
  const { submit, dispatch, open, state, input } = setup();
  const cost = BigInt(sent.gasCostNative);
  state.time += day - 2000;
  const first = await submit({ dailyLimit: '1', dailyGasLimitWei: cost });
  assert.equal(first.status, 'swept');
  await dispatch.reconcile(evidence(first.sent[0]));
  const next = { ...input, sent: { ...sent, nonce: 8 }, sign: () => '0xccdd' };
  assert.equal((await open().submit({ ...next, dailyLimit: 1 })).status, 'daily_limit');
  assert.equal((await open().submit({ ...next, dailyGasLimitWei: 2n * cost - 1n })).status, 'daily_limit');
  assert.equal((await open().submit({ ...next, minIntervalMs: 1 })).status, 'interval');
  state.time += 1000;
  const second = await open().submit({ ...next, dailyLimit: 2, dailyGasLimitWei: 2n * cost, minIntervalMs: 1000 });
  assert.equal(second.status, 'swept');
  await dispatch.reconcile(evidence(second.sent[0]));
  state.time += 1000;
  assert.equal((await submit({ minIntervalMs: 1001 })).status, 'interval');
  const third = await submit({ sent: { ...sent, nonce: 9 }, sign: () => '0x99',
    dailyLimit: 1, dailyGasLimitWei: cost, minIntervalMs: 1000 });
  assert.equal(third.status, 'swept');
  assert.equal(state.sends, 3);
});

test('daily allowance is charged at registration if signing crosses midnight', async () => {
  const { dispatch, submit, state } = setup();
  state.time += day - 1;
  const first = await submit({ sign() { state.time++; return raw; } });
  assert.equal(first.sent[0].at, day * 11);
  await dispatch.reconcile(evidence(first.sent[0]));
  assert.equal((await submit({ dailyLimit: 1 })).status, 'daily_limit');
});

test('a stale nonce from the last confirmed payer never causes a second signature', async () => {
  const { dispatch, submit, state } = setup();
  const [first] = (await submit()).sent;
  await dispatch.reconcile(evidence(first));
  state.time += day;
  for (const nonce of [7, '6']) {
    assert.equal((await submit({ sent: { ...sent, nonce } })).status, 'nonce_mismatch');
  }
  assert.equal(state.signs, 1);
  assert.equal((await submit({ sent: { ...sent, nonce: 0, account: '0x' + '58'.repeat(20) },
    sign: () => '0xff' })).status, 'swept');
});

test('retains an inconsistent or non-final transaction and never calls settlement on untrusted evidence', async () => {
  const { dispatch, submit, state } = setup();
  const [record] = (await submit()).sent;
  let verified = 0;
  const verify = () => { verified++; return { event: 'sweep_confirmed', tx, chainId: 56 }; };
  const inspect = opts => dispatch.reconcile({ ...evidence(record, opts), verify });
  assert.equal(await inspect({ head: { number: '0xf' } }), null);
  assert.equal(await dispatch.reconcile({ sent: record, rpc() { throw Error('timeout'); }, verify }), null);
  assert.equal((await inspect({ id: '0x1' })).event, 'sweep_review');
  for (const bad of [
    { receipt: { transactionHash: blockHash } }, { receipt: { from: sent.hub } }, { receipt: { to: sent.account } },
    { receipt: { logs: [{ removed: true }] } }, { receipt: { logs: [{ transactionHash: blockHash }] } },
    { receipt: { logs: [{ blockHash: tx }] } }, { receipt: { blockHash: tx } }, { receipt: { status: '0x2' } },
    { block: { number: '0x11', hash: blockHash } }, { block: { number: '0x10', hash: tx } },
    { block: { number: '0x10', hash: blockHash, transactions: [blockHash] } },
    { head: { number: '0x10', hash: tx } },
  ]) assert.equal(await inspect(bad), null);
  assert.equal(verified, 0);
  assert.equal((await dispatch.pending(56)).status, 'sweep_review');
  assert.equal((await submit()).status, 'pending_tx');
  assert.equal(state.signs, 1);
});

test('finalized revert, missing settlement and inconsistent verification keep the chain locked', async () => {
  for (const [status, result, expected] of [
    ['0x0', null, 'sweep_failed'],
    ['0x1', { event: 'sweep_empty', tx, chainId: 56 }, 'sweep_empty'],
    ['0x1', { event: 'sweep_confirmed', tx: blockHash, chainId: 56 }, 'sweep_review'],
    ['0x1', { event: 'sweep_confirmed', tx, chainId: 1 }, 'sweep_review'],
  ]) {
    const { dispatch, open, submit, state } = setup();
    const [record] = (await submit()).sent;
    const opts = { ...evidence(record, { receipt: { status } }), verify: () => result };
    assert.equal((await dispatch.reconcile(opts)).event, expected);
    state.time += 2 * day;
    assert.equal(await open().reconcile(opts), null);
    assert.equal(await open().reconcile(evidence(record, { wait: true })), null);
    assert.equal((await open().pending(56)).status, expected);
    assert.equal((await submit()).status, 'pending_tx');
    assert.equal(state.signs, 1);
  }
});

test('only one finality check can unlock a record, stale completion cannot remove its successor', async () => {
  const { dispatch, open, submit } = setup();
  const [first] = (await submit()).sent;
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const opts = evidence(first);
  const old = dispatch.reconcile({ ...opts, async verify() {
    started.resolve();
    await release.promise;
    return opts.verify();
  } });
  await started.promise;
  assert.equal((await open().reconcile(opts)).event, 'sweep_confirmed');
  assert.equal(await open().reconcile(opts), null);
  const [next] = (await submit({ sent: { ...sent, nonce: 8 }, sign: () => '0x1234' })).sent;
  release.resolve();
  assert.equal(await old, null);
  assert.deepEqual(await dispatch.list(), [next]);
});
