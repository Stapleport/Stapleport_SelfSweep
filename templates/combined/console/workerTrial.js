import { decodeFunctionResult, encodeFunctionData, http, isAddress, zeroAddress } from 'viem';
import registry from '../registry.json' with { type: 'json' };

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
  const [treasury, groups] = params;
  const group = groups?.[0];
  const path = group?.paths?.[0];
  if (functionName !== 'gettokensreceiveds' || !isAddress(treasury) || treasury === zeroAddress
    || groups?.length !== 1 || group?.token !== zeroAddress || group.paths?.length !== 1
    || !/^0x[0-9a-f]{64}$/i.test(path)) throw Error('invalid-trial-channel');

  const id = await rpc.request({ method: 'eth_chainId' });
  if (BigInt(id) !== BigInt(chainId)) throw Error('trial-chain-mismatch');
  const data = encodeFunctionData({ abi, functionName, args: params });
  const raw = await rpc.request({ method: 'eth_call', params: [{ to: chain.Imputations, data }, 'latest'] });
  const result = decodeFunctionResult({ abi, functionName, data: raw });
  const row = result[0]?.accountinfos[0];
  if (result.length !== 1 || result[0].accountinfos.length !== 1
    || row.path !== path.toLowerCase() || row.token !== zeroAddress || row.account === zeroAddress
    || row.received !== row.balance + row.paid_total || row.received !== result[0].total_received) {
    throw Error('trial-channel-mismatch');
  }
  return result;
};
