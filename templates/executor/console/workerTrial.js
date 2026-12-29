import { decodeFunctionResult, encodeFunctionData, http, isAddress, zeroAddress } from 'viem';
import registry from '../registry.json' with { type: 'json' };
import { readReceipts } from '../src/portable/collect-kit/receipts.js';

export { accountOfPath, balanceOfPath, receivedOfPath, orderToPath, buildOrder } from '@stapleport/collect-kit';

const chainId = 78756;
const chain = registry.chains[chainId];
const abi = registry.contracts.Imputations.abi;
const rpc = http(chain.meta.rpc, {
  retryCount: 0,
  timeout: 10000,
  fetchOptions: { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' },
})({});

export const trialCaller = async (functionName, params) => {
  if (!Array.isArray(params) || params.length !== 2) throw Error('invalid-trial-channel');
  const [treasury, target] = params;
  const wallet = functionName === 'getwalletadd';
  if (!isAddress(treasury) || treasury === zeroAddress) throw Error('invalid-trial-channel');
  if (!wallet && (functionName !== 'gettokensreceiveds' || !Array.isArray(target) || target.length !== 1
    || target[0]?.token !== zeroAddress || !Array.isArray(target[0].paths) || target[0].paths.length !== 1)) {
    throw Error('invalid-trial-channel');
  }
  const path = wallet ? target : target[0].paths[0];
  if (typeof path !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(path)) throw Error('invalid-trial-channel');

  const id = await rpc.request({ method: 'eth_chainId' });
  if (BigInt(id) !== BigInt(chainId)) throw Error('trial-chain-mismatch');
  const data = encodeFunctionData({ abi, functionName, args: params });
  const raw = await rpc.request({ method: 'eth_call', params: [{ to: chain.Imputations, data }, 'latest'] });
  const result = decodeFunctionResult({ abi, functionName, data: raw });
  if (wallet) {
    if (!isAddress(result) || result === zeroAddress) throw Error('trial-channel-mismatch');
    return result;
  }
  try {
    readReceipts(target, result, { isAddress });
  } catch {
    throw Error('trial-channel-mismatch');
  }
  return result;
};
