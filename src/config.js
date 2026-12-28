import { NATIVE, rangeOrders } from './lib/imputations.js';
import { parseCsvList, isAddress, bigIntVar, lockMsFromEnv } from '@stapleport/worker-kit';
import { isAddress as isEvmAddress, zeroAddress } from 'viem';

export { parseCsvList, isAddress };

export function walletAddress(value) {
  const address = typeof value === 'string' ? value.trim() : '';
  return address !== zeroAddress && isEvmAddress(address) ? address.toLowerCase() : null;
}

export function parseMinSweep(jsonStr, strict = false) {
  const fallback = strict ? new Map() : new Map([[NATIVE, '0.01']]);
  const s = String(jsonStr ?? '').trim();
  if (!s) return fallback;
  let obj;
  try {
    obj = JSON.parse(s);
  } catch {
    return fallback;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return fallback;
  const m = new Map();
  for (const [k, v] of Object.entries(obj)) {
    const token = k.toLowerCase() === 'native' ? NATIVE : k.toLowerCase();
    if (!isAddress(token)) continue;
    if (typeof v === 'string' || typeof v === 'number') {
      const str = String(v).trim();
      if (/^\d+(\.\d+)?$/.test(str) && Number(str) >= 0) m.set(token, str);
    }
  }
  return m.size ? m : fallback;
}

export function humanToRaw(human, decimals) {
  const str = String(human).trim();
  if (!/^\d+(\.\d+)?$/.test(str)) throw new Error(`bad amount: ${human}`);
  const d = Math.max(0, decimals | 0);
  const [int, frac = ''] = str.split('.');
  const fracCut = frac.slice(0, d).padEnd(d, '0');
  return BigInt(int + fracCut);
}

export function resolveOrders(env) {
  const explicit = [...new Set(String(env.CHANNEL_ORDERS ?? '').split(',').map(order => order.trim()).filter(Boolean))];
  if (explicit.length) return { orders: explicit, source: 'orders' };
  const secret = String(env.CHANNEL_SECRET ?? '').trim();
  if (!secret) return { orders: [], source: 'none' };
  return {
    orders: rangeOrders(secret, env.CHANNEL_FROM ?? 1, env.CHANNEL_TO ?? 20),
    source: 'range',
  };
}

export function loadConfig(env) {
  const minSweep = parseMinSweep(env.MIN_SWEEP);
  return {
    treasury: walletAddress(env.TREASURY),
    chainIds: [...new Set(parseCsvList(env.CHAIN_IDS ?? '31337'))],
    forChain(chainId) {
      const raw = env['MIN_SWEEP_' + chainId];
      if (raw == null) return this;
      const thresholds = parseMinSweep(raw, true);
      return { ...this, minSweep: thresholds, tokens: [...thresholds.keys()].filter(t => t !== NATIVE) };
    },
    minSweep,
    tokens: [...minSweep.keys()].filter((t) => t !== NATIVE),
    ...resolveOrders(env),
    bufferX10: Number(env.GAS_BUFFER_X10 ?? 12) || 12,
    maxPerTick: Math.max(1, Number(env.MAX_TX_PER_TICK ?? 1) | 0),
    gasReserveX: Math.max(1, Number(env.WALLET_GAS_RESERVE_X ?? 3) | 0),
    defaultGas: bigIntVar(env.DEFAULT_GAS, 600000n),
    dryRun: String(env.DRY_RUN ?? '') !== 'false',
    webhookUrl: String(env.WEBHOOK_URL ?? '').trim() || null,
    lockMs: lockMsFromEnv(env),
    rpcUrl: (chainId) => String(env[`RPC_URL_${chainId}`] ?? '').trim() || null,
    imputations: (chainId) => {
      const v = String(env[`IMPUTATIONS_${chainId}`] ?? '').trim();
      return isAddress(v) ? v : null;
    },
  };
}
