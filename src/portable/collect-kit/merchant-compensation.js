import { decodeFunctionResult, encodeFunctionData, http, isAddress, maxUint256, parseAbi, toHex, zeroAddress } from 'viem';
import { isLeanCalldataCycle, leanQuote } from './lean-meter.js';

const leanAbi = parseAbi(['function collectLean(address,address,bytes32[],uint256,uint256,uint256)']);
const dexAbi = parseAbi([
  'function WETH() view returns (address)',
  'function factory() view returns (address)',
  'function getPair(address,address) view returns (address)',
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function getReserves() view returns (uint112,uint112,uint32)',
  'function getAmountsIn(uint256,address[]) view returns (uint256[])',
  'function getAmountsOut(uint256,address[]) view returns (uint256[])',
]);

const LEAN_SHARE_BPS = 150n;
const BASE_GAS = 0x12000n + 0x68000n + 0xe000n;
const PATH_GAS = 0x1d000n;
const SWAP_GAS = 0x18000n;
const positive = value => typeof value === 'bigint' && value > 0n && value <= maxUint256;
const quantity = value => typeof value === 'string' && /^0x[0-9a-f]{1,64}$/i.test(value);
const nonzero = address => typeof address === 'string' && isAddress(address) && address !== zeroAddress;
const lower = (a, b) => a < b ? a : b;
const bufferedGas = estimate => (estimate * 12n + 9n) / 10n;

export function isCompensationGas({ native, gasPrice, gasAdvance, gas } = {}) {
  if (typeof native !== 'boolean' || !positive(gasPrice) || !positive(gasAdvance) || !positive(gas)) return false;
  const estimate = gasAdvance / gasPrice;
  return estimate > 21000n && estimate * gasPrice === gasAdvance && bufferedGas(estimate) === gas;
}

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

export function compensationLimits({ native, pathCount, total, gasPrice, maxAdvanceWei, maxShareBps }) {
  if (typeof native !== 'boolean' || !Number.isSafeInteger(pathCount) || pathCount < 1 ||
      !positive(total) || total > maxUint256 / LEAN_SHARE_BPS || !positive(gasPrice) || !positive(maxAdvanceWei) ||
      !Number.isInteger(maxShareBps) || maxShareBps < 1 || maxShareBps > Number(LEAN_SHARE_BPS)) {
    fail('compensation_invalid', '请核对通道数、金额、Gas 单价、补偿绝对上限和比例上限（1–150 bps）');
  }
  const shareLimit = total * BigInt(maxShareBps) / 10000n;
  if (!shareLimit) fail('share_cap', '按补偿比例上限可扣金额为零');
  const gasCap = (BASE_GAS + PATH_GAS * BigInt(pathCount) + (native ? 0n : SWAP_GAS)) * gasPrice;
  if (gasCap > maxUint256) fail('compensation_invalid', '归集 Gas 预算溢出');
  return {
    shareLimit, gasCap,
    contractShare: total * LEAN_SHARE_BPS / 10000n,
    minPoolNative: 2n * (BASE_GAS + PATH_GAS) * gasPrice,
  };
}

function rpcReader(rpcCall, rpcUrl) {
  if (rpcCall == null && typeof rpcUrl === 'string' && rpcUrl.trim()) {
    const transport = http(rpcUrl, { timeout: 3000, retryCount: 0, fetchOptions: { redirect: 'manual' } })({});
    rpcCall = (method, params) => transport.request({ method, params });
  }
  if (typeof rpcCall !== 'function') fail('compensation_invalid', '缺少归集 RPC');
  return async (method, params, code = 'compensation_rpc') => {
    try {
      return await rpcCall(method, params);
    } catch {
      fail(code, `自动补偿预检 ${method} 失败`);
    }
  };
}

async function view(rpc, to, abi, functionName, args, block, code) {
  let data;
  try {
    data = encodeFunctionData({ abi, functionName, args });
  } catch {
    fail('compensation_invalid', `${functionName} 接口或参数无效`);
  }
  const result = await rpc('eth_call', [{ to, data }, block], code);
  try {
    return decodeFunctionResult({ abi, functionName, data: result });
  } catch {
    fail(code, `${functionName} 返回数据无效`);
  }
}

async function readHead(rpc, gasPrice) {
  const head = await rpc('eth_getBlockByNumber', ['latest', false]);
  if (!quantity(head?.number) || !quantity(head.timestamp) ||
      (head.baseFeePerGas != null && !quantity(head.baseFeePerGas))) {
    fail('compensation_rpc', '无法确认最新区块与基础费');
  }
  if (BigInt(head.baseFeePerGas ?? 0) > gasPrice) fail('gas_price_below_base', 'Gas 单价低于区块基础费');
  return head;
}

async function checkBalances(rpc, { hub, hubAbi, treasury, token, paths, total }, block, previous) {
  const rows = await view(rpc, hub, hubAbi, 'gettokensreceiveds', [treasury, [[token, paths]]], block, 'compensation_rpc');
  if (!Array.isArray(rows)) fail('compensation_invalid', 'gettokensreceiveds 接口无效');
  const expected = new Set(paths);
  const snapshot = new Map();
  let balance = 0n;
  for (const row of rows) {
    const entries = row.accountinfos ?? row[0];
    if (!Array.isArray(entries)) fail('compensation_invalid', 'gettokensreceiveds 缺少通道信息');
    for (const entry of entries) {
      const item = Array.isArray(entry)
        ? { path: entry[0], token: entry[1], account: entry[2], balance: entry[3], paid_total: entry[4], received: entry[5] }
        : entry;
      if (!isAddress(item.token) || item.token.toLowerCase() !== token) continue;
      const prior = previous?.get(item.path);
      if (!expected.delete(item.path) || !item.balance || !nonzero(item.account) ||
          item.received !== item.balance + item.paid_total ||
          (prior && (prior.account !== item.account || prior.paid_total !== item.paid_total || prior.balance !== item.balance))) {
        fail('balance_changed', '通道余额或路径已变化，请重新预览');
      }
      snapshot.set(item.path, item);
      balance += item.balance;
    }
  }
  if (expected.size || balance !== total) fail('balance_changed', '可归集合计已变化，请重新预览');
  return snapshot;
}

async function directPool(rpc, { hub, hubAbi, token }, block, limits) {
  const systemInfo = tag => view(rpc, hub, hubAbi, 'systeminfo', [], tag, 'route_unavailable');
  const routerOf = info => info.router ?? info[4];
  const router = routerOf(await systemInfo(block));
  if (!nonzero(router)) fail('route_unavailable', 'Hub 未配置换币路由');
  const read = (to, name, args = [], tag = block) => view(rpc, to, dexAbi, name, args, tag, 'route_unavailable');
  const [wrapped, factory] = await Promise.all([read(router, 'WETH'), read(router, 'factory')]);
  if (!nonzero(wrapped) || !nonzero(factory) || wrapped.toLowerCase() === token) {
    fail('route_unavailable', '无法确认路由器的原生包装币与工厂');
  }
  const route = [token, wrapped];
  const pair = await read(factory, 'getPair', route);
  if (!nonzero(pair)) fail('route_unavailable', '缺少代币与原生包装币的 V2 直连池');
  const [first, second, reserves] = await Promise.all([
    read(pair, 'token0'), read(pair, 'token1'), read(pair, 'getReserves'),
  ]);
  const tokens = [first.toLowerCase(), second.toLowerCase()];
  if (!tokens.includes(token) || !tokens.includes(wrapped.toLowerCase())) {
    fail('route_unavailable', '直连池的币种不匹配');
  }
  function depthOf(values) {
    const depth = values[tokens.indexOf(wrapped.toLowerCase())];
    if (!values[0] || !values[1] || depth < limits.minPoolNative) {
      fail('liquidity_low', '直连池储备不足，无法安全换取原生币');
    }
    return depth;
  }
  const initialDepth = depthOf(reserves);
  const quote = async (name, amount, tag, depth) => {
    const result = await view(rpc, router, dexAbi, name, [amount, route], tag, 'quote_invalid');
    const index = name === 'getAmountsIn' ? 1 : 0;
    if (result.length !== 2 || result[index] !== amount || !result[0] || !result[1] || result[1] >= depth) {
      fail('quote_invalid', `${name} 直连报价无效`);
    }
    return result[1 - index];
  };
  const shareCap = await quote('getAmountsOut', limits.shareLimit, block, initialDepth);
  async function amounts(gasAdvance, tag) {
    let depth = initialDepth;
    if (tag !== block) {
      const [current, updated] = await Promise.all([systemInfo(tag), read(pair, 'getReserves', [], tag)]);
      if (routerOf(current) !== router) fail('route_unavailable', 'Hub 换币路由已变化，请重新预览');
      depth = depthOf(updated);
    }
    const quotedTokenIn = await quote('getAmountsIn', gasAdvance, tag, depth);
    if (quotedTokenIn > limits.shareLimit) fail('share_cap', '当前报价耗币量超过补偿比例上限');
    const quotedNativeOut = await quote('getAmountsOut', quotedTokenIn, tag, depth);
    if (quotedNativeOut < gasAdvance) fail('quote_invalid', '当前报价无法换足补偿额');
    return { quotedTokenIn, quotedNativeOut };
  }
  return { router, pair, amounts, shareCap };
}

function swapDeadline(timestamp, previous) {
  const wall = BigInt(Math.floor(Date.now() / 1000));
  const now = timestamp > wall ? timestamp : wall;
  const deadline = previous ?? now / 60n * 60n + 180n;
  if (!positive(deadline) || deadline <= now + 10n || deadline > now + 180n) {
    fail('quote_expired', '换币截止时间无效或临近，请重新预览');
  }
  return deadline;
}

export async function quoteCompensation({
  rpcUrl, rpcCall, hub, hubAbi, chainId, treasury, token, paths, account, total,
  gasPrice, maxAdvanceWei, maxShareBps, deadline: previousDeadline,
} = {}) {
  const from = typeof account === 'string' ? account : account?.address;
  if (![hub, treasury, from].every(nonzero) || typeof token !== 'string' || !isAddress(token) ||
      !/^[1-9]\d*$/.test(String(chainId)) || !Number.isSafeInteger(Number(chainId)) ||
      !Array.isArray(paths) || !paths.every(path => typeof path === 'string' && /^0x[\da-f]{64}$/i.test(path))) {
    fail('compensation_invalid', '请核对链号、Hub、国库、执行地址、币种与通道路径');
  }
  token = token.toLowerCase();
  paths = paths.map(path => path.toLowerCase());
  if (new Set(paths).size !== paths.length) fail('compensation_invalid', '自动补偿不能重复计算通道');
  const native = token === zeroAddress;
  const hasView = name => Array.isArray(hubAbi) && hubAbi.some(entry =>
    entry?.type === 'function' && entry.name === name && entry.stateMutability === 'view');
  if (!hasView('gettokensreceiveds') || (!native && !hasView('systeminfo'))) {
    fail('compensation_invalid', '缺少当前归集所需的 Hub 只读接口');
  }
  const limits = compensationLimits({ native, pathCount: paths.length, total, gasPrice, maxAdvanceWei, maxShareBps });
  const rpc = rpcReader(rpcCall, rpcUrl);
  const chain = await rpc('eth_chainId', []);
  if (!quantity(chain) || BigInt(chain) !== BigInt(chainId)) fail('chain_mismatch', 'RPC 链号与归集配置不符');
  const head = await readHead(rpc, gasPrice);
  const deadline = native ? 0n : swapDeadline(BigInt(head.timestamp), previousDeadline);
  const group = { hub, hubAbi, treasury, token, paths, total };
  const snapshot = await checkBalances(rpc, group, head.number);
  const pool = native ? null : await directPool(rpc, group, head.number, limits);
  const shareCap = pool?.shareCap ?? limits.shareLimit;
  const cap = lower(lower(limits.gasCap, maxAdvanceWei), shareCap);
  const quote = gas => leanQuote({ gas, gasPrice, cap });
  async function measure(tx) {
    const estimate = await rpc('eth_estimateGas', [tx], 'estimate_failed');
    if (!quantity(estimate) || BigInt(estimate) <= 21000n) fail('estimate_failed', '自动补偿估气无效');
    const measuredGas = BigInt(estimate);
    const required = measuredGas * gasPrice;
    if (required > limits.gasCap) fail('contract_cap', '预估网络费高于 collectLean 安全预算');
    if (required > maxAdvanceWei) fail('advance_cap', '预估网络费高于补偿绝对上限');
    if (required > shareCap) fail('share_cap', '预估网络费高于收款可补偿比例');
    return measuredGas;
  }
  let gasAdvance = cap;
  let previous;
  for (let round = 0; round < 5; round++) {
    const minOut = native ? 0n : gasAdvance;
    const data = encodeFunctionData({
      abi: leanAbi, functionName: 'collectLean', args: [treasury, token, paths, gasAdvance, minOut, deadline],
    });
    const tx = { from, to: hub, data, value: '0x0', gasPrice: toHex(gasPrice) };
    const measuredGas = await measure(tx);
    const required = quote(measuredGas);
    let estimatedGas = measuredGas;
    if (required !== gasAdvance) {
      const candidate = { advance: gasAdvance, gas: measuredGas, data, extra: 0n };
      if (!isLeanCalldataCycle(previous, candidate, quote)) {
        previous = candidate;
        gasAdvance = required;
        continue;
      }
      if (await measure(tx) !== measuredGas) fail('quote_unstable', '补偿金额复估结果已变化，请重新预览');
      estimatedGas = previous.gas;
    }
    const gas = bufferedGas(estimatedGas);
    const current = pool ? await readHead(rpc, gasPrice) : head;
    if (BigInt(current.number) < BigInt(head.number) || (current.number === head.number && current.hash !== head.hash)) {
      fail('quote_unstable', '报价期间区块发生变化，请重新预览');
    }
    const { quotedTokenIn, quotedNativeOut } = pool
      ? await pool.amounts(gasAdvance, current.number)
      : { quotedTokenIn: gasAdvance, quotedNativeOut: gasAdvance };
    if (quotedNativeOut > maxAdvanceWei) fail('advance_cap', '当前报价换出的原生币超过补偿绝对上限');
    const result = await rpc('eth_call', [{ ...tx, gas: toHex(gas) }, 'latest'], 'simulate_revert');
    if (result !== '0x') fail('simulate_revert', 'collectLean 模拟返回异常');
    await checkBalances(rpc, group, 'latest', snapshot);
    if (pool) swapDeadline(BigInt(current.timestamp), deadline);
    const maxTokenIn = native ? gasAdvance : limits.contractShare;
    return {
      data, gas, estimatedGas, measuredGas, gasAdvance, minOut, deadline,
      quotedTokenIn, quotedNativeOut, quotedPayout: total - quotedTokenIn,
      maxTokenIn, minPayout: total - maxTokenIn, shareLimit: limits.shareLimit,
      router: pool?.router ?? null, pair: pool?.pair ?? null,
    };
  }
  fail('quote_unstable', '自动补偿金额与估气未收敛，请稍后重新预览');
}
