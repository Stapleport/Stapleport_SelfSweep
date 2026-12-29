const MAX = (1n << 256n) - 1n
const ZERO = '0x' + '0'.repeat(40)

function requireValue(ok, message) {
  if (!ok) throw new RangeError(message)
}

function uint(value) {
  if (typeof value === 'number') requireValue(Number.isSafeInteger(value), 'unsafe number')
  else if (typeof value === 'string') requireValue(/^[0-9]{1,78}$/.test(value), 'invalid units')
  else requireValue(typeof value === 'bigint', 'missing units')
  const amount = BigInt(value)
  requireValue(amount >= 0n && amount <= MAX, 'units out of range')
  return amount
}

function hex(value, length) {
  requireValue(typeof value === 'string' && value.length === length + 2 && /^0x[0-9a-fA-F]+$/.test(value), 'invalid hex')
  return value.toLowerCase()
}

function address(value, validate, native = false) {
  const normalized = hex(value, 40)
  requireValue(native || normalized !== ZERO, 'zero address')
  if (validate) requireValue(validate(value), 'invalid address')
  return normalized
}

export function arrivalKey({ chainId, treasury, path, token }) {
  requireValue(Number.isSafeInteger(chainId) && chainId > 0, 'invalid chain')
  return [chainId, address(treasury), hex(path, 64), hex(token, 40)].join(':')
}

function fields(value, names) {
  if (Array.isArray(value)) {
    requireValue(value.length === names.length, 'invalid tuple')
    return value
  }
  requireValue(value && names.every(name => Object.hasOwn(value, name)), 'missing field')
  return names.map(name => value[name])
}

function list(value, size) {
  requireValue(Array.isArray(value) && value.length > 0 && value.length === size, 'invalid length')
  return value
}

export function readReceipts(requests, results, { isAddress } = {}) {
  const seen = new Set()
  list(results, requests?.length)
  return Array.from(list(requests, results.length), (request, i) => {
    const token = address(request?.token, isAddress, true)
    const [infos, total] = fields(results[i], ['accountinfos', 'total_received'])
    const paths = list(request.paths, infos?.length)
    list(infos, paths.length)
    if (request.accounts !== undefined) list(request.accounts, paths.length)
    let sum = 0n
    const rows = Array.from(paths, (expected, j) => {
      const [id, asset, wallet, held, swept, all] = fields(infos[j], ['path', 'token', 'account', 'balance', 'paid_total', 'received'])
      const path = hex(expected, 64)
      const key = token + '/' + path
      requireValue(!seen.has(key), 'duplicate receipt')
      seen.add(key)
      requireValue(hex(id, 64) === path && address(asset, isAddress, true) === token, 'unexpected path or token')
      const account = address(wallet, isAddress)
      const accountMatched = request.accounts !== undefined
      if (accountMatched) requireValue(account === address(request.accounts[j], isAddress), 'unexpected account')
      const balance = uint(held)
      const paidTotal = uint(swept)
      const received = uint(all)
      requireValue(balance + paidTotal === received, 'inconsistent receipt')
      sum += received
      return { path, token, account, accountMatched, balance, paidTotal, received }
    })
    requireValue(sum === uint(total), 'inconsistent group')
    return { token, totalReceived: sum, rows }
  })
}

export function compareAmounts({ received, baseline, due }) {
  const start = uint(baseline)
  const expected = uint(due)
  requireValue(expected > 0n && start + expected <= MAX, 'invalid target')
  const delta = uint(received) - start
  requireValue(delta >= 0n, 'below baseline')
  const relation = delta === 0n ? 'none' : delta < expected ? 'short' : delta === expected ? 'exact' : 'excess'
  return { delta, relation }
}

export function isAmbiguousChannel(value) {
  return typeof value === 'string' && /^0x[0-9a-f]*$/i.test(value.trim())
}

export function assertNewChannel(value) {
  requireValue(!isAmbiguousChannel(value), 'ambiguous_channel')
  return value
}
