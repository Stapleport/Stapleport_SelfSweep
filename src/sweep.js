import { privateKeyToAccount } from 'viem/accounts';
import { encodeFunctionData, decodeFunctionResult } from 'viem';
import registry from '../registry.json' with { type: 'json' };
import { rpc, fmtNative } from './lib/rpc.js';
import { callView, encodeImputationall } from './lib/tx.js';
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
  parseSystemInfo,
  netAfterFees,
  bigIntVar,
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
async function tokenDecimals(rpcUrl, token) {
  const hit = decimalsCache.get(token);
  if (hit !== undefined) return hit;
  let d = 18;
  try {
    const data = encodeFunctionData({ abi: ERC20_DEC_ABI, functionName: 'decimals' });
    const raw = await rpc(rpcUrl, 'eth_call', [{ to: token, data }, 'latest']);
    const v = Number(decodeFunctionResult({ abi: ERC20_DEC_ABI, functionName: 'decimals', data: raw }));
    if (Number.isFinite(v) && v >= 0) d = v;
  } catch (e) {
    console.log(`[selfsweep] token ${token} decimals() 读取失败（${e.message}），按 18 位换算阈值`);
  }
  decimalsCache.set(token, d);
  return d;
}

const CHANNEL_SECRET_PLACEHOLDER = '<SET_ME>';
export function validateChannelSecret(env) {
  if (parseCsvList(env.CHANNEL_ORDERS).length) return null;
  const secret = String(env.CHANNEL_SECRET ?? '').trim();
  if (!secret) return 'CHANNEL_SECRET 为空（请填自拟密语，或改用 CHANNEL_ORDERS）';
  if (secret === CHANNEL_SECRET_PLACEHOLDER) return `CHANNEL_SECRET 仍是模板占位值 ${CHANNEL_SECRET_PLACEHOLDER}（请改成自拟密语）`;
  return null;
}

export async function sweepChain(env, cfg, wallet, chainId) {
  const secretErr = validateChannelSecret(env);
  if (secretErr) {
    console.log(`[selfsweep] 通道配置校验未过：${secretErr} —— 跳过归集`);
    return [];
  }
  const chain = resolveChain(cfg, chainId);
  if (!chain) {
    console.log(`[selfsweep] 链 ${chainId} 缺 rpc/imputations（registry 无此链且未设覆盖变量），跳过`);
    return [];
  }
  const { rpcUrl, imputations } = chain;
  if (!cfg.orders.length) return [];

  const paths = cfg.orders.map(orderToPath);
  const tokensToQuery = [NATIVE, ...cfg.tokens];

  const result = await callView(rpcUrl, imputations, 'gettokensreceiveds', [
    cfg.treasury,
    tokensToQuery.map((token) => ({ token, paths })),
  ]);
  const balances = balancesByTokenPath(result);

  const thresholds = new Map();
  for (const [token, thresholdHuman] of cfg.minSweep.entries()) {
    if (!balances.get(token)?.size) continue;
    const decimals = isNative(token) ? 18 : await tokenDecimals(rpcUrl, token);
    try {
      thresholds.set(token, humanToRaw(thresholdHuman, decimals));
    } catch (e) {
      console.log(`[selfsweep] MIN_SWEEP[${token}] 阈值非法（${e.message}），跳过该币`);
    }
  }
  const qualifying = qualifyPaths({ paths, balances, thresholds });
  if (!qualifying.size) return [];

  const info = await callView(rpcUrl, imputations, 'systeminfo', []);
  const { feeSumX18 } = parseSystemInfo(info);

  const tokenTasks = [...qualifying.entries()].map(([token, q]) => ({ token, paths: q.paths }));
  const data = encodeImputationall(cfg.treasury, tokenTasks);

  const gasPrice = effectiveGasPrice(await rpc(rpcUrl, 'eth_gasPrice', []));
  const maxGasPriceWei = bigIntVar(env.MAX_GAS_PRICE_WEI, 50_000_000_000n);
  if (gasPrice > maxGasPriceWei) {
    console.log(`[selfsweep] 链 ${chainId} gasPrice ${gasPrice} wei 超过上限 ${maxGasPriceWei} wei（MAX_GAS_PRICE_WEI），本轮不发`);
    return [];
  }
  const pre = await gasPrecheck({
    rpcCall: (method, params) => rpc(rpcUrl, method, params),
    tx: { from: wallet.address, to: imputations, data },
    defaultGas: cfg.defaultGas,
  });
  const gas = pre.gas;
  if (pre.source === 'fallback') {
    if (!pre.simulate?.ok) {
      console.log(`[selfsweep] 链 ${chainId} estimateGas 失败（${pre.estimateError.message}）且 eth_call 模拟 revert（${pre.simulate?.error?.message ?? '无数据'}）——若你 set_collect_auth 收紧了授权，记得把热钱包 ${wallet.address} 加入授权名单`);
      return [];
    }
    console.log(`[selfsweep] 链 ${chainId} estimateGas 失败（${pre.estimateError.message}），eth_call 模拟通过——回落 defaultGas=${gas}（联盟链估 gas 假阴性坑）`);
  }

  const nativeTotal = qualifying.get(NATIVE)?.total ?? null;
  if (nativeTotal !== null) {
    const netNative = netAfterFees(nativeTotal, feeSumX18);
    const profit = profitCheckNet({ netNative, gasUnits: gas, gasPriceWei: gasPrice, bufferX10: cfg.bufferX10 });
    if (!profit.ok) {
      console.log(`[selfsweep] 链 ${chainId} 原生币不划算：净额 ${fmtNative(netNative)} < gas 需 ${fmtNative(profit.requiredNative)}，本轮放弃`);
      return [];
    }
  }

  const cost = gas * gasPrice;
  const walletBal = BigInt(await rpc(rpcUrl, 'eth_getBalance', [wallet.address, 'latest']));
  if (!gasReserveOk(walletBal, cost, cfg.gasReserveX)) {
    console.log(`[selfsweep] 链 ${chainId} 热钱包余额 ${fmtNative(walletBal)} 不足（本单 gas≈${fmtNative(cost)} × ${cfg.gasReserveX} 倍预留），请充值`);
    return [];
  }

  const summary = [...qualifying.entries()]
    .map(([t, q]) => `${isNative(t) ? 'native' : `${t.slice(0, 8)}…`}:${fmtNative(q.total)}×${q.paths.length}path`)
    .join(' ');
  if (cfg.dryRun) {
    console.log(`[selfsweep][dry-run] chain=${chainId} 将归集 ${summary}，gas≈${gas} 成本≈${fmtNative(cost)} —— 未广播`);
    return [];
  }

  const [pendingHex, latestHex] = await Promise.all([
    rpc(rpcUrl, 'eth_getTransactionCount', [wallet.address, 'pending']),
    rpc(rpcUrl, 'eth_getTransactionCount', [wallet.address, 'latest']),
  ]);
  const pendingNonce = BigInt(pendingHex);
  const latestNonce = BigInt(latestHex);
  if (pendingNonce !== latestNonce) {
    console.log(`[selfsweep] 链 ${chainId} nonce 不一致（pending=${pendingNonce} latest=${latestNonce}）——拒采信，本轮不发`);
    return [];
  }
  const nonce = pendingNonce;
  const rawTx = await wallet.signTransaction({
    type: 'legacy',
    chainId: Number(chainId),
    nonce: Number(nonce),
    gas,
    gasPrice,
    to: imputations,
    value: 0n,
    data,
  });
  const txHash = await rpc(rpcUrl, 'eth_sendRawTransaction', [rawTx]);
  console.log(`[selfsweep] 已广播 chain=${chainId} tx=${txHash} ${summary} 成本≈${fmtNative(cost)}`);
  return [
    {
      chainId: Number(chainId),
      treasury: cfg.treasury,
      tokens: [...qualifying.keys()],
      paths: [...qualifying.values()].flatMap((q) => q.paths),
      totalByToken: Object.fromEntries([...qualifying.entries()].map(([t, q]) => [t, q.total.toString()])),
      tx: txHash,
      gasCostNative: cost.toString(),
      at: Date.now(),
    },
  ];
}
