import { readFileSync } from 'node:fs'
import edr from '@nomicfoundation/edr'
import { BrowserProvider, ContractFactory, Wallet, getBytes, parseEther } from 'ethers'
import solc from 'solc'

const sourceName = 'OrderSweepLab.sol'
const read = url => readFileSync(new URL(url), 'utf8')
const output = JSON.parse(solc.compile(JSON.stringify({
  language: 'Solidity',
  sources: { [sourceName]: { content: read(new URL(sourceName, import.meta.url)) } },
  settings: {
    evmVersion: 'cancun',
    optimizer: { enabled: true, runs: 200 },
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } }
  }
}), {
  import: path => ({ contents: read(import.meta.resolve(path)) })
}))
for (const diagnostic of output.errors ?? []) {
  if (diagnostic.severity === 'error') throw new Error(diagnostic.formattedMessage)
}
export const contracts = output.contracts[sourceName]

const context = new edr.EdrContext()
await context.registerProviderFactory(edr.L1_CHAIN_TYPE, edr.l1ProviderFactory())
const actors = Array.from({ length: 4 }, () => Wallet.createRandom())

async function memoryChain() {
  const gasLimit = 30_000_000n
  const chain = await context.createProvider(edr.L1_CHAIN_TYPE, {
    chainId: 31337n,
    networkId: 31337n,
    hardfork: edr.CANCUN,
    allowBlocksWithSameTimestamp: false,
    allowUnlimitedContractSize: false,
    bailOnCallFailure: true,
    bailOnTransactionFailure: true,
    coinbase: new Uint8Array(20),
    defaultTransactionGasLimit: gasLimit,
    initialBaseFeePerGas: 1_000_000_000n,
    minGasPrice: 0n,
    network: { genesisBlockGasLimit: gasLimit },
    mining: { autoMine: true, blockGasLimit: gasLimit, memPool: { order: edr.MineOrdering.Fifo } },
    observability: {},
    ownedAccounts: [],
    precompileOverrides: [],
    genesisState: [
      ...edr.l1GenesisState(edr.SpecId.Cancun),
      ...actors.map(({ address }) => ({ address: getBytes(address), balance: parseEther('10') }))
    ]
  }, {
    enable: false,
    decodeConsoleLogInputsCallback: () => [],
    printLineCallback: () => {}
  }, { subscriptionCallback: () => {} }, new edr.ContractDecoder())

  let id = 0
  async function request({ method, params = [] }) {
    const { data } = await chain.handleRequest(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }))
    const { result, error } = typeof data === 'string' ? JSON.parse(data) : data
    if (error) throw Object.assign(new Error(error.message), {
      code: error.code, data: error.data?.data ?? error.data
    })
    return result
  }
  return new BrowserProvider({ request }, 31337, { cacheTimeout: -1, staticNetwork: true })
}

export async function fixture() {
  const provider = await memoryChain()
  const [deployer, payer, executor, replacement] = actors.map(actor => actor.connect(provider))
  async function deploy({ abi, evm }, ...args) {
    const contract = await new ContractFactory(abi, evm.bytecode.object, deployer).deploy(...args)
    return contract.waitForDeployment()
  }
  const factory = await deploy(contracts.OrderFactory)
  const token = await deploy(contracts.TestToken, payer.address)
  return { provider, factory, token, payer, executor, replacement }
}
