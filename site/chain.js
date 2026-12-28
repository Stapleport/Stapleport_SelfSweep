import { toHex } from 'viem'
import { NATIVE, encodeImputationallCalldata, encodeLeanCollect, maxGasPriceWei } from '@stapleport/collect-kit'
import { addressOf, channelInput, createReader, fail, isHash, protocolFee, quantity } from './chain-read.js'
import { createConfirmation } from './chain-confirm.js'
import { testnet } from './networks.js'

export { CHAIN_ID, HUB, RPC, readSnapshot, readTreasuryLogs } from './chain-read.js'

export async function wallet(provider, method, params) {
  if (typeof provider?.request !== 'function') fail('no-wallet', 'Open this page in a browser with an injected wallet.')
  try {
    return await provider.request(params ? { method, params } : { method })
  } catch (cause) {
    if (method === 'wallet_switchEthereumChain' && (cause?.code === 4902 || cause?.data?.originalError?.code === 4902)) {
      fail('chain-mismatch', 'The selected chain is missing from your wallet.', cause)
    }
    if (cause?.code === 4001 || /reject|denied|declined|cancel/i.test(cause?.message)) {
      if (method.startsWith('wallet_')) fail('switch-rejected', 'The network switch was cancelled.', cause)
      fail('user-rejected', 'The wallet request was cancelled.', cause)
    }
    if (/insufficient funds|exceeds .*balance/i.test(cause?.message)) {
      fail('insufficient-funds', 'The signer needs native currency for gas.', cause)
    }
    fail('wallet-failed', 'Wallet request failed. Check the wallet before retrying.', cause)
  }
}

function selected(accounts) {
  if (!Array.isArray(accounts) || !accounts.length) fail('no-account', 'Connect an account in your wallet.')
  return addressOf(accounts[0], 'wallet')
}

export async function connectWallet(provider = globalThis.ethereum) {
  return selected(await wallet(provider, 'eth_requestAccounts'))
}

export function createSession(network = testnet, options) {
  const reader = createReader(network, options)
  const { blockAt, channelAt, hubView, logAddressAt, logsAt, rpc, settingsAt } = reader
  const { chainId: CHAIN_ID, hub: HUB, rpc: RPC, token: TOKEN } = network
  const confirmSweep = createConfirmation(reader)
  const chainId = toHex(CHAIN_ID)
  const prepared = new WeakMap()
  const sending = new Set()
  const submitted = new WeakMap()
  const pending = new Map()

  async function switchChain(provider = globalThis.ethereum) {
    const onChain = async () => Number(await wallet(provider, 'eth_chainId')) === CHAIN_ID
    if (await onChain()) return CHAIN_ID
    try {
      await wallet(provider, 'wallet_switchEthereumChain', [{ chainId }])
    } catch (cause) {
      if (cause?.code !== 'chain-mismatch') throw cause
      await wallet(provider, 'wallet_addEthereumChain', [{
        chainId,
        chainName: network.name,
        rpcUrls: [RPC],
        nativeCurrency: { name: network.gas === 'USDSP' ? 'Stapleport USD' : network.gas, symbol: network.gas, decimals: 18 },
      }])
      if (!await onChain()) await wallet(provider, 'wallet_switchEthereumChain', [{ chainId }])
    }
    if (!await onChain()) fail('chain-mismatch', 'Select the selected network in your wallet.')
    return CHAIN_ID
  }

  async function checkWallet(provider, account) {
    const [accounts, id] = await Promise.all([wallet(provider, 'eth_accounts'), wallet(provider, 'eth_chainId')])
    if (Number(id) !== CHAIN_ID) fail('chain-mismatch', 'Switch your wallet to the selected network.')
    if (selected(accounts) !== account) fail('account-changed', 'The wallet account changed. Connect again.')
  }

  function callData({ mode, treasury, path }) {
    if (mode === 'normal') return encodeImputationallCalldata(treasury, [{ token: TOKEN, paths: [path] }])
    if (mode === 'lean') return encodeLeanCollect(treasury, TOKEN, [path])
    fail('invalid-mode', 'Select normal or lean collection.')
  }

  function transaction({ account, data, gasPrice, gas }) {
    return { from: account, to: HUB, data, value: '0x0', gasPrice: toHex(gasPrice), ...(gas && { gas: toHex(gas) }) }
  }

  async function quote(target) {
    const { treasury, account, mode, data } = target
    const { blockNumber } = await blockAt('latest')
    const [channel, settings, logic, price, funds] = await Promise.all([
      channelAt(target, blockNumber),
      settingsAt(treasury, blockNumber),
      hubView('logicOf', [data.slice(0, 10)], blockNumber),
      rpc('eth_gasPrice'),
      rpc('eth_getBalance', [account, 'pending']),
    ])
    if (logic === NATIVE) fail('unverified-logic', 'The selected entry is unavailable on this Hub.')
    if (![NATIVE, account].includes(settings.collectAuth) && account !== treasury) {
      fail('no-permission', 'Use the treasury or its authorized collector.')
    }
    if (mode === 'normal' && settings.eventSwitch) {
      fail('event-mode', 'This treasury uses event-only logs. Normal storage collection is unavailable.')
    }
    if (!channel.balance) fail('empty-balance', 'This channel has no balance to collect.')
    const gasPrice = quantity(price)
    const walletBalance = quantity(funds)
    if (gasPrice > maxGasPriceWei({}, CHAIN_ID)) fail('gas-price-high', 'Gas price exceeds the SelfSweep limit of 50 gwei.')
    if (walletBalance < gasPrice * 21000n) fail('insufficient-funds', 'The signer needs native currency for gas.')
    let fee = 0n
    let logAddress = null
    if (mode === 'normal') {
      logAddress = await logAddressAt(blockNumber)
      const [rates] = await Promise.all([
        hubView('systeminfo', [], blockNumber),
        logsAt(logAddress, treasury, blockNumber, 0n, 1n),
      ])
      fee = protocolFee(channel.balance, rates, settings.feeExempt)
    }
    const tx = transaction({ account, data, gasPrice })
    let estimatedGas
    try {
      estimatedGas = quantity(await rpc('eth_estimateGas', [tx]))
      if (estimatedGas < 21000n) fail('invalid-gas', 'Invalid gas estimate.')
    } catch (cause) {
      fail('simulation-failed', 'Gas estimation failed. Refresh the channel and check the signer.', cause)
    }
    const buffered = (estimatedGas * 12n + 9n) / 10n
    const gas = target.gas && target.gas > buffered ? target.gas : buffered
    if (gas > 6000000n) fail('invalid-gas', 'Gas exceeds the application limit.')
    const gasCost = gas * gasPrice
    if (walletBalance < gasCost) fail('insufficient-funds', 'The signer needs more native currency for the gas limit.')
    try {
      const result = await rpc('eth_call', [{ ...tx, gas: toHex(gas) }, 'latest'])
      if (result !== '0x') fail('invalid-result', 'Unexpected simulation result.')
    } catch (cause) {
      fail('simulation-failed', 'Transaction simulation failed. Refresh the channel and retry.', cause)
    }
    return { ...target, ...channel, ...settings, blockNumber, logic, logAddress,
      fee, net: channel.balance - fee, estimatedGas, gas, gasPrice, gasCost }
  }

  function assertAvailable(channel) {
    if (sending.has(channel)) fail('busy', 'A wallet request for this channel is in progress.')
    if (pending.has(channel)) {
      const hash = pending.get(channel)
      throw Object.assign(new Error('Check the pending transaction before collecting again.'), { code: 'receipt-pending', hash })
    }
  }

  async function prepareSweep({ treasury, order, account, mode = 'normal', provider = globalThis.ethereum }) {
    if (!account) fail('no-account', 'Connect an account in your wallet.')
    const target = { ...channelInput({ treasury, order }), account: addressOf(account, 'wallet'), mode }
    const data = callData(target)
    await checkWallet(provider, target.account)
    const plan = Object.freeze(await quote({ ...target, data }))
    assertAvailable(plan.address)
    await checkWallet(provider, target.account)
    prepared.set(plan, provider)
    return plan
  }

  async function checkSweep(plan) {
    const hash = submitted.get(plan)
    if (!hash) fail('no-transaction', 'No transaction has been submitted for this preview.')
    try {
      const result = await confirmSweep(plan, hash)
      if (pending.get(plan.address) === hash) pending.delete(plan.address)
      return result
    } catch (error) {
      if (error.code === 'reverted' && pending.get(plan.address) === hash) pending.delete(plan.address)
      throw Object.assign(error, { hash })
    }
  }

  async function sendSweep(plan, { onHash, provider = globalThis.ethereum } = {}) {
    if (!prepared.has(plan) || prepared.get(plan) !== provider) fail('stale-plan', 'Request a new preview in this wallet.')
    assertAvailable(plan.address)
    prepared.delete(plan)
    sending.add(plan.address)
    try {
      await checkWallet(provider, plan.account)
      const fresh = await quote(plan)
      if (['address', 'balance', 'paid', 'fee', 'logic', 'collectAuth', 'logAddress', 'gasPrice'].some(k => fresh[k] !== plan[k])
        || fresh.gas > plan.gas) fail('stale-plan', 'The channel or fees changed. Review a new preview.')
      await checkWallet(provider, plan.account)
      const hash = await wallet(provider, 'eth_sendTransaction', [{ ...transaction(plan), chainId }])
      if (!isHash(hash)) fail('wallet-failed', 'No valid transaction hash was returned. Check your wallet before retrying.')
      pending.set(plan.address, hash)
      submitted.set(plan, hash)
      try {
        onHash?.(hash)
      } catch (cause) {
        throw Object.assign(new Error('The transaction was submitted. Check the receipt without signing again.', { cause }),
          { code: 'receipt-pending', hash })
      }
    } finally {
      sending.delete(plan.address)
    }
    return checkSweep(plan)
  }

  return Object.freeze({ ...reader, switchChain, checkWallet, prepareSweep, checkSweep, sendSweep })
}

export const { switchChain, prepareSweep, checkSweep, sendSweep } = createSession()
