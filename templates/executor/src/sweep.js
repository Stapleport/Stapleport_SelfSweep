import { maxGasPriceWei as chainGasCap, isV3Candidate, isEurcV3 } from '@stapleport/collect-kit';
import { decodeFunctionResult, encodeFunctionData, formatUnits, zeroAddress, toHex, http } from 'viem';
import registry from '../registry.json' with { type: 'json' };
import { quoteCompensation } from './lib/compensation.js';
import { quoteStandard } from './lib/standard.js';
import { prepareMerchantFees } from './portable/worker-kit/merchant-fees.js';
import { readReceipts } from './portable/collect-kit/receipts.js';
import { dispatchLimits, scheduledGroups } from './limits.js';
import { sweepPolicy } from './policy.js';
import { rpc, fmtNative } from './lib/rpc.js';
import { callView, encodeCollectLean, LEAN_SELECTOR, checkLeanImplementation } from './lib/tx.js';
import {
  isNative,
  orderToPath,
  balancesByTokenPath,
} from './lib/imputations.js';
import { humanToRaw } from './config.js';
import {
  evaluateProfit,
  gasPrecheck,
  effectiveGasPrice,
  gasReserveOk,
  qualifyPaths,
  parseCsvList,
} from '@stapleport/worker-kit';

export function resolveChain(cfg, chainId) {
  const entry = registry.chains?.[String(chainId)];
  const rpcUrl = cfg.rpcUrl(chainId) ?? entry?.meta?.rpc ?? null;
  const imputations = cfg.imputations(chainId) ?? entry?.Imputations ?? null;
  return rpcUrl && imputations ? { rpcUrl, imputations } : null;
}

export function profitCheckNet({ netNative, gasUnits, gasPriceWei, bufferX10 = 12 }) {
  const r = evaluateProfit({ expectedNative: netNative, gasUnits, gasPriceWei, bufferX10 });
  return { ok: r.ok, costNative: r.costNative, requiredNative: r.requiredNative };
}

const ERC20_DEC_ABI = [
  { name: 'decimals', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
];
const decimalsCache = new Map();
export async function tokenDecimals(chainId, rpcUrl, token) {
  const key = chainId + ':' + token.toLowerCase();
  if (decimalsCache.has(key)) return decimalsCache.get(key);
  const data = encodeFunctionData({ abi: ERC20_DEC_ABI, functionName: 'decimals' });
  const raw = await rpc(rpcUrl, 'eth_call', [{ to: token, data }, 'latest']);
  const decimals = Number(decodeFunctionResult({ abi: ERC20_DEC_ABI, functionName: 'decimals', data: raw }));
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw Error('invalid decimals');
  decimalsCache.set(key, decimals);
  return decimals;
}

const CHANNEL_SECRET_PLACEHOLDER = '<SET_ME>';
export function validateChannelSecret(env) {
  if (parseCsvList(env.CHANNEL_ORDERS).length) return null;
  const secret = String(env.CHANNEL_SECRET ?? '').trim();
  if (!secret) return 'CHANNEL_SECRET 为空（请填自拟密语，或改用 CHANNEL_ORDERS）';
  if (secret === CHANNEL_SECRET_PLACEHOLDER) return `CHANNEL_SECRET 仍是模板占位值 ${CHANNEL_SECRET_PLACEHOLDER}（请改成自拟密语）`;
  return null;
}

export function isV3OnlyToken(chainId, token) {
  if (isNative(token)) return false;
  return isV3Candidate(chainId, { address: token }) || isEurcV3(chainId, token);
}

export function buildLeanGroups(cfg, chainId, chain, qualifying) {
  const groups = [];
  for (const [token, q] of qualifying) {
    if (isV3OnlyToken(chainId, token)) {
      console.log(`[selfsweep] 链 ${chainId} token=${token} 仅 V3 池可归集，collectLean 零垫付入口不适用，停该币`);
      continue;
    }
    const paths = [...new Set(q.paths.map((p) => String(p).toLowerCase()))];
    groups.push({
      chainId: Number(chainId),
      hub: chain.imputations.toLowerCase(),
      treasury: cfg.treasury.toLowerCase(),
      token: String(token).toLowerCase(),
      paths,
      total: q.total,
    });
  }
  return groups;
}

export function groupKey(g) {
  return `${g.chainId}:${g.hub}:${g.treasury}:${g.token}`;
}

export async function preflightGroup(env, cfg, chain, wallet, group, decimals, options = {}) {
  const limits = dispatchLimits(env, group.chainId);
  if (!limits) return { ok: false, status: 'invalid_limits', reason: '归集预算配置无效' };
  let rpcCall;
  if (env.dispatch) {
    const batch = http(chain.rpcUrl, {
      batch: { batchSize: 10, wait: 0 }, timeout: 4000, retryCount: 0, fetchOptions: { redirect: 'manual' },
    })({});
    rpcCall = (method, params) => batch.request({ method, params });
  }
  const quote = await quoteGroup(env, cfg, chain, wallet, group, decimals, { ...options, rpcCall });
  if (!quote.ok || (!env.dispatch && env.MAX_FEE_WEI == null)) return quote;
  try {
    const budget = await prepareMerchantFees({
      rpc: rpcCall ?? ((method, params) => rpc(chain.rpcUrl, method, params)),
      meter: quote.gasAdvance ? { measuredGas: quote.measuredGas, estimatedGas: quote.estimatedGas } : undefined,
      chainId: Number(group.chainId), from: wallet.address, to: chain.imputations, data: quote.data,
      maxGasPriceWei: chainGasCap(env, group.chainId), maxFeeWei: limits.maxFeeWei,
    });
    const gas = BigInt(budget.gas);
    const cost = BigInt(budget.feeWei);
    if (gas > 6000000n || quote.gasPrice !== BigInt(budget.gasPriceWei) ||
        (quote.gasAdvance > 0n && quote.gas !== gas)) {
      return { ok: false, status: 'quote_unstable', reason: '网络费发生变化，请重新预览' };
    }
    const funds = BigInt(await rpc(chain.rpcUrl, 'eth_getBalance', [wallet.address, 'pending']));
    if (!gasReserveOk(funds, cost, cfg.gasReserveX)) {
      return { ok: false, status: 'gas_reserve', reason: '执行器需预留足够的原生币' };
    }
    if (isNative(group.token) && quote.net * 10n < cost * BigInt(cfg.bufferX10)) {
      return { ok: false, status: 'unprofitable', reason: '预计入库不足以覆盖网络费用预算' };
    }
    return { ...quote, budget, gas, cost, extraWei: BigInt(budget.extraWei), limits };
  } catch (err) {
    const status = /^[a-z_]{2,48}$/.test(err?.code) ? err.code : 'rpc_failed';
    return { ok: false, status, reason: '签名前费用复查未通过 (' + status + ')' };
  }
}

async function quoteGroup(env, cfg, chain, wallet, group, decimals, options) {
  const policy = sweepPolicy(env, group.chainId);
  if (!policy.ok) return { ...policy, reason: '归集入口、补给策略或补给上限配置无效' };
  if (policy.mode === 'lean' && policy.gasMode === 'manual') {
    const result = await preflightLeanGroup(env, cfg, chain, wallet, group, decimals, options);
    if (!result.ok) return result;
    return { ...result, ...policy, fee: 0n, gasAdvance: 0n, deadline: 0n, minOut: 0n,
      net: group.total, minPayout: group.total, maxTokenIn: 0n };
  }
  const { rpcUrl, imputations } = chain;
  const rawPrice = await rpc(rpcUrl, 'eth_gasPrice', []);
  if (!/^0x[0-9a-f]+$/i.test(rawPrice) || (BigInt(rawPrice) === 0n && ![78753, 78756].includes(Number(group.chainId)))) {
    return { ok: false, status: 'invalid_gas', reason: '无法确认 Gas 单价' };
  }
  const gasPrice = effectiveGasPrice(rawPrice);
  if (gasPrice > chainGasCap(env, group.chainId)) {
    return { ok: false, status: 'gas_price_cap', reason: 'Gas 单价超出配置上限' };
  }
  const args = { ...group, rpcUrl, hub: imputations, account: wallet.address, gasPrice };
  let quote;
  try {
    if (policy.mode === 'normal') {
      const standard = await quoteStandard(args);
      quote = { ...standard, gasAdvance: 0n, deadline: 0n, minOut: 0n, maxTokenIn: 0n, minPayout: standard.net };
    } else {
      const auth = await callView(rpcUrl, imputations, 'treasury_settings', [group.treasury]);
      const actor = wallet.address.toLowerCase();
      if (![zeroAddress, actor].includes(auth.collect_auth?.toLowerCase()) && actor !== group.treasury.toLowerCase()) {
        return { ok: false, status: 'auth_denied', reason: '执行地址没有归集权限' };
      }
      const logic = await checkLeanImplementation(rpcUrl, imputations);
      if (!logic || logic.toLowerCase() === zeroAddress) {
        return { ok: false, status: 'implementation_unverified', reason: '未核实精简归集入口' };
      }
      const auto = await quoteCompensation({ ...args, ...policy, rpcCall: options.rpcCall, deadline: options.deadline });
      quote = { ...auto, logic, fee: group.total - auto.quotedPayout, net: auto.quotedPayout };
      if (quote.gasAdvance <= 0n || quote.gasAdvance > policy.maxAdvanceWei ||
        quote.fee <= 0n || quote.fee * 10000n > group.total * BigInt(policy.maxShareBps) ||
        quote.net <= 0n || quote.minPayout <= 0n || quote.net < quote.minPayout) {
        return { ok: false, status: 'advance_cap', reason: '补给超出配置限制' };
      }
    }
  } catch (err) {
    const status = /^[a-z_]{2,48}$/.test(err?.code) ? err.code : 'rpc_failed';
    return { ok: false, status, reason: '归集预检未通过 (' + status + ')' };
  }
  const { gas, net } = quote;
  if (gas < 21000n || gas > 6000000n) return { ok: false, status: 'invalid_gas', reason: 'Gas 超出允许范围' };
  const cost = gas * gasPrice;
  if (isNative(group.token) && !profitCheckNet({ netNative: net, gasUnits: gas, gasPriceWei: gasPrice, bufferX10: cfg.bufferX10 }).ok) {
    return { ok: false, status: 'unprofitable', reason: '预计入库不足以覆盖网络费用预算' };
  }
  const funds = BigInt(await rpc(rpcUrl, 'eth_getBalance', [wallet.address, 'pending']));
  if (!gasReserveOk(funds, cost, cfg.gasReserveX)) {
    return { ok: false, status: 'gas_reserve', reason: '执行器需要预留足够的原生币发起归集' };
  }
  return { ...policy, ...quote, ok: true, gasPrice, cost, decimals, summary: formatUnits(group.total, decimals) };
}

export async function preflightLeanGroup(env, cfg, chain, wallet, group, decimals, options = {}) {
  const { rpcUrl, imputations } = chain;
  const chainIdHex = await rpc(rpcUrl, 'eth_chainId', []);
  if (!/^0x[0-9a-f]+$/i.test(chainIdHex) || Number(chainIdHex) !== Number(group.chainId)) {
    return { ok: false, status: 'chain_mismatch', reason: `RPC 链号 ${chainIdHex} 与 ${group.chainId} 不符` };
  }
  const logic = await checkLeanImplementation(rpcUrl, imputations).catch(() => zeroAddress);
  if (!logic || logic.toLowerCase() === zeroAddress) {
    return { ok: false, status: 'implementation_unverified', reason: `collectLean(${LEAN_SELECTOR}) 未在该 Hub 注册，请升级该链 Hub 后重试；禁止回退收费接口` };
  }
  const [{ collect_auth }, gasPriceHex] = await Promise.all([
    callView(rpcUrl, imputations, 'treasury_settings', [group.treasury]),
    rpc(rpcUrl, 'eth_gasPrice', []),
  ]);
  const auth = typeof collect_auth === 'string' ? collect_auth.toLowerCase() : null;
  const executor = wallet.address.toLowerCase();
  if (!auth || (auth !== zeroAddress && auth !== executor && executor !== group.treasury)) {
    return { ok: false, status: 'auth_denied', reason: `热钱包 ${wallet.address} 未获该国库归集授权（collect_auth=${auth}）` };
  }
  const gasPrice = effectiveGasPrice(gasPriceHex);
  const maxGasPriceWei = chainGasCap(env, group.chainId);
  if (gasPrice > maxGasPriceWei) {
    return { ok: false, status: 'gas_price_cap', reason: `gasPrice ${gasPrice} wei 超过上限 ${maxGasPriceWei} wei（MAX_GAS_PRICE_WEI）` };
  }
  const data = encodeCollectLean(group.treasury, group.token, group.paths);
  const pre = await gasPrecheck({
    rpcCall: (method, params) => rpc(rpcUrl, method, params),
    tx: { from: wallet.address, to: imputations, data, value: '0x0' },
    defaultGas: cfg.defaultGas,
  });
  if (pre.source === 'fallback' && !pre.simulate?.ok) {
    return {
      ok: false,
      status: 'simulate_revert',
      reason: `estimateGas 失败且 eth_call 模拟 revert（${pre.simulate?.error?.message ?? pre.estimateError?.message ?? '无数据'}）；检查授权、路由与余额，禁止回退收费接口`,
    };
  }
  const gas = (pre.gas * 12n + 9n) / 10n;
  if (gas < 21000n || gas > 6000000n) return { ok: false, status: 'invalid_gas', reason: 'Gas 超出允许范围' };
  if (options.interactive) {
    const result = await rpc(rpcUrl, 'eth_call', [{
      from: wallet.address, to: imputations, data, gasPrice: toHex(gasPrice), gas: toHex(gas), value: '0x0',
    }, 'latest']);
    if (result !== '0x') return { ok: false, status: 'simulate_revert', reason: '模拟结果异常' };
  }
  const cost = gas * gasPrice;
  if (isNative(group.token)) {
    const profit = profitCheckNet({ netNative: group.total, gasUnits: gas, gasPriceWei: gasPrice, bufferX10: cfg.bufferX10 });
    if (!profit.ok) {
      return {
        ok: false,
        status: 'unprofitable',
        reason: `可归集额 ${formatUnits(group.total, decimals)} 低于 gas 需 ${fmtNative(profit.requiredNative)}（含 ×${cfg.bufferX10 / 10} 缓冲）`,
      };
    }
  }
  const walletBal = BigInt(await rpc(rpcUrl, 'eth_getBalance', [wallet.address, 'latest']));
  if (!gasReserveOk(walletBal, cost, cfg.gasReserveX)) {
    return {
      ok: false,
      status: 'gas_reserve',
      reason: `热钱包余额 ${fmtNative(walletBal)} 不足（需 gas≈${fmtNative(cost)} × ${cfg.gasReserveX} 倍预留），请充值`,
    };
  }
  return { ok: true, data, gas, gasPrice, cost, pre, logic, decimals, summary: formatUnits(group.total, decimals) };
}

export async function sweepGroup(env, cfg, wallet, group, decimals) {
  const chain = resolveChain(cfg, group.chainId);
  const preflight = await preflightGroup(env, cfg, chain, wallet, group, decimals);
  if (!preflight.ok) return { status: preflight.status, reason: preflight.reason, group, sent: [] };
  return broadcastGroup(env, cfg, wallet, group, preflight);
}

export async function broadcastGroup(env, cfg, wallet, group, preflight, expectedNonce) {
  const { rpcUrl, imputations } = resolveChain(cfg, group.chainId);
  const { data, gas, gasPrice, cost, summary, gasAdvance, mode, gasMode } = preflight;
  if (cfg.dryRun !== false || String(env.DRY_RUN) !== 'false') {
    console.log(`[selfsweep][dry-run] chain=${group.chainId} 将归集 ${summary} token=${group.token} paths=${group.paths.length}，gas≈${gas} 成本≈${fmtNative(cost)}，归集=${mode} 补给=${gasAdvance} wei，未签名未广播`);
    return { status: 'dry_run', group, sent: [], gas, cost, gasAdvance, net: preflight.net };
  }
  if (typeof wallet.signTransaction !== 'function') {
    return { status: 'signer_missing', reason: '真实归集需要执行钱包签名', group, sent: [] };
  }
  const [pendingHex, latestHex] = await Promise.all([
    rpc(rpcUrl, 'eth_getTransactionCount', [wallet.address, 'pending']),
    rpc(rpcUrl, 'eth_getTransactionCount', [wallet.address, 'latest']),
  ]);
  const pendingNonce = BigInt(pendingHex);
  const latestNonce = BigInt(latestHex);
  if (pendingNonce !== latestNonce || pendingNonce > BigInt(Number.MAX_SAFE_INTEGER) || (expectedNonce != null && pendingNonce !== expectedNonce)) {
    return {
      status: 'nonce_mismatch',
      reason: `nonce 不一致（pending=${pendingNonce} latest=${latestNonce}）——存在未决交易，本轮不抢发`,
      group,
      sent: [],
    };
  }
  if (env.dispatch) {
    const { budget, limits, validUntil } = preflight;
    if (!budget || !limits || BigInt(budget.nonce) !== pendingNonce) return { status: 'nonce_mismatch', sent: [] };
    const result = await env.dispatch.submit({
      sent: {
        chainId: Number(group.chainId), treasury: group.treasury, tokens: [group.token], paths: group.paths,
        totalByToken: { [group.token]: String(group.total) }, hub: imputations, mode, gasMode, account: wallet.address,
        data, gasAdvance, gasCostNative: cost, nonce: pendingNonce,
      },
      sign: async () => {
        const transaction = await budget.recheck();
        if (validUntil != null && validUntil <= Math.floor(Date.now() / 1000)) throw Error('preview_expired');
        return wallet.signTransaction(transaction);
      },
      broadcast: raw => rpc(rpcUrl, 'eth_sendRawTransaction', [raw]),
      dailyLimit: limits.dailyLimit, minIntervalMs: limits.minIntervalMs,
    });
    return { ...result, group };
  }
  const rawTx = await wallet.signTransaction({
    type: 'legacy',
    chainId: Number(group.chainId),
    nonce: Number(pendingNonce),
    gas,
    gasPrice,
    to: imputations,
    value: 0n,
    data,
  });
  const txHash = await rpc(rpcUrl, 'eth_sendRawTransaction', [rawTx]);
  console.log(`[selfsweep] 已广播 chain=${group.chainId} tx=${txHash} token=${group.token} ${summary} 成本≈${fmtNative(cost)}`);
  return {
    status: 'swept',
    group,
    sent: [
      {
        chainId: Number(group.chainId),
        treasury: group.treasury,
        tokens: [group.token],
        paths: group.paths,
        totalByToken: { [group.token]: group.total.toString() },
        hub: imputations,
        mode, gasMode, account: wallet.address, data,
        gasAdvance: gasAdvance.toString(),
        tx: txHash,
        gasCostNative: cost.toString(),
        at: Date.now(),
      },
    ],
  };
}

export async function sweepChain(env, cfg, wallet, chainId, options = {}) {
  const registered = env.registeredPaths ?? [];
  if (!Array.isArray(registered) || registered.length > 200 ||
    registered.some(path => typeof path !== 'string' || !/^0x(?!0{64}$)[a-fA-F0-9]{64}$/.test(path))) {
    throw Error('invalid_registration');
  }
  const secretErr = registered.length ? null : validateChannelSecret(env);
  if (secretErr) {
    console.log(`[selfsweep] 通道配置校验未过：${secretErr} —— 跳过归集`);
    return { status: 'no_channel_secret', qualifying: [], sent: [], groups: [], errors: [] };
  }
  const chain = resolveChain(cfg, chainId);
  if (!chain) {
    console.log(`[selfsweep] 链 ${chainId} 缺 rpc/imputations（registry 无此链且未设覆盖变量），跳过`);
    return { status: 'no_chain', qualifying: [], sent: [], groups: [], errors: [] };
  }
  const { rpcUrl, imputations } = chain;
  const paths = [...new Set([...cfg.orders.map(orderToPath), ...registered.map(path => path.toLowerCase())])];
  if (!paths.length) return { status: 'no_orders', qualifying: [], sent: [], groups: [], errors: [] };
  const tokensToQuery = [...cfg.minSweep.keys()];
  if (env.scheduleToken && (tokensToQuery.length !== 1 || tokensToQuery[0] !== env.scheduleToken)) {
    throw Error('scope_mismatch');
  }
  const result = [];
  for (let offset = 0; offset < paths.length; offset += 100) {
    const batch = paths.slice(offset, offset + 100);
    const queries = tokensToQuery.map(token => ({ token, paths: batch }));
    const groups = await callView(rpcUrl, imputations, 'gettokensreceiveds', [cfg.treasury, queries]);
    try {
      readReceipts(queries, groups);
    } catch {
      throw Error('incomplete_balance');
    }
    result.push(...groups);
  }
  const balances = balancesByTokenPath(result);

  const thresholds = new Map();
  const precisions = new Map();
  for (const [token, thresholdHuman] of cfg.minSweep.entries()) {
    if (env.scheduleToken && paths.some(path => !balances.get(token)?.has(path))) throw Error('incomplete_balance');
    if (!balances.get(token)?.size) continue;
    try {
      const decimals = isNative(token) ? 18 : await tokenDecimals(chainId, rpcUrl, token);
      if (env.scheduleToken && /[1-9]/.test((thresholdHuman.split('.')[1] ?? '').slice(decimals))) throw Error('precision');
      precisions.set(token, decimals);
      thresholds.set(token, humanToRaw(thresholdHuman, decimals));
    } catch (e) {
      if (env.scheduleToken) throw e;
      console.log(`[selfsweep] MIN_SWEEP[${token}] 阈值非法（${e.message}），跳过该币`);
    }
  }
  let qualifying = qualifyPaths({ paths, balances, thresholds });
  if (env.dispatch) {
    const limits = dispatchLimits(env, chainId);
    const empty = status => ({ status, qualifying: [], sent: [], groups: [], errors: [] });
    if (!limits) return empty('invalid_limits');
    const { ready, waiting } = await scheduledGroups({
      storage: env.scheduleStorage, chainId, scheduleToken: env.scheduleToken,
      qualifying, balances, thresholds, delayMs: limits.delayMs,
      scope: [chain.imputations, cfg.treasury, wallet.address, cfg.dryRun],
    });
    if (!ready.size && waiting) return empty('delayed');
    qualifying = ready;
  }
  const qualifyingSummary = [...qualifying.entries()].map(([token, q]) => ({
    token,
    channels: q.paths.length,
    total: q.total.toString(),
  }));
  if (!qualifying.size) return { status: 'below_threshold', qualifying: [], sent: [], groups: [], errors: [] };

  const groups = buildLeanGroups(cfg, chainId, chain, qualifying);
  const maxTx = Math.max(1, Number(options.maxTx ?? cfg.maxPerTick ?? 1) | 0);
  const cursor = Number(options.cursor ?? 0) | 0;
  const ordered = options.rotate
    ? [...groups.slice(cursor % Math.max(1, groups.length)), ...groups.slice(0, cursor % Math.max(1, groups.length))]
    : groups;
  const batch = ordered.slice(0, maxTx);
  const sent = [];
  const errors = [];
  const attempted = [];
  let status = 'no_group';
  for (const group of batch) {
    const outcome = await sweepGroup(env, cfg, wallet, group, precisions.get(group.token));
    attempted.push({ token: group.token, status: outcome.status, reason: outcome.reason,
      ...(outcome.status === 'dry_run' && { gasAdvance: String(outcome.gasAdvance), net: String(outcome.net) }) });
    status = outcome.status;
    if (outcome.sent.length) sent.push(...outcome.sent);
    else if (outcome.reason) errors.push({ token: group.token, status: outcome.status, reason: outcome.reason });
    if (env.dispatch && (outcome.sent.length || ['submission_unknown', 'pending_tx', 'busy'].includes(outcome.status))) break;
  }
  if (sent.length && errors.length) status = 'partial_sent';
  return {
    status,
    qualifying: qualifyingSummary,
    sent,
    groups: attempted,
    errors,
    nextCursor: (cursor + batch.length) % Math.max(1, groups.length),
    totalGroups: groups.length,
  };
}
