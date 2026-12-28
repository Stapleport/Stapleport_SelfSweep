import { encodeFunctionData, keccak256, stringToBytes, toFunctionSelector, zeroAddress } from 'viem';

export const LEAN_SELECTOR = toFunctionSelector('collectLean(address,address,bytes32[],uint256,uint256,uint256)');
export const LEAN_COLLECT_TOPIC = keccak256(stringToBytes('LeanCollect(address,address,uint256,uint256,uint256,bytes32[])'));

export const LEAN_ABI = [
  {
    type: 'function',
    name: 'collectLean',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'treasury', type: 'address' },
      { name: 'token', type: 'address' },
      { name: 'paths', type: 'bytes32[]' },
      { name: 'gasAdvance', type: 'uint256' },
      { name: 'minOut', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
    ],
    outputs: [],
  },
];

export const LOGIC_OF_ABI = [
  {
    type: 'function',
    name: 'logicOf',
    stateMutability: 'view',
    inputs: [{ name: 'sel', type: 'bytes4' }],
    outputs: [{ type: 'address' }],
  },
];

export function encodeLeanCalldata(treasury, token, paths, { gasAdvance = 0n, minOut = 0n, deadline = 0n } = {}) {
  return encodeFunctionData({
    abi: LEAN_ABI,
    functionName: 'collectLean',
    args: [treasury, token, paths, BigInt(gasAdvance), BigInt(minOut), BigInt(deadline)],
  });
}

export const ZERO_ADDRESS = zeroAddress;
