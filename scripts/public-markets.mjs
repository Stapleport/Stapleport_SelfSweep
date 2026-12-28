import { markets, testToken } from '../site/networks.js'
import registry from '../registry.json' with { type: 'json' }

const names = new Set(['gettokensreceiveds', 'long_system_log', 'treasuryView', 'systeminfo', 'logicOf', 'collectLean', 'imputationall', 'LeanCollect', 'CollectEventMode'])
const chains = Object.fromEntries(markets.map(m => [m.chainId, {
  meta: { rpc: m.rpc }, Imputations: m.hub, LongSystemLog: m.logAddress, [m.asset]: m.token,
}]))
chains[testToken.chainId].Test_usdt = testToken.token
const abi = registry.contracts.Imputations.abi.filter(x => names.has(x.name))
export const compact = { chains, contracts: { Imputations: { abi } } }
