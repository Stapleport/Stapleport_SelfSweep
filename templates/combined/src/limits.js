import { keccak256, toBytes } from 'viem'

export function dispatchLimits(env, chainId) {
  const get = (name, fallback) => String(env[name + '_' + chainId] ?? env[name] ?? fallback).trim()
  const maxFeeWei = get('MAX_FEE_WEI', '10000000000000000')
  const dailyLimit = get('DAILY_LIMIT', '24')
  const interval = get('MIN_INTERVAL_MINUTES', '5')
  const delay = get('DELAY_MINUTES', '0')
  const price = get('MAX_GAS_PRICE_WEI', '50000000000')
  if (![maxFeeWei, price].every(value => /^[1-9][0-9]{0,30}$/.test(value)) ||
      !/^[1-9][0-9]{0,5}$/.test(dailyLimit) ||
      ![interval, delay].every(value => /^(0|[1-9][0-9]{0,5})$/.test(value)) ||
      !['true', 'false'].includes(String(env.SCHEDULED ?? 'true'))) return null
  return { maxFeeWei, dailyLimit: Number(dailyLimit), minIntervalMs: Number(interval) * 60000, delayMs: Number(delay) * 60000 }
}

export const FAIL_BACKOFF_TICKS = 6

export function needsBackoff(status) {
  return !['swept', 'dry_run', 'below_threshold', 'pending_tx', 'busy', 'submission_unknown',
    'interval', 'daily_limit', 'nonce_mismatch', 'gas_reserve', 'insufficient_gas', 'auth_denied',
    'gas_price_cap', 'gas_price', 'fee_cap'].includes(status)
}

function updateSchedule(storage, chainId, change) {
  const key = 'schedule:' + chainId
  const update = async store => {
    const state = await store.get(key)
    const schedule = state?.tokens ? state : { tokens: {}, after: null }
    const result = change(schedule)
    if (Object.keys(schedule.tokens).length) await store.put(key, schedule)
    else if (state) await store.delete(key)
    return result
  }
  return storage.transaction ? storage.transaction(update) : update(storage)
}

export async function scheduledGroups({ storage, chainId, scheduleToken, qualifying, balances, thresholds, delayMs = 0, scope, now = Date.now() }) {
  const selected = new Map()
  for (const [token, group] of qualifying) {
    const amounts = balances.get(token)
    if (!amounts || !thresholds.has(token)) continue
    const funded = new Set(group.paths.map(path => path.toLowerCase()).filter(path => amounts.get(path) > 0n))
    const paths = [...funded].sort((a, b) => {
      const delta = amounts.get(b) - amounts.get(a)
      return delta > 0n ? 1 : delta < 0n ? -1 : a.localeCompare(b)
    }).slice(0, 10)
    const total = paths.reduce((sum, path) => sum + amounts.get(path), 0n)
    if (!total || total < thresholds.get(token)) continue
    selected.set(token, { paths, total })
  }
  if (!storage) {
    if (delayMs && selected.size) throw Error('delay_storage')
    return { ready: selected, waiting: false }
  }
  return updateSchedule(storage, chainId, schedule => {
    const ready = new Map()
    const next = scheduleToken ? { ...schedule.tokens } : {}
    if (scheduleToken) delete next[scheduleToken]
    const order = [...thresholds.keys()]
    const cursor = order.indexOf(schedule.after) + 1
    for (const token of [...order.slice(cursor), ...order.slice(0, cursor)]) {
      const group = selected.get(token)
      if (!group) continue
      const fingerprint = keccak256(toBytes(JSON.stringify([scope, delayMs, String(thresholds.get(token)), group.paths])))
      const prior = schedule.tokens[token]
      const same = prior?.fingerprint === fingerprint && Number.isSafeInteger(prior.since) && prior.since >= 0 && prior.since <= now
      const since = same ? prior.since : now
      const skip = same && prior.cooldown > 0
      next[token] = { fingerprint, since, cooldown: skip ? prior.cooldown - 1 : 0 }
      if (!skip && now - since >= delayMs) ready.set(token, group)
    }
    schedule.tokens = next
    if (ready.size) schedule.after = ready.keys().next().value
    return { ready, waiting: selected.size > ready.size }
  })
}

export async function recordAttempts(storage, chainId, groups) {
  if (!groups?.length) return
  await updateSchedule(storage, chainId, schedule => {
    for (const { token, status } of groups) {
      const entry = schedule.tokens[token]
      if (entry && needsBackoff(status)) entry.cooldown = FAIL_BACKOFF_TICKS
      schedule.after = token
    }
  })
}

export async function clearConfirmed(storage, { chainId, tokens, at }) {
  await updateSchedule(storage, chainId, schedule => {
    for (const token of tokens) {
      const key = token.toLowerCase()
      if (schedule.tokens[key]?.since <= at) delete schedule.tokens[key]
    }
  })
}
