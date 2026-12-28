// Shared verbatim by Collect and the combined and executor Cloudflare templates.
import { isAddress, zeroAddress } from 'viem';

export const consoleNetworks = {
  78756: { name: 'Stapleport Testnet', gas: 'USDSP' },
  78753: { name: 'Stapleport', gas: 'USDSP' },
  56: { name: 'BNB Smart Chain', gas: 'BNB' },
  1: { name: 'Ethereum', gas: 'ETH' },
  8453: { name: 'Base', gas: 'ETH' },
  42161: { name: 'Arbitrum One', gas: 'ETH' },
};

const actions = {
  status: 'Read settings and gas / 查看配置和 Gas',
  rehearse: 'Save and schedule dry runs / 保存并开始定时演练',
  enable: 'Enable automatic transactions / 开启自动实发',
  pause: 'Pause scheduled sweeps / 暂停定时归集',
};
const network = id => Number.isSafeInteger(id) && Object.hasOwn(consoleNetworks, id);
export const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const wallet = value => typeof value === 'string' && isAddress(value) && value !== zeroAddress;

export function cleanPolicy(policy) {
  const { chainId, treasury, token, orders, threshold } = policy ?? {};
  if (!network(chainId) || !wallet(treasury) || typeof token !== 'string' || !isAddress(token) ||
    typeof threshold !== 'string' || !/^\d{1,30}(\.\d{1,18})?$/.test(threshold) || Number(threshold) <= 0 ||
    typeof orders !== 'string' || orders.length > 4096 || /[\p{Cc}\p{Cf}]/u.test(orders)) throw Error('policy');
  const ids = [...new Set(orders.split(',').map(id => id.trim()))];
  if (ids.length > 200 || ids.some(id => !id || id === '<SET_ME>')) throw Error('policy');
  return { chainId, treasury, token, orders: ids.join(','), threshold };
}

export function command(input) {
  const { action, nonce, chainId, version, executor } = input;
  if (!uuid(nonce) || !Object.hasOwn(actions, action) || typeof action !== 'string') throw Error('request');
  if (action === 'status' && network(chainId)) return { action, nonce, chainId };
  if (action === 'status' || !uuid(version)) throw Error('request');
  if (action === 'pause') return { action, nonce, version };
  if (!wallet(executor)) throw Error('wallet');
  const policy = cleanPolicy(input.policy);
  if (policy.treasury.toLowerCase() === executor.toLowerCase()) throw Error('wallet');
  return { action, nonce, version, executor, policy };
}

export function consoleMessage(origin, data) {
  return [
    'Stapleport Collect · SelfSweep v1', origin, actions[data.action],
    ...(data.action === 'enable' ? ['The executor will spend gas and send transactions automatically. 执行钱包将支付 Gas 并自动发出交易。'] : []),
    JSON.stringify(data, null, 2),
  ].join('\n');
}
