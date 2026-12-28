import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serializeTransaction, size, toFunctionSelector } from 'viem';
import { prepareMerchantFees } from '../src/portable/worker-kit/merchant-fees.js';

const now = 1_800_000_000_000;
const price = 1_000_000n;
const gas = 240_002n;
const fee = gas * price;
const from = '0x' + '11'.repeat(20);
const to = '0x' + '22'.repeat(20);
const data = '0xd8af2e8f' + 'ab'.repeat(288);
const oracle = '0x420000000000000000000000000000000000000f';
const l1 = toFunctionSelector('getL1FeeUpperBound(uint256)');
const operator = toFunctionSelector('getOperatorFee(uint256)');
const hex = n => '0x' + n.toString(16);
const field = n => n.toString(16).padStart(64, '0');
const word = n => '0x' + field(n);
const header = n => ({
  number: hex(n), hash: word(n), timestamp: hex(now / 1000 - 100 + n),
  gasLimit: hex(30_000_000), baseFeePerGas: hex(price),
});

function fixture(chainId = 56, calldata = data) {
  const calls = [];
  const blocks = { finalized: header(60), latest: header(70) };
  const mock = {
    eth_chainId: () => hex(chainId),
    eth_getBlockByNumber: tag => blocks[tag] ?? header(Number(tag)),
    eth_getBalance: () => hex(10n ** 18n),
    eth_getTransactionCount: () => '0x3',
    eth_gasPrice: () => hex(price),
    eth_estimateGas: () => hex(200_001),
    eth_call: tx => {
      if (tx.to === oracle && tx.data.startsWith(l1)) return word(457);
      if (tx.to === oracle && tx.data.startsWith(operator)) return word(162);
      if (tx.to === to && tx.data === calldata) return '0x';
      throw new Error('unexpected call');
    },
  };
  const rpc = async (method, params) => {
    calls.push([method, params]);
    return mock[method](...params);
  };
  const input = {
    rpc, chainId, from, to, data: calldata, now: () => now, maxGasPriceWei: String(price),
    maxFeeWei: String(fee + (chainId === 8453 ? 619n : 0n)),
  };
  return { input, calls, blocks, mock };
}

const rejects = (promise, code) => assert.rejects(promise, { code, message: code });

test('CloudShop fee vector uses pinned estimates and a zero-value, exact legacy simulation on all six chains', async () => {
  for (const chainId of [1, 56, 8453, 42161, 78756, 78753]) {
    const { input, calls, mock } = fixture(chainId);
    const { transaction, recheck, ...record } = await prepareMerchantFees(input);
    const extra = chainId === 8453 ? 619n : 0n;
    assert.deepEqual(record, {
      from, nonce: '3', gas: String(gas), gasPriceWei: String(price), feeWei: String(fee + extra), extraWei: String(extra),
    });
    assert.deepEqual(transaction, { type: 'legacy', chainId, nonce: 3, gas, gasPrice: price, to, data, value: 0n });
    assert.ok(Object.isFrozen(transaction));
    assert.equal(await recheck(), transaction);
    const tx = { from, to, data, value: '0x0', gasPrice: hex(price) };
    const tag = hex(70);
    const byMethod = name => calls.filter(([method]) => method === name).map(([, params]) => params);
    assert.deepEqual(byMethod('eth_estimateGas'), [[tx, tag]]);
    const extras = chainId === 8453 ? [
      [{ to: oracle, data: l1 + field(size(serializeTransaction(transaction))) }, tag],
      [{ to: oracle, data: operator + field(gas) }, tag],
    ] : [];
    assert.deepEqual(byMethod('eth_call'), [...extras, [{ ...tx, gas: hex(gas) }, tag]]);
    for (const method of ['eth_getTransactionCount', 'eth_getBalance']) {
      const wallet = [[from, 'latest'], [from, 'pending']];
      assert.deepEqual(byMethod(method), [...wallet, ...wallet]);
    }
    assert.equal(byMethod('eth_chainId').length, 2);
    assert.equal(byMethod('eth_gasPrice').length, 2);
    assert.ok(calls.every(([method]) => Object.hasOwn(mock, method)));
  }
});

test('CloudShop Base oracle vectors include the encoded nonce and varying batch lengths', async () => {
  for (const [orders, nonce, bytes] of [[1, 0, 302], [2, 3, 334], [2, 128, 335], [10, 65_536, 593]]) {
    const { input, mock, calls } = fixture(8453, '0xd8af2e8f' + 'ab'.repeat(224 + 32 * orders));
    mock.eth_getTransactionCount = () => hex(nonce);
    const plan = await prepareMerchantFees(input);
    assert.equal((await plan.recheck()).nonce, nonce);
    const reads = calls.filter(([method, [tx]]) => method === 'eth_call' && tx.to === oracle);
    assert.equal(reads[0][1][0].data, l1 + field(bytes));
    assert.equal(plan.feeWei, '240002000619');
  }
});

test('invalid limits, actors and calldata are rejected before RPC', async () => {
  const { input, calls } = fixture();
  for (const key of ['maxGasPriceWei', 'maxFeeWei']) {
    for (const bad of ['0', 0n, -1n, '01', 1, '1e5', '', null, 1n << 256n, String(1n << 256n)]) {
      await rejects(prepareMerchantFees({ ...input, [key]: bad }), 'invalid_limits');
    }
  }
  for (const bad of [{ chainId: 0 }, { chainId: 1.1 }, { to: '0x' }, { data: '0x' }, { data: '0x123456789' }]) {
    await rejects(prepareMerchantFees({ ...input, ...bad }), 'invalid_transaction');
  }
  for (const bad of [to, '0x' + '0'.repeat(40), null]) {
    await rejects(prepareMerchantFees({ ...input, from: bad }), 'gas_wallet');
  }
  assert.equal(calls.length, 0);
});

test('Base includes the L1 upper bound and operator fee in both funds checks and the cap', async () => {
  const { input, mock } = fixture(8453);
  await rejects(prepareMerchantFees({ ...input, maxFeeWei: fee + 618n }), 'fee_cap');
  for (const tag of ['latest', 'pending']) {
    mock.eth_getBalance = (_, at) => hex(fee + (at === tag ? 618n : 619n));
    await rejects(prepareMerchantFees(input), 'insufficient_gas');
  }
  mock.eth_getBalance = () => hex(fee + 619n);
  const original = mock.eth_call;
  for (const [selector, invalid] of [[l1, word(0)], [l1, '0x'], [l1, '0x1'], [operator, '0x01']]) {
    mock.eth_call = tx => tx.data.startsWith(selector) ? invalid : original(tx);
    await rejects(prepareMerchantFees(input), 'base_fee');
  }
  mock.eth_call = tx => tx.data.startsWith(operator) ? word(0) : original(tx);
  assert.equal((await prepareMerchantFees(input)).extraWei, '457');
});

test('fee estimates fail closed on pending transactions, malformed RPC, and bad simulations', async () => {
  for (const [method, answer, code] of [
    ['eth_chainId', () => hex(1), 'chain_changed'],
    ['eth_getTransactionCount', (_, tag) => tag === 'pending' ? '0x4' : '0x3', 'pending_nonce'],
    ['eth_getTransactionCount', () => hex(2n ** 60n), 'pending_nonce'],
    ['eth_getBalance', () => '0x0', 'insufficient_gas'],
    ['eth_gasPrice', () => '0x0', 'gas_price'],
    ['eth_gasPrice', () => hex(price + 1n), 'gas_price'],
    ['eth_gasPrice', () => '0x01', 'rpc'],
    ['eth_getBalance', () => hex(1n << 256n), 'rpc'],
    ['eth_estimateGas', () => hex(20_999), 'simulation'],
    ['eth_estimateGas', () => hex(25_000_001), 'simulation'],
    ['eth_estimateGas', () => { throw Error('private rpc response'); }, 'simulation'],
    ['eth_call', () => word(1), 'simulation'],
    ['eth_call', () => { throw Error('private rpc response'); }, 'simulation'],
    ['eth_chainId', () => { throw Error('private rpc response'); }, 'rpc'],
  ]) {
    const { input, mock } = fixture();
    mock[method] = answer;
    await rejects(prepareMerchantFees(input), code);
  }
  const { input, blocks } = fixture();
  blocks.latest.baseFeePerGas = hex(price + 1n);
  await rejects(prepareMerchantFees(input), 'gas_price');
  blocks.latest.baseFeePerGas = null;
  blocks.latest.gasLimit = hex(gas - 1n);
  await rejects(prepareMerchantFees(input), 'simulation');
});

test('SP accepts idle heads and a 1 wei bid floor, but still checks block identity and base fee', async () => {
  for (const chainId of [78753, 78756]) {
    const { input, mock, blocks } = fixture(chainId);
    input.now = () => now + 86_400_000;
    mock.eth_gasPrice = () => '0x0';
    blocks.latest.baseFeePerGas = '0x0';
    const plan = await prepareMerchantFees({ ...input, maxGasPriceWei: 1n, maxFeeWei: gas });
    assert.equal((await plan.recheck()).gasPrice, 1n);
    blocks.latest.baseFeePerGas = '0x2';
    await rejects(plan.recheck(), 'gas_price');
    blocks[hex(60)] = { ...header(60), hash: word(1000) };
    await rejects(plan.recheck(), 'chain_changed');
  }
});

test('public chains enforce CloudShop finality age, clock skew, canonical hashes and header ordering', async () => {
  for (const chainId of [1, 56, 8453, 42161]) {
    const { input, blocks } = fixture(chainId);
    const skew = chainId === 56 ? 15 : 0;
    const age = chainId === 56 ? 90 : 1800;
    await rejects(prepareMerchantFees({ ...input, now: () => now + 61_000 }), 'chain_stale');
    blocks.latest.timestamp = hex(now / 1000 + skew + 1);
    await rejects(prepareMerchantFees(input), 'chain_stale');
    blocks.latest = header(70);
    blocks.finalized.timestamp = hex(now / 1000 - age - 1);
    await rejects(prepareMerchantFees(input), 'chain_stale');
    blocks.finalized = header(71);
    await rejects(prepareMerchantFees(input), 'chain_stale');
    blocks.finalized = { ...header(60), hash: word(70) };
    await rejects(prepareMerchantFees(input), 'chain_changed');
    blocks.finalized.hash = word(0);
    await rejects(prepareMerchantFees(input), 'rpc');
    blocks.finalized = header(70);
    const plan = await prepareMerchantFees(input);
    assert.equal(await plan.recheck(), plan.transaction);
  }
});

test('recheck catches a reorg, delay, switch of chain and last-minute wallet changes', async () => {
  for (const [method, answer, code] of [
    ['eth_chainId', () => hex(1), 'chain_changed'],
    ['eth_getTransactionCount', () => '0x4', 'pending_nonce'],
    ['eth_getTransactionCount', (_, tag) => tag === 'pending' ? '0x4' : '0x3', 'pending_nonce'],
    ['eth_getBalance', (_, tag) => hex(tag === 'latest' ? fee - 1n : fee), 'insufficient_gas'],
    ['eth_getBalance', (_, tag) => hex(tag === 'pending' ? fee - 1n : fee), 'insufficient_gas'],
    ['eth_gasPrice', () => hex(price + 1n), 'gas_price'],
  ]) {
    const { input, mock } = fixture();
    const plan = await prepareMerchantFees({ ...input, maxGasPriceWei: price + 1n });
    mock[method] = answer;
    await rejects(plan.recheck(), code);
  }
  for (const height of [60, 70]) {
    const { input, blocks } = fixture();
    const plan = await prepareMerchantFees(input);
    blocks[hex(height)] = { ...header(height), hash: word(500) };
    await rejects(plan.recheck(), 'chain_changed');
  }
  const { input } = fixture();
  let at = now;
  const plan = await prepareMerchantFees({ ...input, now: () => at });
  at += 51_000;
  await rejects(plan.recheck(), 'chain_stale');
});

test('a newer head must still cover the original transaction, simulation and Base budget', async () => {
  const { input, blocks, mock, calls } = fixture(8453);
  const plan = await prepareMerchantFees(input);
  blocks.latest = header(71);
  await plan.recheck();
  assert.equal(calls.filter(([method, [, tag]]) => method === 'eth_call' && tag === hex(71)).length, 3);
  blocks.latest.gasLimit = hex(gas - 1n);
  await rejects(plan.recheck(), 'simulation');
  blocks.latest = { ...header(71), baseFeePerGas: hex(price + 1n) };
  await rejects(plan.recheck(), 'gas_price');
  blocks.latest = header(71);
  const original = mock.eth_call;
  mock.eth_call = tx => tx.data.startsWith(l1) ? word(458) : original(tx);
  await rejects(plan.recheck(), 'fee_cap');
  mock.eth_call = tx => tx.to === oracle ? original(tx) : word(1);
  await rejects(plan.recheck(), 'simulation');
});

test('recheck the exact calldata estimate and reserve the upper budget on a verified lean cycle', async () => {
  const { input, mock } = fixture(78756);
  mock.eth_estimateGas = () => hex(544296);
  const meter = { measuredGas: 544296n, estimatedGas: 544320n };
  const maxFeeWei = 653184n * price;
  const plan = await prepareMerchantFees({ ...input, meter, maxFeeWei });
  assert.equal(plan.transaction.gas, 653184n);
  assert.equal((await plan.recheck()).gas, 653184n);
  await rejects(prepareMerchantFees({ ...input, meter, maxFeeWei: maxFeeWei - 1n }), 'fee_cap');
  for (const wrong of [{ ...meter, measuredGas: 544308n }, { ...meter, estimatedGas: 544295n },
    { ...meter, estimatedGas: 544297n }, { ...meter, estimatedGas: 600000n }, {}, null]) {
    await rejects(prepareMerchantFees({ ...input, meter: wrong, maxFeeWei }), 'quote_unstable');
  }
});
