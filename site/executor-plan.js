import { encodeFunctionData, getAddress, isAddress, keccak256, maxUint256, toBytes, zeroAddress } from 'viem'
import { encodeImputationallCalldata, encodeLeanCollect, maxGasPriceWei, orderToPath } from '@stapleport/collect-kit'
import { compensationLimits, isCompensationGas } from '../src/portable/collect-kit/merchant-compensation.js'
import { fail, hubAbi, isHash, protocolFee } from './chain-read.js'

const planKeys = [
  'chainId', 'hub', 'token', 'treasury', 'path', 'account', 'decimals', 'address', 'mode', 'gasMode',
  'dryRun', 'nonce', 'balance', 'paid', 'fee', 'net', 'gas', 'gasPrice', 'extraWei', 'gasAdvance',
  'minPayout', 'maxTokenIn', 'minOut', 'deadline', 'logic', 'logAddress', 'router', 'pair', 'validUntil',
]
const statusKeys = [
  'ok', 'chainId', 'hub', 'token', 'treasury', 'path', 'account', 'decimals', 'mode', 'gasMode', 'dryRun',
  'scheduled', 'registered', 'authorized', 'gasReserveX', 'threshold', 'maxAdvanceWei', 'maxShareBps',
]
const now = () => Math.floor(Date.now() / 1000)

function check(condition, code = 'executor-mismatch') {
  if (!condition) fail(code, 'The executor response could not be verified. Refresh the channel and preview again.')
}

function address(raw, allowZero = false) {
  check(typeof raw === 'string' && isAddress(raw) && (allowZero || raw !== zeroAddress))
  return getAddress(raw)
}

function hash(raw) {
  check(isHash(raw) && BigInt(raw) !== 0n)
  return raw.toLowerCase()
}

function amount(raw) {
  check(typeof raw === 'string' && /^(0|[1-9]\d{0,77})$/.test(raw))
  const parsed = BigInt(raw)
  check(parsed <= maxUint256)
  return parsed
}

function envelope(reply, preview) {
  check(reply && Object.getPrototypeOf(reply) === Object.prototype)
  const allowed = new Set([...statusKeys, 'gasBalance', 'pendingTx', 'pendingStatus'])
  if (preview) for (const key of [...planKeys, 'planId']) allowed.add(key)
  const fields = Object.create(null)
  for (const key of Reflect.ownKeys(reply)) {
    const entry = Object.getOwnPropertyDescriptor(reply, key)
    check(allowed.has(key) && entry.enumerable && Object.hasOwn(entry, 'value'))
    fields[key] = entry.value
  }
  check(fields.ok === true)
  return fields
}

export function executorBody({ network, snapshot, mode, gasMode }) {
  check(network && snapshot && Number.isSafeInteger(network.chainId) && network.chainId > 0)
  const chainId = network.chainId
  const hub = address(network.hub)
  const token = address(network.token, true)
  const treasury = address(snapshot.treasury)
  const path = hash(snapshot.path)
  check(new Set([hub, token, treasury]).size === 3)
  check(['normal', 'lean'].includes(mode) && ['manual', 'auto'].includes(gasMode))
  if (snapshot.order !== undefined) check(typeof snapshot.order === 'string' && snapshot.order.trim() && orderToPath(snapshot.order) === path)
  if (snapshot.chainId !== undefined) check(snapshot.chainId === chainId)
  if (snapshot.hub !== undefined) check(address(snapshot.hub) === hub)
  if (snapshot.token !== undefined) check(address(snapshot.token, true) === token)
  if (snapshot.decimals !== undefined) check(snapshot.decimals === network.decimals)
  return { chainId, hub, token, treasury, path, gasMode, mode }
}

function statusOf(reply, network, snapshot) {
  const { mode, gasMode, dryRun, scheduled, registered, authorized, maxShareBps, decimals } = reply
  const target = executorBody({ network, snapshot, mode, gasMode })
  const account = address(reply.account)
  check(reply.chainId === target.chainId && address(reply.hub) === target.hub && address(reply.token, true) === target.token
    && address(reply.treasury) === target.treasury && hash(reply.path) === target.path)
  check(Number.isInteger(decimals) && decimals >= 0 && decimals <= 36 && decimals === network.decimals)
  check(new Set([account, target.treasury, target.hub, target.token, address(snapshot.address)]).size === 5)
  check([dryRun, scheduled, registered, authorized].every(value => typeof value === 'boolean'))
  check(authorized === [zeroAddress, account].includes(address(snapshot.collectAuth, true)))
  const gasBalance = amount(reply.gasBalance)
  const threshold = amount(reply.threshold)
  const maxAdvanceWei = amount(reply.maxAdvanceWei)
  const gasReserveX = reply.gasReserveX === undefined ? 3 : reply.gasReserveX
  check(Number.isSafeInteger(gasReserveX) && gasReserveX > 0 && gasReserveX <= 2147483647)
  if (gasMode === 'manual') check(maxAdvanceWei === 0n && maxShareBps === 0)
  else check(mode === 'lean' && maxAdvanceWei > 0n && maxAdvanceWei < 10n ** 31n
    && Number.isInteger(maxShareBps) && maxShareBps > 0 && maxShareBps <= 150)
  const pendingTx = reply.pendingTx == null ? null : hash(reply.pendingTx)
  const pendingStatus = reply.pendingStatus ?? null
  check(pendingStatus === null || (typeof pendingStatus === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(pendingStatus)
    && !pendingStatus.includes('ssx_')))
  return Object.freeze({ ok: true, ...target, account, decimals, dryRun, scheduled, registered, authorized,
    gasBalance, threshold, maxAdvanceWei, maxShareBps, gasReserveX, pendingTx, pendingStatus })
}

export function readExecutorStatus(reply, { network, snapshot }) {
  return statusOf(envelope(reply, false), network, snapshot)
}

function callData({ mode, gasMode, treasury, token, path, gasAdvance, minOut, deadline }) {
  if (mode === 'normal') return encodeImputationallCalldata(treasury, [{ token, paths: [path] }])
  if (gasMode === 'manual') return encodeLeanCollect(treasury, token, [path])
  return encodeFunctionData({ abi: hubAbi, functionName: 'collectLean', args: [treasury, token, [path], gasAdvance, minOut, deadline] })
}

function verifyPlanId(reply, data, gasReserveX) {
  const plan = Object.fromEntries(planKeys.map(key => [key, reply[key]]))
  const { threshold, maxAdvanceWei, maxShareBps, planId } = reply
  const contents = JSON.stringify({ plan, data, threshold, maxAdvanceWei, maxShareBps, gasReserveX })
  check(planId === keccak256(toBytes(contents)))
  return planId
}

function verifyTiming({ validUntil, deadline }, timestamp = 0n) {
  const wall = now()
  check(Number.isSafeInteger(validUntil) && validUntil > wall && validUntil <= wall + 90, 'preview_expired')
  if (deadline) {
    const time = timestamp > BigInt(wall) ? timestamp : BigInt(wall)
    check(deadline > time + 10n && deadline <= time + 180n, 'quote_expired')
  }
}

function verifyCosts(plan) {
  const { mode, gasMode, token, gas, gasPrice, extraWei, gasAdvance, maxAdvanceWei, maxShareBps,
    balance, fee, net, minPayout, maxTokenIn, minOut, deadline, router, pair, logAddress } = plan
  check(gas >= 21000n && gas <= 6000000n && gasPrice > 0n && gasPrice <= maxGasPriceWei({}, plan.chainId), 'invalid-gas')
  check((plan.chainId === 8453 || !extraWei) && plan.gasCost <= maxUint256, 'invalid-gas')
  check(plan.gasBalance >= plan.gasCost * BigInt(plan.gasReserveX), 'gas_reserve')
  check(net > 0n && net + fee === balance && minPayout > 0n && minPayout <= net, 'invalid-fee')
  check((mode === 'normal') === !!logAddress)
  if (gasMode === 'manual') {
    check(!gasAdvance && !minOut && !deadline && !maxTokenIn && !router && !pair && minPayout === net)
    check(mode === 'normal' || fee === 0n, 'invalid-fee')
    return
  }
  const native = token === zeroAddress
  const estimated = gas * 10n / 12n
  const { gasCap, shareLimit, contractShare } = compensationLimits({
    native, pathCount: 1, total: balance, gasPrice, maxAdvanceWei, maxShareBps,
  })
  check(isCompensationGas({ native, gasPrice, gasAdvance, gas }) &&
    estimated * gasPrice <= gasCap && estimated * gasPrice <= maxAdvanceWei, 'invalid-gas')
  check(fee > 0n && fee <= shareLimit && minPayout + maxTokenIn === balance, 'invalid-fee')
  if (native) {
    check(!minOut && !deadline && !router && !pair && fee === gasAdvance && maxTokenIn === gasAdvance)
  } else {
    check(minOut === gasAdvance && deadline > 0n && maxTokenIn === contractShare)
    check(router && pair && new Set([token, router, pair, plan.hub]).size === 4)
  }
}

function parsePlan(reply, current, snapshot) {
  const { validUntil } = reply
  const nonce = amount(reply.nonce)
  const balance = amount(reply.balance)
  const paid = amount(reply.paid)
  const channel = address(reply.address)
  check(nonce <= BigInt(Number.MAX_SAFE_INTEGER))
  check(channel === address(snapshot.address) && balance === snapshot.balance && paid === snapshot.paid
    && balance + paid === snapshot.received && snapshot.received <= maxUint256, 'stale-plan')
  check(balance > 0n && balance >= current.threshold, 'below_threshold')
  const gas = amount(reply.gas)
  const gasPrice = amount(reply.gasPrice)
  const extraWei = reply.extraWei === undefined ? 0n : amount(reply.extraWei)
  const optional = value => value === null ? null : address(value)
  const plan = {
    ...current, remote: true, address: channel, nonce, balance, paid, received: snapshot.received,
    fee: amount(reply.fee), net: amount(reply.net), gas, gasPrice, extraWei, gasCost: gas * gasPrice + extraWei,
    gasAdvance: amount(reply.gasAdvance), minPayout: amount(reply.minPayout), maxTokenIn: amount(reply.maxTokenIn),
    minOut: amount(reply.minOut), deadline: amount(reply.deadline), logic: address(reply.logic),
    router: optional(reply.router), pair: optional(reply.pair), logAddress: optional(reply.logAddress), validUntil,
  }
  verifyTiming(plan)
  verifyCosts(plan)
  const data = callData(plan)
  return { ...plan, data, planId: verifyPlanId(reply, data, current.gasReserveX) }
}

export async function readExecutorPlan(response, { session, snapshot, status }) {
  const reply = envelope(response, true)
  const current = statusOf(reply, session.network, snapshot)
  check(status && statusKeys.every(key => current[key] === status[key]), 'stale-plan')
  check(current.registered, 'channel_unlisted')
  check(current.authorized, 'no-permission')
  check(!current.pendingTx && !status.pendingTx, 'receipt-pending')
  const plan = parsePlan(reply, current, snapshot)
  const { treasury, account, logic, logAddress, router } = plan
  const block = await session.blockAt('latest')
  const { blockNumber } = block
  check(typeof snapshot.blockNumber === 'bigint' && blockNumber >= snapshot.blockNumber && isHash(snapshot.blockHash), 'stale-plan')
  const [channel, settings, implementation, funds, rates, ledger] = await Promise.all([
    session.channelAt(plan, blockNumber),
    session.settingsAt(treasury, blockNumber),
    session.hubView('logicOf', [plan.data.slice(0, 10)], blockNumber),
    session.signerBalance(account),
    logAddress || router ? session.hubView('systeminfo', [], blockNumber) : null,
    logAddress ? session.logAddressAt(blockNumber) : null,
    session.verifyBlock(snapshot),
  ])
  check(address(implementation) === logic, 'unverified-logic')
  check(address(channel.address) === plan.address && channel.balance === plan.balance && channel.paid === plan.paid
    && channel.received === plan.received, 'stale-plan')
  const collectAuth = address(settings.collectAuth, true)
  check([zeroAddress, account].includes(collectAuth) && collectAuth === address(snapshot.collectAuth, true), 'no-permission')
  check(funds >= plan.gasCost * BigInt(plan.gasReserveX), 'gas_reserve')
  check(funds === plan.gasBalance, 'stale-plan')
  if (logAddress) {
    check(settings.eventSwitch === false && snapshot.eventSwitch === false, 'event-mode')
    check(address(ledger) === logAddress && logAddress === address(snapshot.logAddress), 'stale-plan')
    check(typeof settings.feeExempt === 'boolean' && settings.feeExempt === snapshot.feeExempt, 'stale-plan')
    check(protocolFee(plan.balance, rates, settings.feeExempt) === plan.fee, 'invalid-fee')
  }
  if (router) check(address(rates.router) === router, 'stale-plan')
  await session.verifyBlock(block)
  verifyTiming(plan, block.timestamp)
  return Object.freeze({ ...plan, collectAuth, blockNumber, blockHash: block.blockHash, eventSwitch: settings.eventSwitch,
    feeExempt: settings.feeExempt })
}
