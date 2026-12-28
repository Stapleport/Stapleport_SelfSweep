import { isAddress, zeroAddress } from 'viem'
import registry from '../registry.json' with { type: 'json' }

const api = 'https://faucet.stapleport.com/v1'
const usdsp = { kind: 'native', symbol: 'USDSP', asset: zeroAddress, amount: 1 }
const tusdt = { kind: 'erc20', symbol: 'TUSDT', asset: registry.chains[78756]?.Test_usdt, amount: 1000 }
const pending = new Set()
const options = { cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' }
const issue = (code, message) => Object.assign(new Error(message), { code })
const unavailable = token => issue('faucet-unavailable',
  `Cannot verify availability of the ${token.amount} ${token.symbol} testnet faucet.`)
const sameAddress = (value, expected) => typeof value === 'string' && value.startsWith('0x') &&
  value.toLowerCase() === expected.toLowerCase()

async function read(path, token) {
  try {
    const response = await fetch(api + path, { ...options, method: 'GET', signal: AbortSignal.timeout(12000) })
    if (response.status === 200) {
      const data = await response.json()
      if (data?.chainId === 78756) return data
    }
  } catch {
    throw unavailable(token)
  }
  throw unavailable(token)
}

async function checkEligibility(target, token, amountBase) {
  function units(value) {
    if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,77})$/.test(value)) throw unavailable(token)
    return BigInt(value)
  }
  const native = token === usdsp
  const { assets } = await read('/assets?chainId=78756', token)
  if (!Array.isArray(assets)) throw unavailable(token)
  const matches = assets.filter(item => native ? item?.kind === 'native' : sameAddress(item?.asset, token.asset))
  if (matches.length !== 1) throw unavailable(token)
  const [asset] = matches
  const amount = units(asset.claimAmount)
  if (!sameAddress(asset.asset, token.asset) || asset.kind !== token.kind ||
      asset.symbol !== token.symbol || asset.decimals !== 18 || asset.registered !== true || asset.enabled !== true ||
      (native ? amount < amountBase : amount !== amountBase) ||
      units(asset.dailyCapCount) < 1n || units(asset.dailyCapAmount) < amountBase) throw unavailable(token)
  const threshold = units(asset.claimThreshold)
  const balanceAsset = native ? 'native' : token.asset
  const account = await read('/balance/' + target + '?chainId=78756&asset=' + balanceAsset, token)
  if (account.kind !== token.kind || (native ? account.asset !== 'native' : !sameAddress(account.asset, token.asset)) ||
      (account.symbol !== token.symbol && (native || account.symbol !== null))) throw unavailable(token)
  if (units(account.balance) >= threshold) {
    throw issue('faucet-balance', 'The address already meets the faucet balance limit.')
  }
}

async function sendOnce(target, token, amountBase) {
  const unknown = issue('faucet-unknown', 'Check transactions and balance on 78756 before requesting more test funds.')
  const native = token === usdsp
  const body = { chainId: 78756, asset: token.asset, target }
  if (native) body.amount = '1'
  let response, data
  try {
    response = await fetch(api + (native ? '/claim/amount' : '/claim'), {
      ...options, method: 'POST', signal: AbortSignal.timeout(60000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (response.status !== 404) data = await response.json()
  } catch {
    throw unknown
  }
  if (response.status === 404) throw unavailable(token)
  const hash = data?.txHash
  if (typeof hash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(hash) && !/^0x0+$/.test(hash)) unknown.hash = hash
  if (response.status === 400 && !unknown.hash &&
      ['INVALID_PARAM', 'INVALID_ADDRESS', 'INVALID_CHAIN', 'CHAIN_NOT_SUPPORTED'].includes(data?.code)) {
    throw issue('faucet-rejected', 'The faucet rejected this request. Check the address and testnet availability.')
  }
  if (response.status !== 200 || data?.status !== 'sent' || !unknown.hash ||
      ((native || 'amountBase' in data) && data.amountBase !== amountBase.toString()) ||
      ('chainId' in data && data.chainId !== 78756) ||
      ('asset' in data && !sameAddress(data.asset, token.asset)) ||
      ('target' in data && !sameAddress(data.target, target))) {
    throw unknown
  }
  return { hash, amount: token.amount, target }
}

async function claim(input, token) {
  const { chainId, target, amount } = input ?? {}
  if (chainId !== 78756) throw issue('chain-mismatch', 'The faucet is only available on testnet 78756.')
  if (amount !== token.amount) throw issue('faucet-amount', `Request exactly ${token.amount} test ${token.symbol}.`)
  if (typeof target !== 'string' || !isAddress(target) || target === zeroAddress) {
    throw issue('invalid-address', 'Enter a valid, non-zero testnet address.')
  }
  if (token === tusdt && (typeof token.asset !== 'string' || !isAddress(token.asset) || token.asset === zeroAddress)) {
    throw unavailable(token)
  }
  const amountBase = BigInt(amount) * 10n ** 18n
  const key = target.toLowerCase()
  if (pending.has(key)) throw issue('faucet-busy', 'This address already has a request in progress.')
  pending.add(key)
  try {
    await checkEligibility(target, token, amountBase)
    return await sendOnce(target, token, amountBase)
  } finally {
    pending.delete(key)
  }
}

export async function claimTestUsdsp(input) {
  return claim(input, usdsp)
}

export async function claimTestTusdt(input) {
  return claim(input, tusdt)
}
