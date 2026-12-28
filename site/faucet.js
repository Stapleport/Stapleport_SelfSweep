import { isAddress, zeroAddress } from 'viem'

const api = 'https://faucet.stapleport.com/v1'
const oneUsdsp = 10n ** 18n
const pending = new Set()
const options = { cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' }
const issue = (code, message) => Object.assign(new Error(message), { code })
const unavailable = () => issue('faucet-unavailable', 'Cannot verify availability of the 1 USDSP testnet faucet.')

function units(value) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,77})$/.test(value)) throw unavailable()
  return BigInt(value)
}

async function read(path) {
  try {
    const response = await fetch(api + path, { ...options, method: 'GET', signal: AbortSignal.timeout(12000) })
    if (response.status !== 200) throw unavailable()
    const data = await response.json()
    if (data?.chainId !== 78756) throw unavailable()
    return data
  } catch {
    throw unavailable()
  }
}

async function checkEligibility(target) {
  const { assets } = await read('/assets?chainId=78756')
  if (!Array.isArray(assets)) throw unavailable()
  const native = assets.filter(asset => asset?.kind === 'native')
  if (native.length !== 1) throw unavailable()
  const [asset] = native
  if (asset.asset !== zeroAddress || asset.symbol !== 'USDSP' || asset.decimals !== 18 ||
      asset.registered !== true || asset.enabled !== true || units(asset.claimAmount) < oneUsdsp ||
      units(asset.dailyCapCount) < 1n || units(asset.dailyCapAmount) < oneUsdsp) throw unavailable()
  const threshold = units(asset.claimThreshold)
  const account = await read('/balance/' + target + '?chainId=78756&asset=native')
  if (account.asset !== 'native' || account.kind !== 'native' || account.symbol !== 'USDSP') throw unavailable()
  if (units(account.balance) >= threshold) {
    throw issue('faucet-balance', 'The address already meets the faucet balance limit.')
  }
}

async function sendOnce(target) {
  const unknown = issue('faucet-unknown', 'Check transactions and balance on 78756 before requesting more test funds.')
  let response, data
  try {
    response = await fetch(api + '/claim/amount', {
      ...options, method: 'POST', signal: AbortSignal.timeout(60000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chainId: 78756, asset: zeroAddress, target, amount: '1' }),
    })
    if (response.status !== 404) data = await response.json()
  } catch {
    throw unknown
  }
  if (response.status === 404) throw unavailable()
  const hash = data?.txHash
  if (typeof hash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(hash) && !/^0x0+$/.test(hash)) unknown.hash = hash
  if (response.status === 400 && !unknown.hash &&
      ['INVALID_PARAM', 'INVALID_ADDRESS', 'INVALID_CHAIN', 'CHAIN_NOT_SUPPORTED'].includes(data?.code)) {
    throw issue('faucet-rejected', 'The faucet rejected this request. Check the address and testnet availability.')
  }
  if (response.status !== 200 || data?.status !== 'sent' || !unknown.hash ||
      data.amountBase !== oneUsdsp.toString() ||
      ('chainId' in data && data.chainId !== 78756) ||
      ('asset' in data && data.asset !== zeroAddress) ||
      ('target' in data && (typeof data.target !== 'string' || data.target.toLowerCase() !== target.toLowerCase()))) {
    throw unknown
  }
  return { hash, amount: 1, target }
}

export async function claimTestUsdsp(input) {
  const { chainId, target, amount } = input ?? {}
  if (chainId !== 78756) throw issue('chain-mismatch', 'The faucet is only available on testnet 78756.')
  if (amount !== 1) throw issue('faucet-amount', 'Request exactly 1 test USDSP.')
  if (typeof target !== 'string' || !isAddress(target) || target === zeroAddress) {
    throw issue('invalid-address', 'Enter a valid, non-zero testnet address.')
  }
  const key = target.toLowerCase()
  if (pending.has(key)) throw issue('faucet-busy', 'This address already has a request in progress.')
  pending.add(key)
  try {
    await checkEligibility(target)
    return await sendOnce(target)
  } finally {
    pending.delete(key)
  }
}
