import { getAddress, zeroAddress } from 'viem'
import registry from '../registry.json' with { type: 'json' }

const marketRpcs = {
  56: 'https://bsc-rpc.publicnode.com',
  8453: 'https://base-rpc.publicnode.com',
}

const logSP = {
  78756: '0x74F901C3ebBCDEdCe2A2E2716605Ef9998A21550',
  78753: '0x426B0962Bd698fa0735f6256FD8A34dDEB802544',
}

function market(chainId, name, gas, asset, decimals) {
  const chain = registry.chains[chainId]
  return Object.freeze({
    chainId, name, gas, asset, decimals,
    testnet: chainId === 78756,
    token: asset === gas ? zeroAddress : getAddress(chain[asset]),
    hub: getAddress(chain.Imputations),
    logAddress: getAddress(logSP[chainId] ?? chain.LongSystemLog),
    rpc: marketRpcs[chainId] ?? chain.meta.rpc,
    readRpc: chainId === 78756 ? '/rpc' : '/rpc/' + chainId,
  })
}

export const markets = Object.freeze([
  market(78756, 'Stapleport Testnet', 'USDSP', 'USDSP', 18),
  market(78753, 'Stapleport', 'USDSP', 'USDSP', 18),
  market(56, 'BNB Smart Chain', 'BNB', 'USDT', 18),
  market(1, 'Ethereum', 'ETH', 'USDT', 6),
  market(8453, 'Base', 'ETH', 'USDC', 6),
  market(42161, 'Arbitrum One', 'ETH', 'USDC', 6),
])
export const networks = Object.freeze(Object.fromEntries(markets.map(m => [m.chainId, m])))
export const testnet = markets[0]
export const testToken = Object.freeze({
  ...testnet, asset: 'TUSDT', decimals: 18,
  token: getAddress(registry.chains[testnet.chainId].Test_usdt),
  readRpc: '/rpc/78756/tusdt',
})
export const availableAssets = Object.freeze([testnet, testToken, ...markets.slice(1)])

export function marketKey(network) {
  return network.chainId === testToken.chainId && network.asset === testToken.asset
    ? '78756-tusdt' : String(network.chainId)
}

export function marketForKey(key) {
  const value = typeof key === 'number' ? String(key) : key
  return availableAssets.find(m => marketKey(m) === value)
}
