import { decodeEventLog, isAddressEqual, zeroAddress } from 'viem'
import { fail, hubAbi, protocolFee, quantity } from './chain-read.js'

export function createConfirmation(reader) {
  const { network, blockAt, channelAt, hubView, logAddressAt, logsAt, rpc, settingsAt, verifyBlock } = reader
  const { chainId: CHAIN_ID, hub: HUB, token: TOKEN } = network
  function unverified() {
    fail('receipt-unverified', 'Could not verify this transaction’s payout. Check the hash and treasury records before retrying.')
  }

  async function finalizedReceipt(hash) {
    const deadline = Date.now() + (network.testnet ? 90000 : 20000)
    while (Date.now() < deadline) {
      const receipt = await rpc('eth_getTransactionReceipt', [hash])
      if (receipt) {
        const height = quantity(receipt.blockNumber)
        const finalized = await blockAt('finalized')
        if (height <= finalized.blockNumber) {
          const block = await blockAt(height, true)
          if (height === finalized.blockNumber && block.blockHash !== finalized.blockHash) unverified()
          if (receipt.blockHash !== block.blockHash) unverified()
          return { block, receipt }
        }
      }
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
    fail('receipt-pending', 'Final confirmation is pending. Check this hash again without signing a second transaction.')
  }

  function verifyTransaction({ account, data, remote, gas, gasPrice, nonce }, hash, receipt, block) {
    const index = quantity(receipt.transactionIndex)
    const tx = block.transactions?.[index]
    if (!tx || tx.hash !== hash || receipt.transactionHash !== hash || tx.blockHash !== block.blockHash
      || quantity(tx.chainId) !== BigInt(CHAIN_ID) || quantity(tx.value) !== 0n
      || !tx.to || !receipt.to || !isAddressEqual(tx.to, HUB) || !isAddressEqual(receipt.to, HUB)
      || !isAddressEqual(tx.from, account) || !isAddressEqual(receipt.from, account)
      || tx.input !== data) unverified()
    if (remote && (quantity(tx.nonce) !== nonce || quantity(tx.gas) !== gas || quantity(tx.gasPrice) !== gasPrice)) unverified()
    if (receipt.status === '0x0') fail('reverted', 'The collection transaction reverted.')
    if (receipt.status !== '0x1' || !Array.isArray(receipt.logs)) unverified()
    return quantity(receipt.gasUsed) * quantity(receipt.effectiveGasPrice ?? tx.gasPrice)
  }

  const empty = { empty: true, swept: 0n, paidOut: 0n }

  function leanPayout(plan, events) {
    const lean = events.filter(event => event.eventName === 'LeanCollect')
    if (!lean.length && !events.length) return empty
    if (lean.length !== 1) unverified()
    const { treasury, token, paths, swept, paidOut, helperEth } = lean[0].args
    if (!isAddressEqual(treasury, plan.treasury) || token !== TOKEN
      || paths.length !== 1 || paths[0] !== plan.path) unverified()
    if (plan.gasAdvance > 0n) {
      const sold = swept - paidOut
      if (!plan.remote || plan.gasMode !== 'auto' || swept !== plan.balance || paidOut <= 0n ||
        paidOut < plan.minPayout || sold <= 0n || sold > plan.maxTokenIn || sold * 10000n > swept * 150n ||
        (TOKEN === zeroAddress ? helperEth !== plan.gasAdvance || sold !== helperEth : helperEth < plan.gasAdvance)) unverified()
      return { empty: false, swept, paidOut, helperEth }
    }
    if (paidOut !== swept || helperEth !== 0n) unverified()
    return swept ? { empty: false, swept, paidOut } : empty
  }

  async function normalPayout(plan, receipt, { blockNumber, timestamp }, events) {
    if (events.some(event => ['CollectEventMode', 'LeanCollect'].includes(event.eventName))) unverified()
    const { treasury, logAddress, path } = plan
    const previous = blockNumber - 1n
    const [before, after] = await Promise.all([channelAt(plan, previous), channelAt(plan, blockNumber)])
    if (before.address !== plan.address || after.address !== plan.address) unverified()
    if (before.paid === after.paid) return empty
    if (quantity(receipt.transactionIndex) !== 0n || after.paid - before.paid !== before.balance) unverified()
    const [settings, rates, address, past, current] = await Promise.all([
      settingsAt(treasury, previous),
      hubView('systeminfo', [], previous),
      logAddressAt(blockNumber),
      logsAt(logAddress, treasury, previous, 0n, 1n),
      logsAt(logAddress, treasury, blockNumber),
    ])
    if (settings.eventSwitch || address !== logAddress || current.logTotal <= past.logTotal) unverified()
    const matches = current.logs.filter(row =>
      row.kind === 'Collect_token' && row.timestamp === timestamp && row.amount === before.balance
      && row.paths.length === 1 && row.paths[0] === path.slice(-8)
      && !past.logs.some(old => old.id === row.id))
    if (matches.length !== 1) unverified()
    const fee = protocolFee(before.balance, rates, settings.feeExempt)
    return { empty: false, swept: before.balance, paidOut: before.balance - fee, logId: matches[0].id }
  }

  function receiptEvents(receipt) {
    const events = []
    for (const log of receipt.logs) {
      if (log.removed) unverified()
      if (!isAddressEqual(log.address, HUB)) continue
      try {
        events.push(decodeEventLog({ abi: hubAbi, data: log.data, topics: log.topics, strict: true }))
      } catch {
        unverified()
      }
    }
    return events
  }

  async function confirmSweep(plan, hash) {
    const { block, receipt } = await finalizedReceipt(hash)
    const gasCost = verifyTransaction(plan, hash, receipt, block)
    const result = { hash, blockNumber: block.blockNumber, blockHash: block.blockHash, gasCost, finalized: true }
    if (network.chainId === 8453 && receipt.l1Fee != null) result.l1Fee = quantity(receipt.l1Fee)
    let payout
    if (plan.mode === 'lean') {
      payout = leanPayout(plan, receiptEvents(receipt))
    } else {
      try {
        payout = await normalPayout(plan, receipt, block, receiptEvents(receipt))
      } catch (error) {
        if (!['receipt-unverified', 'rpc-failed', 'invalid-address', 'invalid-fee'].includes(error.code)) throw error
        payout = { review: true, empty: null, swept: null, paidOut: null }
      }
      await verifyBlock(block)
    }
    return { ...result, review: false, ...payout }
  }

  return confirmSweep
}
