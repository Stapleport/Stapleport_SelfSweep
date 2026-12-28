import { maxGasPriceWei as chainGasCap, isV3Candidate, isEurcV3 } from '@stapleport/collect-kit';
import { decodeFunctionResult, encodeFunctionData, formatUnits, zeroAddress } from 'viem';
import registry from '../registry.json' with { type: 'json' };
import { rpc, fmtNative } from './lib/rpc.js';
import { callView, encodeCollectLean, LEAN_SELECTOR, checkLeanImplementation } from './lib/tx.js';
import {
  NATIVE,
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

export async function preflightLeanGroup(env, cfg, chain, wallet, group, decimals) {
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
  const gas = pre.gas;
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
  return { ok: true, data, gas, gasPrice, cost, pre, decimals, summary: formatUnits(group.total, decimals) };
}

export async function sweepGroup(env, cfg, wallet, group, decimals) {
  const { rpcUrl, imputations } = resolveChain(cfg, group.chainId);
  const preflight = await preflightLeanGroup(env, cfg, { rpcUrl, imputations }, wallet, group, decimals);
  if (!preflight.ok) return { status: preflight.status, reason: preflight.reason, group, sent: [] };
  const { data, gas, gasPrice, cost, summary } = preflight;
  if (cfg.dryRun !== false || String(env.DRY_RUN) !== 'false') {
    console.log(`[selfsweep][dry-run] chain=${group.chainId} 将归集 ${summary} token=${group.token} paths=${group.paths.length}，gas≈${gas} 成本≈${fmtNative(cost)}，垫付=0 —— 未签名未广播`);
    return { status: 'dry_run', group, sent: [], gas, cost };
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
  if (pendingNonce !== latestNonce) {
    return {
      status: 'nonce_mismatch',
      reason: `nonce 不一致（pending=${pendingNonce} latest=${latestNonce}）——存在未决交易，本轮不抢发`,
      group,
      sent: [],
    };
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
        gasAdvance: '0',
        tx: txHash,
        gasCostNative: cost.toString(),
        at: Date.now(),
      },
    ],
  };
}

export async function sweepChain(env, cfg, wallet, chainId, options = {}) {
  const secretErr = validateChannelSecret(env);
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
  if (!cfg.orders.length) return { status: 'no_orders', qualifying: [], sent: [], groups: [], errors: [] };

  const paths = cfg.orders.map(orderToPath);
  const tokensToQuery = [NATIVE, ...cfg.tokens];

  const result = await callView(rpcUrl, imputations, 'gettokensreceiveds', [
    cfg.treasury,
    tokensToQuery.map((token) => ({ token, paths })),
  ]);
  const balances = balancesByTokenPath(result);

  const thresholds = new Map();
  const precisions = new Map();
  for (const [token, thresholdHuman] of cfg.minSweep.entries()) {
    if (!balances.get(token)?.size) continue;
    try {
      const decimals = isNative(token) ? 18 : await tokenDecimals(chainId, rpcUrl, token);
      precisions.set(token, decimals);
      thresholds.set(token, humanToRaw(thresholdHuman, decimals));
    } catch (e) {
      console.log(`[selfsweep] MIN_SWEEP[${token}] 阈值非法（${e.message}），跳过该币`);
    }
  }
  const qualifying = qualifyPaths({ paths, balances, thresholds });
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
    attempted.push({ token: group.token, status: outcome.status, reason: outcome.reason });
    status = outcome.status;
    if (outcome.sent.length) sent.push(...outcome.sent);
    else if (outcome.reason) errors.push({ token: group.token, status: outcome.status, reason: outcome.reason });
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
