import { pathToFileURL } from 'node:url';
import {
  createPublicClient, encodeFunctionData, erc20Abi, http, isAddress, isAddressEqual,
  keccak256, maxUint256, stringToBytes, zeroAddress,
} from 'viem';
import config from './collect.json' with { type: 'json' };

const { chainId, hub, token, decimals, abi } = config;

class CollectError extends Error {}

function check(ok, message) {
  if (!ok) throw new CollectError(message);
}

function channelPath(treasury, channel) {
  check(isAddress(treasury) && treasury !== zeroAddress, 'Invalid TREASURY');
  check(typeof channel === 'string' && channel.trim().length > 0, 'Missing CHANNEL');
  return keccak256(stringToBytes(channel));
}

function units(value) {
  check(typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value), 'Expected a decimal integer string');
  const amount = BigInt(value);
  check(amount < maxUint256, 'Invalid amount or failed read');
  return amount;
}

export function isPaid(baseline, received, expected) {
  const delta = units(received) - units(baseline);
  const due = units(expected);
  check(delta >= 0n && due > 0n, 'Review baseline and expected amount');
  return delta >= due;
}

export function encodeImputationAll(treasury, channel) {
  const path = channelPath(treasury, channel);
  return encodeFunctionData({
    abi, functionName: 'imputationall',
    args: [{ treasury, tokentasks: [{ token, paths: [path] }] }],
  });
}

export async function readCollect({ RPC_URL, TREASURY, CHANNEL } = process.env, operator) {
  const path = channelPath(TREASURY, CHANNEL);
  const url = URL.canParse(RPC_URL) && new URL(RPC_URL);
  check(url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password, 'Invalid RPC_URL');
  try {
    const client = createPublicClient({
      ccipRead: false,
      transport: http(RPC_URL, { retryCount: 0, fetchOptions: { redirect: 'error' } }),
    });
    check(chainId === 56 && await client.getChainId() === chainId, 'Expected BSC (56)');
    const blockNumber = await client.getBlockNumber();
    const read = (functionName, args = []) => client.readContract({ address: hub, abi, functionName, args, blockNumber });
    const [version, precision] = await Promise.all([
      read('Stapleport_version'),
      client.readContract({ address: token, abi: erc20Abi, functionName: 'decimals', blockNumber }),
    ]);
    check(version === BigInt(config.version) && precision === decimals && decimals === 18, 'Unexpected Collect version or token decimals');
    const [wallet, groups] = await Promise.all([
      read('getwalletadd', [TREASURY, path]),
      read('gettokensreceiveds', [TREASURY, [{ token, paths: [path] }]]),
    ]);
    check(groups.length === 1 && groups[0].accountinfos.length === 1, 'Expected one channel');
    const row = groups[0].accountinfos[0];
    check(wallet !== zeroAddress && isAddressEqual(row.account, wallet) &&
      isAddressEqual(row.token, token) && row.path === path, 'Channel mismatch');
    check(row.received < maxUint256 && row.balance + row.paid_total === row.received &&
      groups[0].total_received === row.received, 'Invalid receipt');
    const snapshot = { blockNumber: blockNumber.toString(), path, wallet, received: row.received.toString() };
    if (operator === undefined) return snapshot;
    check(isAddress(operator) && operator !== zeroAddress, 'Set OPERATOR to a public BSC address');
    const [settings, [exempt], rates] = await Promise.all([
      read('treasury_settings', [TREASURY]), read('fee_state', [TREASURY]), read('systeminfo'),
    ]);
    const auth = settings.collect_auth;
    check(auth === zeroAddress || isAddressEqual(operator, auth) ||
      isAddressEqual(operator, TREASURY), 'Operator cannot trigger this sweep');
    const fee = exempt ? 0n : [rates.owner_fee, rates.helper_fee, rates.affiliate_fee]
      .reduce((sum, rate) => sum + row.balance * rate / 10n ** 18n, 0n);
    check(fee <= row.balance, 'Invalid fees');
    if (row.balance > 0n) {
      await client.simulateContract({
        address: hub, abi, functionName: 'imputationall', account: operator, blockNumber,
        args: [{ treasury: TREASURY, tokentasks: [{ token, paths: [path] }] }],
      });
    }
    return { ...snapshot, preview: {
      simulation: row.balance > 0n ? 'passed' : 'skipped-empty',
      balance: String(row.balance), exempt, protocolFee: String(fee),
      netBeforeGas: String(row.balance - fee),
    } };
  } catch (error) {
    if (error instanceof CollectError) throw error;
    throw new CollectError('RPC or contract read failed');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const operator = process.argv.includes('--preview') ? process.env.OPERATOR || '' : undefined;
    console.log(JSON.stringify(await readCollect(process.env, operator)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
