import { parseCsvList, parseMinSweep, isAddress, walletAddress } from './config.js';

import { dispatchLimits } from './limits.js';
import { sweepPolicy } from './policy.js';

const PLACEHOLDER_SECRET = '<SET_ME>';

const trimmed = (v) => String(v ?? '').trim();
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isPositiveInt = (v) => /^\d+$/.test(trimmed(v)) && Number(trimmed(v)) >= 1;
const isNonNegInt = (v) => /^\d+$/.test(trimmed(v));

function isHttpUrl(v) {
  try {
    const u = new URL(String(v));
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function checkThresholdMap(raw, key, errors) {
  if (raw == null || trimmed(raw) === '') return;
  const m = parseMinSweep(raw, true);
  if (m.size === 0) {
    errors.push(`${key} 无有效阈值（需 JSON 对象：token→数额；native 为原生币，其余键为 ERC20 地址）`);
  }
}

export function validateSweepConfig(config) {
  const cfg = isPlainObject(config) ? config : {};
  const errors = [];

  if (!walletAddress(cfg.TREASURY)) {
    errors.push('TREASURY 需为有效的非零 EVM 地址（全小写或校验和格式）');
  }
  if (trimmed(cfg.EXECUTOR_ADDRESS) && !walletAddress(cfg.EXECUTOR_ADDRESS)) {
    errors.push('EXECUTOR_ADDRESS 需为有效的非零 EVM 地址（全小写或校验和格式）');
  }

  const chainIds = parseCsvList(cfg.CHAIN_IDS);
  if (!chainIds.length) {
    errors.push('CHAIN_IDS 为空（需逗号分隔的 chainId，如 "56,31339"）');
  } else {
    for (const id of chainIds) {
      if (!/^\d+$/.test(id)) errors.push(`CHAIN_IDS 含非数字项：${id}`);
    }
  }

  const orders = parseCsvList(cfg.CHANNEL_ORDERS);
  const secret = trimmed(cfg.CHANNEL_SECRET);
  const hasSecret = Boolean(secret) && secret !== PLACEHOLDER_SECRET;
  if (!orders.length && !hasSecret) {
    errors.push('通道配置缺失：需 CHANNEL_SECRET（并配 CHANNEL_FROM/CHANNEL_TO）或 CHANNEL_ORDERS 二者之一');
  }
  if (hasSecret) {
    const fromRaw = trimmed(cfg.CHANNEL_FROM);
    const toRaw = trimmed(cfg.CHANNEL_TO);
    const fromBad = fromRaw !== '' && !isPositiveInt(fromRaw);
    const toBad = toRaw !== '' && !isPositiveInt(toRaw);
    if (fromBad) errors.push('CHANNEL_FROM 需为正整数');
    if (toBad) errors.push('CHANNEL_TO 需为正整数');
    if (!fromBad && !toBad) {
      const from = fromRaw === '' ? 1 : Number(fromRaw);
      const to = toRaw === '' ? 20 : Number(toRaw);
      if (to < from) errors.push('CHANNEL_TO 不能小于 CHANNEL_FROM');
      else if (to - from + 1 > 200) errors.push('通道号段数量超过 200 上限（CHANNEL_TO - CHANNEL_FROM + 1 ≤ 200）');
    }
  }

  for (const id of chainIds) {
    if (!dispatchLimits(cfg, id)) errors.push('链 ' + id + ' 手续费上限、次数、间隔或执行开关无效');
    if (!sweepPolicy(cfg, id).ok) errors.push('链 ' + id + ' 归集配置无效。自动补给须用精简归集，设置正的 MAX_GAS_ADVANCE_WEI 和 1 到 150 之间的 MAX_ADVANCE_BPS。');
  }
  checkThresholdMap(cfg.MIN_SWEEP, 'MIN_SWEEP', errors);

  if (trimmed(cfg.GAS_BUFFER_X10) !== '' && !isPositiveInt(cfg.GAS_BUFFER_X10)) {
    errors.push('GAS_BUFFER_X10 需为正整数（×N/10）');
  }
  if (trimmed(cfg.MAX_TX_PER_TICK) !== '' && !isPositiveInt(cfg.MAX_TX_PER_TICK)) {
    errors.push('MAX_TX_PER_TICK 需为正整数');
  }
  if (trimmed(cfg.TICK_LOCK_SECONDS) !== '' && !isNonNegInt(cfg.TICK_LOCK_SECONDS)) {
    errors.push('TICK_LOCK_SECONDS 需为非负整数');
  }
  if (trimmed(cfg.MAX_GAS_PRICE_WEI) !== '' && !isNonNegInt(cfg.MAX_GAS_PRICE_WEI)) {
    errors.push('MAX_GAS_PRICE_WEI 需为非负整数（wei）');
  }

  if (trimmed(cfg.DRY_RUN) !== '' && !['true', 'false'].includes(trimmed(cfg.DRY_RUN))) {
    errors.push('DRY_RUN 只能为 "true" 或 "false"');
  }

  if (trimmed(cfg.WEBHOOK_URL) !== '' && !isHttpUrl(cfg.WEBHOOK_URL)) {
    errors.push('WEBHOOK_URL 不是合法的 http(s) URL');
  }

  for (const key of Object.keys(cfg)) {
    let m;
    if ((m = /^RPC_URL_(\d+)$/.exec(key))) {
      if (chainIds.length && !chainIds.includes(m[1])) errors.push(`${key} 指向链 ${m[1]}，但 CHAIN_IDS 未包含该链`);
      if (!isHttpUrl(cfg[key])) errors.push(`${key} 不是合法的 http(s) RPC URL`);
    } else if ((m = /^IMPUTATIONS_(\d+)$/.exec(key))) {
      if (chainIds.length && !chainIds.includes(m[1])) errors.push(`${key} 指向链 ${m[1]}，但 CHAIN_IDS 未包含该链`);
      if (!isAddress(cfg[key])) errors.push(`${key} 不是合法地址（0x + 40 位十六进制）`);
    } else if ((m = /^MIN_SWEEP_(\d+)$/.exec(key))) {
      checkThresholdMap(cfg[key], key, errors);
    } else if ((m = /^MAX_GAS_PRICE_WEI_(\d+)$/.exec(key))) {
      if (!isNonNegInt(cfg[key])) errors.push(`${key} 需为非负整数（wei）`);
    }
  }

  return { ok: errors.length === 0, errors };
}
