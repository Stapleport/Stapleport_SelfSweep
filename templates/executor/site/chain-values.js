import { parseAbi } from 'viem'

export const logAbi = parseAbi([
  'struct LogUint { uint256 subId; string name; uint256 amount; }',
  'struct LogAddress { uint256 subId; string name; address target; }',
  'struct LogData { uint256 subId; string name; bytes data; }',
  'struct Entry { uint256 id; uint256 timestamp; address user; uint256 actionId; string kind; LogUint[] uints; LogAddress[] addresses; LogData[] datas; }',
  'struct Page { Entry[] logs; uint256 totalCount; bool hasMore; }',
  'function getUserLogs(address contractAddress, address user, uint256 offset, uint256 limit) view returns (Page result)',
])

export function fail(code, message, cause) {
  throw Object.assign(new Error(message, { cause }), { code })
}

export const isHash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value)

export function quantity(value) {
  if (typeof value !== 'string' || !/^0x[0-9a-f]+$/i.test(value)) {
    fail('rpc-failed', 'The RPC returned an invalid number.')
  }
  return BigInt(value)
}

export function protocolFee(amount, rates, exempt) {
  if (exempt) return 0n
  const fee = [rates.owner_fee, rates.helper_fee, rates.affiliate_fee]
    .reduce((sum, rate) => sum + amount * rate / 10n ** 18n, 0n)
  if (fee >= amount) fail('invalid-fee', 'The contract fees would consume the entire balance.')
  return fee
}
