import { pathToFileURL } from 'node:url';
import {
  createPublicClient, erc20Abi, http, isAddress, isAddressEqual,
  keccak256, maxUint256, stringToBytes, zeroAddress,
} from 'viem';
import config from './collect.json' with { type: 'json' };
import { encodeLeanCalldata, LEAN_SELECTOR, ZERO_ADDRESS } from './lean.mjs';
import { compareAmounts, readReceipts } from './receipts.js';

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
  const amounts = { received: units(received), baseline: units(baseline), due: units(expected) };
  const { relation } = compareAmounts(amounts);
  return relation === 'exact' || relation === 'excess';
}

export function readChannelReceipt(wallet, path, groups) {
  const [{ rows: [row] }] = readReceipts([{ token, paths: [path], accounts: [wallet] }], groups, { isAddress });
  check(row.received < maxUint256, 'Invalid receipt');
  return row;
}

export function encodeImputationAll(treasury, channel) {
  return encodeLeanCalldata(treasury, token, [channelPath(treasury, channel)]);
}

export async function readCollect({ RPC_URL, TREASURY, CHANNEL } = process.env, operator, clientOverride) {
  const path = channelPath(TREASURY, CHANNEL);
  if (!clientOverride) {
    const url = URL.canParse(RPC_URL) && new URL(RPC_URL);
    check(url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password, 'Invalid RPC_URL');
  }
  try {
    const client = clientOverride ?? createPublicClient({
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
    const [wallet, groups, leanLogic] = await Promise.all([
      read('getwalletadd', [TREASURY, path]),
      read('gettokensreceiveds', [TREASURY, [{ token, paths: [path] }]]),
      read('logicOf', [LEAN_SELECTOR]),
    ]);
    check(leanLogic !== ZERO_ADDRESS, 'collectLean is not registered on this Hub; stop and upgrade before sweeping');
    const row = readChannelReceipt(wallet, path, groups);
    const snapshot = { blockNumber: blockNumber.toString(), path, wallet, received: row.received.toString() };
    if (operator === undefined) return snapshot;
    check(isAddress(operator) && operator !== zeroAddress, 'Set OPERATOR to a public BSC address');
    const [settings] = await Promise.all([read('treasury_settings', [TREASURY])]);
    const auth = settings.collect_auth;
    check(auth === zeroAddress || isAddressEqual(operator, auth) ||
      isAddressEqual(operator, TREASURY), 'Operator cannot trigger this sweep');
    const data = encodeImputationAll(TREASURY, CHANNEL);
    if (row.balance > 0n) {
      await client.call({ account: operator, to: hub, data, value: 0n, blockNumber });
    }
    return { ...snapshot, preview: {
      simulation: row.balance > 0n ? 'passed' : 'skipped-empty',
      collect_auth: auth,
      protocolFee: '0',
      balance: String(row.balance),
      netBeforeGas: String(row.balance),
      unsigned: { chainId, from: operator, to: hub, value: '0x0', data },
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
