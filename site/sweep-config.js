import { getAddress, isAddress, parseEther, zeroAddress } from 'viem'
import { executorBody } from './executor-plan.js'
import { availableAssets } from './networks.js'
import { isAmbiguousChannel } from '../src/portable/collect-kit/receipts.js'

const fail = code => { throw Object.assign(new Error(code), { code }) }
const requireThat = (ok, code) => { if (!ok) fail(code) }

export function executorAddress(raw, network, snapshot) {
  const value = typeof raw === 'string' ? raw.trim() : ''
  requireThat(isAddress(value), 'executor-address')
  const result = getAddress(value)
  const restricted = [zeroAddress, network.hub, network.token, network.logAddress, snapshot?.treasury, snapshot?.address,
    '0x1111111111111111111111111111111111111111']
  requireThat(!restricted.some(s => s?.toLowerCase() === result.toLowerCase()), 'executor-address')
  return result
}

export function configVars({ network, snapshot, operator, strategy, advance, share }) {
  requireThat(availableAssets.includes(network), 'invalid-snapshot')
  const order = snapshot?.order
  requireThat(typeof order === 'string' && order.length > 0 && order.length <= 100 &&
    !/[\s,\u0000-\u001f\u007f]/u.test(order) && !isAmbiguousChannel(order) &&
    !/^(?:[0-9a-f]{64}|ssx_.+)$/i.test(order), 'invalid-snapshot')
  requireThat(['normal', 'lean', 'reimburse'].includes(strategy), 'invalid-mode')
  const compensate = strategy === 'reimburse'
  const mode = strategy === 'normal' ? 'normal' : 'lean'
  const gasMode = compensate ? 'auto' : 'manual'
  let target
  try { target = executorBody({ network, snapshot, mode, gasMode }) }
  catch { fail('invalid-snapshot') }
  requireThat(![network.logAddress, '0x1111111111111111111111111111111111111111'].includes(target.treasury), 'invalid-snapshot')
  const account = executorAddress(operator, network, snapshot)
  requireThat([account, zeroAddress].includes(snapshot.collectAuth), 'no-permission')
  requireThat(strategy !== 'normal' || (!snapshot.eventSwitch && !snapshot.logError), 'event-mode')
  if (compensate) {
    requireThat(typeof advance === 'string' && /^(0|[1-9]\d{0,12})(\.\d{1,18})?$/.test(advance) &&
      parseEther(advance) > 0n && /^[1-9]\d{0,2}$/.test(share) && Number(share) <= 150, 'executor-cap')
  }
  return {
    CHAIN_IDS: String(network.chainId), TREASURY: target.treasury, EXECUTOR_ADDRESS: account, CHANNEL_ORDERS: order,
    MIN_SWEEP: JSON.stringify({ [network.token === zeroAddress ? 'native' : network.token]: '0.01' }),
    SWEEP_MODE: mode, GAS_MODE: gasMode,
    MAX_GAS_ADVANCE_WEI: compensate ? String(parseEther(advance)) : '0', MAX_ADVANCE_BPS: compensate ? String(share) : '100',
    SCHEDULED: 'false', DRY_RUN: 'true',
  }
}
