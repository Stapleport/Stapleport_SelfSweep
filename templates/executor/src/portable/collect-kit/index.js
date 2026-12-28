import { decodeFunctionResult, encodeFunctionData, keccak256, parseAbi, toBytes, zeroAddress } from 'viem';

export const NATIVE = zeroAddress;
export const isNative = token => String(token).toLowerCase() === NATIVE;
export const orderToPath = order => keccak256(toBytes(order));
export const buildOrder = (secret, index) => [secret, String(index).padStart(6, '0')].join('-');

export function rangeOrders(secret, start, end, limit = 200) {
  const first = Math.max(1, Math.floor(Number(start)) || 1);
  const last = Math.floor(Number(end) || first);
  if (!Number.isSafeInteger(first)) return [];
  const length = Math.min(limit, last - first + 1, Number.MAX_SAFE_INTEGER - first + 1);
  return Array.from({ length }, (_, offset) => buildOrder(secret, first + offset));
}

export function buildImputationallArgs(treasury, tokenPaths) {
  const tokentasks = Array.from(tokenPaths, ([token, paths]) => ({ token, paths }));
  return [{ treasury, tokentasks }];
}

const abi = parseAbi([
  'function imputationall((address treasury, (address token, bytes32[] paths)[] tokentasks) info)',
  'function collectLean(address treasury, address token, bytes32[] paths, uint256 gasAdvance, uint256 minOut, uint256 deadline)',
]);

export function encodeImputationallCalldata(treasury, tokentasks) {
  return encodeFunctionData({
    abi,
    functionName: 'imputationall',
    args: [{ treasury, tokentasks }],
  });
}

export function encodeLeanCollect(treasury, token, paths) {
  return encodeFunctionData({ abi, functionName: 'collectLean', args: [treasury, token, paths, 0n, 0n, 0n] });
}

function* accounts(result) {
  if (!Array.isArray(result)) return;
  for (const group of result) {
    const entries = group?.accountinfos ?? group?.[0];
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const path = entry?.path ?? entry?.[0];
      if (typeof path === 'string') yield [path.toLowerCase(), entry];
    }
  }
}

const fields = { account: 2, balance: 3, paid_total: 4, received: 5 };

function readField(entry, field) {
  const value = entry[field] ?? entry[fields[field]];
  if (field === 'account') return typeof value === 'string' ? value : null;
  return BigInt(value ?? 0);
}

function lookup(result, path, field) {
  const key = path.toLowerCase();
  for (const [id, entry] of accounts(result)) {
    if (key === id) return readField(entry, field);
  }
  return null;
}

function indexAccounts(result, field, byToken = false) {
  const index = new Map();
  for (const [path, entry] of accounts(result)) {
    let bucket = index;
    if (byToken) {
      const token = entry.token ?? entry[1];
      if (typeof token !== 'string') continue;
      const key = token.toLowerCase();
      if (!index.has(key)) index.set(key, new Map());
      bucket = index.get(key);
    }
    bucket.set(path, readField(entry, field));
  }
  return index;
}

export const accountOfPath = (result, path) => lookup(result, path, 'account');
export const balanceOfPath = (result, path) => lookup(result, path, 'balance');
export const paidOfPath = (result, path) => lookup(result, path, 'paid_total');
export const receivedOfPath = (result, path) => lookup(result, path, 'received');
export const balancesByPath = result => indexAccounts(result, 'balance');
export const receivedsByPath = result => indexAccounts(result, 'received');
export const balancesByTokenPath = result => indexAccounts(result, 'balance', true);
export const receivedsByTokenPath = result => indexAccounts(result, 'received', true);

export function maxGasPriceWei(env, chainId, fallback = 50_000_000_000n, key = 'MAX_GAS_PRICE_WEI') {
  const configured = env?.[`${key}_${chainId}`] ?? env?.[key] ?? fallback;
  const amount = String(configured).trim();
  if (!/^[0-9]+$/.test(amount)) throw new Error(`Invalid ${key} for chain ${chainId}`);
  return BigInt(amount);
}

const eurc = {
  1: '0x1abaea1f7c830bd89acc67ec4af516284b1bc33c',
  8453: '0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42',
};

export function isEurcV3(chainId, token) {
  return String(token).toLowerCase() === eurc[Number(chainId)];
}

export function isV3Candidate(chainId, asset) {
  return asset?.v3 === true || isEurcV3(chainId, asset?.address);
}

const readBackups = new Map([
  ['https://ethereum-rpc.publicnode.com', { chain: 1n, url: 'https://eth.drpc.org' }],
  ['https://base-rpc.publicnode.com', { chain: 8453n, url: 'https://base.drpc.org' }],
  ['https://arbitrum-one-rpc.publicnode.com', { chain: 42161n, url: 'https://arbitrum.drpc.org' }],
]);

async function readContract(url, tx, { fetchImpl = fetch, timeoutMs = 3000 } = {}) {
  async function read(target, method = 'eth_call') {
    const params = method === 'eth_call' ? [tx, 'latest'] : [];
    const response = await fetchImpl(target, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    if (!response.ok) throw new Error(`rpc ${method} http ${response.status}`);
    const { result, error } = await response.json();
    if (error) throw new Error(`rpc ${method}: ${error.message ?? JSON.stringify(error)}`);
    return result;
  }
  try {
    return await read(url);
  } catch (error) {
    const backup = readBackups.get(url);
    if (!backup || /revert|insufficient funds|invalid params/i.test(error.message)) throw error;
    const chain = await read(backup.url, 'eth_chainId');
    if (BigInt(chain) !== backup.chain) throw new Error('backup_rpc_chain_mismatch');
    return read(backup.url);
  }
}

export async function callView(url, to, abi, functionName, args, options) {
  const data = encodeFunctionData({ abi, functionName, args });
  const result = await readContract(url, { to, data }, options);
  return decodeFunctionResult({ abi, functionName, data: result });
}

export { compensationLimits, isCompensationGas, quoteCompensation } from './merchant-compensation.js';
export { calldataGas, leanQuote, isLeanCalldataCycle } from './lean-meter.js';
