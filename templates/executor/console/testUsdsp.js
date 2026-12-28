import { isAddress, zeroAddress } from 'viem';
import { REMOTE_TEST_CHAIN_ID as chainId, selectAsset } from './client.js';
import { faucetClient } from './consoleEnvironment.jsx';

const base = (import.meta.env.VITE_FAUCET_API_BASE ?? '/faucet').replace(/\/+$/, '');
const options = { cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' };
const oneUSDSP = 10n ** 18n;

export async function readTestBalance(target, signal) {
  if (chainId !== 78756 || !isAddress(target) || target === zeroAddress) throw Error('target');
  const timeout = AbortSignal.timeout(12000);
  const response = await fetch(base + '/balance/' + target.toLowerCase() + '?chainId=' + chainId + '&asset=native', {
    ...options, signal: AbortSignal.any ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const account = response.ok && await response.json();
  signal.throwIfAborted();
  if (account?.chainId !== chainId || account.asset !== 'native' || account.kind !== 'native' ||
      account.symbol !== 'USDSP' || typeof account.balance !== 'string' || !/^\d{1,78}$/.test(account.balance)) {
    throw Error('balance');
  }
  return BigInt(account.balance).toString();
}

export async function claimTestUsdsp(target, signal, beforeSend) {
  if (chainId !== 78756 || !isAddress(target) || target === zeroAddress) return { state: 'unavailable' };
  const asset = selectAsset(await faucetClient.fetchAssets(chainId, { signal }));
  if (asset?.kind !== 'native' || asset.asset !== zeroAddress || asset.symbol !== 'USDSP' ||
      asset.decimals !== 18 || asset.registered !== true || asset.enabled !== true ||
      !/^\d{1,78}$/.test(asset.claimAmount ?? '') || BigInt(asset.claimAmount) < oneUSDSP) {
    return { state: 'unavailable' };
  }
  const balance = await readTestBalance(target, signal).catch(() => null);
  if (balance === null) return { state: 'unavailable' };
  if (balance !== '0') return { state: 'funded', balance };
  signal.throwIfAborted();
  beforeSend?.();

  try {
    const response = await fetch(base + '/claim/amount', {
      ...options, method: 'POST', headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(60000),
      body: JSON.stringify({ chainId, target, asset: zeroAddress, amount: '1' }),
    });
    if (response.status === 404) return { state: 'unavailable' };
    const data = await response.json();
    const hash = typeof data?.txHash === 'string' && /^0x(?!0{64}$)[a-f\d]{64}$/i.test(data.txHash) ? data.txHash : null;
    if (response.status === 400 && !hash) return { state: 'rejected' };
    if (response.status === 200 && data?.status === 'sent' && hash && data.amountBase === String(oneUSDSP) &&
        (!('chainId' in data) || data.chainId === chainId) && (!('asset' in data) || data.asset === zeroAddress) &&
        (!('target' in data) || String(data.target).toLowerCase() === target)) {
      return { state: 'sent', hash };
    }
    return { state: 'unknown', hash };
  } catch {
    return { state: 'unknown' };
  }
}
