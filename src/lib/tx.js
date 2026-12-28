import registry from '../../registry.json' with { type: 'json' };
import * as kit from '@stapleport/collect-kit';
import { decodeAbiParameters, toFunctionSelector } from 'viem';

export const ABI = registry.contracts.Imputations.abi;

const LOGIC_OF_ABI = [
  { type: 'function', name: 'logicOf', stateMutability: 'view', inputs: [{ name: 'sel', type: 'bytes4' }], outputs: [{ type: 'address' }] },
];

export const LEAN_SELECTOR = toFunctionSelector('collectLean(address,address,bytes32[],uint256,uint256,uint256)');
export const LEAN_COLLECT_TOPIC = '0x4bf753ba1e2b7d53317c850c30ecfa0a61ff19f4ded1f7c838a05dd9efbd3092';

export const encodeImputationall = kit.encodeImputationallCalldata;

export const encodeCollectLean = kit.encodeLeanCollect;

export function leanCollectEvents(receipt, { hub, treasury, token, paths } = {}) {
  if (!receipt || !Array.isArray(receipt.logs)) return [];
  const events = [];
  const wantHub = String(hub ?? receipt.to ?? '').toLowerCase();
  const wantTreasury = String(treasury ?? '').toLowerCase();
  const wantToken = String(token ?? '').toLowerCase();
  const wantPaths = paths ? [...paths].map((p) => String(p).toLowerCase()) : null;
  for (const log of receipt.logs) {
    const topics = log?.topics;
    if (!Array.isArray(topics) || topics[0]?.toLowerCase() !== LEAN_COLLECT_TOPIC || topics.length < 3) continue;
    if (!log.address || log.address.toLowerCase() !== wantHub) continue;
    const logTreasury = '0x' + topics[1].slice(-40).toLowerCase();
    const logToken = '0x' + topics[2].slice(-40).toLowerCase();
    if (wantTreasury && logTreasury !== wantTreasury) continue;
    if (wantToken && logToken !== wantToken) continue;
    let swept, paidOut, helperEth, logPaths;
    try {
      [swept, paidOut, helperEth, logPaths] = decodeAbiParameters(
        [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes32[]' }],
        log.data,
      );
    } catch {
      continue;
    }
    if (wantPaths) {
      const got = new Set(logPaths.map((p) => String(p).toLowerCase()));
      if (!wantPaths.every((p) => got.has(p))) continue;
    }
    events.push({ treasury: logTreasury, token: logToken, swept, paidOut, helperEth, paths: logPaths });
  }
  return events;
}

export const callView = (rpcUrl, to, functionName, args, abi = ABI) =>
  kit.callView(rpcUrl, to, abi, functionName, args);

export const checkLeanImplementation = (rpcUrl, hub) =>
  callView(rpcUrl, hub, 'logicOf', [LEAN_SELECTOR], LOGIC_OF_ABI);
