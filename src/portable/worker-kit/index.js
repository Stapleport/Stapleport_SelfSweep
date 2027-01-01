export function parseCsvList(value) {
  return String(value ?? '').toLowerCase().split(',').map(part => part.trim()).filter(Boolean);
}

export function isAddress(value) {
  return /^0x[\da-fA-F]{40}$/.test(String(value ?? '').trim());
}

export function bigIntVar(value, fallback) {
  const text = String(value ?? '').trim();
  try {
    return text ? BigInt(text) : fallback;
  } catch {
    return fallback;
  }
}

export function lockMsFromEnv(env, { defaultSeconds = 55 } = {}) {
  const seconds = Number(env.TICK_LOCK_SECONDS) || defaultSeconds;
  return 1000 * Math.max(seconds, 1);
}

export function createTickLock({ lockMs, tag = 'tick', log = console.log } = {}) {
  const duration = Number(lockMs);
  if (!(duration > 0)) throw new Error(`createTickLock: lockMs 非法：${lockMs}`);
  let expires = 0;
  return {
    tryAcquire(now = Date.now()) {
      if (now >= expires) {
        expires = now + duration;
        return true;
      }
      log(`${tag} tick 锁内，跳过本轮`);
      return false;
    },
    release() {
      expires = 0;
    },
  };
}

const jsonHeaders = Object.freeze({ 'content-type': 'application/json' });

export async function rpc(url, method, params = [], { fetchImpl = fetch, timeoutMs = 3000 } = {}) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: jsonHeaders,
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`rpc ${method} http ${response.status}`);
  const message = await response.json();
  if (message?.error) throw new Error(`rpc ${method}: ${message.error.message ?? JSON.stringify(message.error)}`);
  if (!message || !Object.hasOwn(message, 'result')) throw new Error(`rpc ${method}: missing result`);
  return message.result;
}

export async function notifyWebhook({
  url, source, payload, at = Date.now(), timeoutMs = 8000, fetchImpl = fetch, log = console.log,
} = {}) {
  if (!url) return;
  try {
    const body = JSON.stringify({ source, at, ...payload }, (_, v) => typeof v === 'bigint' ? String(v) : v);
    const response = await fetchImpl(url, {
      method: 'POST', body, headers: jsonHeaders, signal: AbortSignal.timeout(timeoutMs),
    });
    if (response?.ok === false) log(`webhook 通知失败：HTTP ${response.status}`);
  } catch (error) {
    log(`webhook 通知失败：${error.message}`);
  }
}

export function qualifyPaths({ paths, balances, thresholds }) {
  const unique = new Map();
  for (const path of paths) {
    const key = path.toLowerCase();
    if (!unique.has(key)) unique.set(key, path);
  }
  const groups = new Map();
  for (const [token, threshold] of thresholds) {
    const amounts = balances.get(token);
    if (!amounts?.size) continue;
    const selected = [];
    let total = 0n;
    for (const [key, path] of unique) {
      const amount = amounts.get(key) ?? 0n;
      if (amount <= 0n) continue;
      selected.push(path);
      total += amount;
    }
    if (selected.length && total >= BigInt(threshold)) groups.set(token, { paths: selected, total });
  }
  return groups;
}

export function fmtNative(wei) {
  const micros = BigInt(wei) / 1_000_000_000_000n;
  return String(Number(micros) / 1_000_000);
}

export function evaluateProfit({ expectedNative, gasUnits, gasPriceWei, bufferX10 = 12n }) {
  const expected = BigInt(expectedNative);
  const costNative = BigInt(gasPriceWei) * BigInt(gasUnits);
  const requiredNative = (BigInt(bufferX10) * costNative + 9n) / 10n;
  return {
    expected, costNative, requiredNative,
    ok: expected >= requiredNative && expected > 0n,
    margin: expected - costNative,
    gasCost: costNative,
    threshold: requiredNative,
  };
}

export function effectiveGasPrice(wei, floor = 1n) {
  const price = BigInt(wei);
  return price <= 0n ? BigInt(floor) : price;
}

export function gasReserveOk(balance, cost, reserveX = 1n) {
  return BigInt(cost) * BigInt(reserveX) <= BigInt(balance);
}

export async function gasPrecheck({
  rpcCall, tx, defaultGas = 600_000n, skipEstimate = false, headroomX10 = null, blockTag = 'latest',
}) {
  const clean = { estimateError: null, simulate: null };
  if (skipEstimate) return { ...clean, source: 'default', gas: BigInt(defaultGas) };
  const { from, to, data } = tx;
  const request = { from, to, data, value: tx.value ?? '0x0' };
  try {
    let gas = BigInt(await rpcCall('eth_estimateGas', [request]));
    if (headroomX10 != null) gas = gas * BigInt(headroomX10) / 10n;
    return { ...clean, source: 'estimated', gas };
  } catch (estimateError) {
    const fallback = { gas: BigInt(defaultGas), source: 'fallback', estimateError };
    try {
      const result = await rpcCall('eth_call', [request, blockTag]);
      return { ...fallback, simulate: { ok: true, result } };
    } catch (error) {
      return { ...fallback, simulate: { ok: false, error } };
    }
  }
}

export function receiptStatus(receipt) {
  switch (receipt?.status) {
    case '0x1':
    case '0x01': return 'confirmed';
    case '0x0':
    case '0x00': return 'reverted';
    default: return 'pending';
  }
}

const enc = new TextEncoder();

export function safeEqual(a, b) {
  const ba = enc.encode(String(a ?? ''));
  const bb = enc.encode(String(b ?? ''));
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

export { prepareMerchantFees } from './merchant-fees.js';
export { createMerchantDispatch } from './merchant-dispatch.js';
