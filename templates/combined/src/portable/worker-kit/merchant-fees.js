import { serializeTransaction, size } from 'viem';

const BASE_ORACLE = '0x420000000000000000000000000000000000000f';
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const hex = value => '0x' + value.toString(16);
const isSP = chainId => chainId === 78756 || chainId === 78753;
const isAddress = value => typeof value === 'string' && /^0x(?!0{40}$)[\da-fA-F]{40}$/.test(value);

function check(condition, code) {
  if (!condition) throw Object.assign(new Error(code), { code });
}

function quantity(value, code = 'rpc') {
  check(typeof value === 'string' && /^0x(0|[1-9a-f][\da-f]{0,63})$/i.test(value), code);
  return BigInt(value);
}

function limit(value) {
  check(typeof value === 'bigint' || (typeof value === 'string' && /^[1-9]\d{0,77}$/.test(value)), 'invalid_limits');
  const n = BigInt(value);
  check(n > 0n && n < 1n << 256n, 'invalid_limits');
  return n;
}

function reader(rpc) {
  return async (method, params, code = 'rpc') => {
    try {
      return await rpc(method, params);
    } catch {
      throw Object.assign(new Error(code), { code });
    }
  };
}

async function block(read, tag) {
  const raw = await read('eth_getBlockByNumber', [tag, false]);
  const height = quantity(raw?.number);
  const time = Number(quantity(raw.timestamp)) * 1000;
  check(height > 0n && height <= MAX_SAFE && Number.isSafeInteger(time) && time > 0 &&
    typeof raw.hash === 'string' && /^0x(?!0{64}$)[\da-f]{64}$/i.test(raw.hash), 'rpc');
  return {
    height, time, tag: raw.number, hash: raw.hash.toLowerCase(),
    gasLimit: raw.gasLimit, baseFee: raw.baseFeePerGas,
  };
}

function same(a, b) {
  check(a.height === b.height && a.time === b.time && a.hash === b.hash, 'chain_changed');
}

function checkHeads(chainId, final, latest, now) {
  check(final.height <= latest.height && final.time <= latest.time, 'chain_stale');
  if (final.height === latest.height) same(final, latest);
  else check(final.hash !== latest.hash, 'chain_changed');
  if (isSP(chainId)) return;
  const at = now();
  const bsc = chainId === 56;
  check(Number.isSafeInteger(at) && at > 0 && latest.time >= at - 90_000 &&
    latest.time <= at + (bsc ? 15_000 : 0) && final.time >= at - (bsc ? 90_000 : 1_800_000), 'chain_stale');
}

async function wallet(read, chainId, from, priceLimit, fee) {
  const [confirmed, pending, balance, available, bid] = (await Promise.all([
    read('eth_getTransactionCount', [from, 'latest']),
    read('eth_getTransactionCount', [from, 'pending']),
    read('eth_getBalance', [from, 'latest']),
    read('eth_getBalance', [from, 'pending']),
    read('eth_gasPrice', []),
  ])).map(value => quantity(value));
  const gasPrice = bid === 0n && isSP(chainId) ? 1n : bid;
  check(gasPrice > 0n && gasPrice <= priceLimit, 'gas_price');
  check(confirmed === pending && confirmed <= MAX_SAFE, 'pending_nonce');
  const funds = balance < available ? balance : available;
  check(funds >= (fee ?? 21000n * gasPrice), 'insufficient_gas');
  return { nonce: Number(confirmed), gasPrice, funds };
}

async function baseExtra(read, transaction, tag) {
  async function quote(selector, value) {
    const data = selector + value.toString(16).padStart(64, '0');
    const raw = await read('eth_call', [{ to: BASE_ORACLE, data }, tag], 'base_fee');
    check(typeof raw === 'string' && /^0x[\da-f]{64}$/i.test(raw), 'base_fee');
    return BigInt(raw);
  }
  const [l1, operator] = await Promise.all([
    quote('0xf1c7a58b', size(serializeTransaction(transaction))),
    quote('0x275aedd2', transaction.gas),
  ]);
  check(l1 > 0n, 'base_fee');
  return l1 + operator;
}

export async function prepareMerchantFees({
  rpc, chainId, from, to, data, maxGasPriceWei, maxFeeWei, meter, now = Date.now,
} = {}) {
  const priceLimit = limit(maxGasPriceWei);
  const feeLimit = limit(maxFeeWei);
  check(typeof rpc === 'function' && typeof now === 'function', 'rpc');
  check(Number.isSafeInteger(chainId) && chainId > 0 && isAddress(to) &&
    typeof data === 'string' && /^0x(?:[\da-fA-F]{2}){4,}$/.test(data), 'invalid_transaction');
  check(isAddress(from) && from.toLowerCase() !== to.toLowerCase(), 'gas_wallet');
  const read = reader(rpc);
  const [id, final, latest, { nonce, gasPrice, funds }] = await Promise.all([
    read('eth_chainId', []), block(read, 'finalized'), block(read, 'latest'),
    wallet(read, chainId, from, priceLimit),
  ]);
  check(id === hex(chainId), 'chain_changed');
  checkHeads(chainId, final, latest, now);
  check(latest.baseFee == null || quantity(latest.baseFee) <= gasPrice, 'gas_price');
  const tx = { from, to, value: '0x0', data, gasPrice: hex(gasPrice) };
  const estimate = await read('eth_estimateGas', [{ ...tx }, latest.tag], 'simulation');
  const used = quantity(estimate, 'simulation');
  let budgetGas = used;
  if (meter !== undefined) {
    check(meter?.measuredGas === used && typeof meter.estimatedGas === 'bigint' &&
      meter.estimatedGas >= used && meter.estimatedGas - used <= 64n * 12n &&
      (meter.estimatedGas - used) % 12n === 0n, 'quote_unstable');
    budgetGas = meter.estimatedGas;
  }
  const gas = (budgetGas * 120n + 99n) / 100n;
  check(used >= 21000n && gas <= 30_000_000n && gas <= quantity(latest.gasLimit), 'simulation');
  const transaction = Object.freeze({ type: 'legacy', chainId, nonce, gas, gasPrice, to, value: 0n, data });
  const extra = chainId === 8453 ? await baseExtra(read, transaction, latest.tag) : 0n;
  const fee = gas * gasPrice + extra;
  check(fee <= feeLimit, 'fee_cap');
  check(funds >= fee, 'insufficient_gas');

  async function simulate(tag) {
    const result = await read('eth_call', [{ ...tx, gas: hex(gas) }, tag], 'simulation');
    check(result === '0x', 'simulation');
  }
  await simulate(latest.tag);

  async function recheck() {
    const [network, anchor, tip, current] = await Promise.all([
      read('eth_chainId', []), block(read, final.tag),
      final.tag === latest.tag ? null : block(read, latest.tag), block(read, 'latest'),
    ]);
    check(network === id, 'chain_changed');
    same(final, anchor);
    same(latest, tip ?? anchor);
    checkHeads(chainId, latest, current, now);
    check(current.baseFee == null || quantity(current.baseFee) <= gasPrice, 'gas_price');
    check(gas <= quantity(current.gasLimit), 'simulation');
    if (current.height > latest.height) {
      if (chainId === 8453) check(await baseExtra(read, transaction, current.tag) <= extra, 'fee_cap');
      await simulate(current.tag);
    }
    const last = await wallet(read, chainId, from, priceLimit, fee);
    check(last.nonce === nonce, 'pending_nonce');
    check(last.gasPrice <= gasPrice, 'gas_price');
    checkHeads(chainId, final, latest, now);
    return transaction;
  }

  return Object.freeze({
    transaction, recheck, from, nonce: String(nonce), gas: String(gas), gasPriceWei: String(gasPrice),
    feeWei: String(fee), extraWei: String(extra),
  });
}
