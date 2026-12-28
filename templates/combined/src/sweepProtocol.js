// Shared verbatim by the Collect console and both signing templates.
import { isAddress, zeroAddress } from 'viem';
import { consoleNetworks, uuid } from './consoleProtocol.js';

export const DEFAULTS = Object.freeze({ intervalMinutes: 5, dailyLimit: 24, maxGasGwei: '50', maxFee: '0.01' });
export const MAX_SCOPES = 12;
export const MAX_CHANNELS = 200;
export const scopeKey = ({ chainId, token }) => chainId + ':' + token.toLowerCase();
const network = id => Number.isSafeInteger(id) && Object.hasOwn(consoleNetworks, id);
const wallet = value => typeof value === 'string' && isAddress(value) && value !== zeroAddress;
const validAmount = (v, decimals, max) => typeof v === 'string' && /^\d{1,30}(\.\d{1,18})?$/.test(v) &&
  (v.split('.')[1]?.length ?? 0) <= decimals && BigInt(v.replace('.', '')) > 0n &&
  (max === undefined || BigInt(v.split('.')[0] + (v.split('.')[1] ?? '').padEnd(decimals, '0')) <= BigInt(max) * 10n ** BigInt(decimals));
const bad = () => { throw Error('policy'); };

function cleanScope(input) {
  const { chainId, token, threshold, orders } = input ?? {};
  if (!network(chainId) || typeof token !== 'string' || !isAddress(token) || !validAmount(threshold, 18) ||
    typeof orders !== 'string' || orders.length > 4096 || /[\p{Cc}\p{Cf}]/u.test(orders)) bad();
  const ids = orders.trim() ? [...new Set(orders.split(',').map(id => id.trim()))] : [];
  if (ids.length > MAX_CHANNELS ||
    ids.some(id => !id || id === '<SET_ME>' || id.startsWith('<SET_ME>-'))) bad();
  return { chainId, token, threshold, orders: ids.join(',') };
}

export function cleanPlan(input) {
  const { treasury, scopes, intervalMinutes, dailyLimit, maxGasGwei, maxFee, device } = input ?? {};
  if (!wallet(treasury) || !Array.isArray(scopes) || !scopes.length || scopes.length > MAX_SCOPES ||
    !Number.isInteger(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 1440 || intervalMinutes % 5 ||
    !Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 288 ||
    !validAmount(maxGasGwei, 9, 10000) || !validAmount(maxFee, 18, 1) ||
    typeof device !== 'string' || (device && !/^0x04[0-9a-f]{128}$/.test(device))) bad();
  const ranges = scopes.map(cleanScope);
  if (new Set(ranges.map(scopeKey)).size !== ranges.length ||
    new TextEncoder().encode(JSON.stringify(ranges)).length > 24576) bad();
  return { treasury, scopes: ranges, intervalMinutes, dailyLimit, maxGasGwei, maxFee, device };
}

export const BACKUP_ROUNDS = 600000;
export const hex32 = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value);
const actions = {
  createBackup: 'Encrypt and export the existing executor wallet for the first time / 首次加密导出已有执行钱包',
  downloadBackup: 'Download the existing encrypted executor backup / 下载已有的执行钱包加密备份',
  status: 'Read settings, permissions and gas / 查看设置、授权和 Gas',
  pause: 'Pause automatic sweeps / 暂停自动归集',
  rehearse: 'Save and simulate only / 保存并仅演练',
  enable: 'Enable automatic transactions and spend executor gas / 开启自动实发并由执行钱包支付 Gas',
};

export function planCommand(input) {
  const { action, nonce, chainId, version, executor } = input ?? {};
  if (!uuid(nonce) || typeof action !== 'string' || !Object.hasOwn(actions, action)) throw Error('request');
  if (action === 'status' && network(chainId)) return { action, nonce, chainId };
  if (action === 'status' || !uuid(version)) throw Error('request');
  if (action === 'createBackup') {
    const { salt, keyHash } = input;
    if (!wallet(executor) || !hex32(salt) || !hex32(keyHash)) throw Error('request');
    return { action, nonce, version, executor, salt, keyHash };
  }
  if (action === 'downloadBackup') {
    if (!wallet(executor)) throw Error('wallet');
    return { action, nonce, version, executor };
  }
  if (action === 'pause') return { action, nonce, version };
  const policy = cleanPlan(input.policy);
  if (!wallet(executor) || executor.toLowerCase() === policy.treasury.toLowerCase()) throw Error('wallet');
  return { action, nonce, version, executor, policy };
}

export function planMessage(origin, data) {
  return [
    'Stapleport Collect · SelfSweep v2', origin, actions[data.action],
    ...(data.policy ? ['Includes previously registered channels in these scopes. 包含这些范围内已登记的通道。'] : []),
    ...(data.policy?.device ? ['Allow this browser key to register new channels in the selected scopes. 授权以下浏览器密钥在所选范围登记新通道。'] : []),
    JSON.stringify(data, null, 2),
  ].join('\n');
}

// A browser may append one path only. Its signatures cannot authorize settings or transactions.
export function channelCommand(input) {
  const { treasury, chainId, token, path, version, at } = input ?? {};
  if (!wallet(treasury) || !network(chainId) || typeof token !== 'string' || !isAddress(token) ||
      !uuid(version) || !Number.isSafeInteger(at) || typeof path !== 'string' || !/^0x(?!0{64}$)[0-9a-f]{64}$/i.test(path)) throw Error('request');
  return { treasury: treasury.toLowerCase(), chainId, token: token.toLowerCase(), path: path.toLowerCase(), version, at };
}

export const channelMessage = (origin, data) => new TextEncoder().encode(
  ['Stapleport Collect · register channel v2', origin, JSON.stringify(data)].join('\n')
);
