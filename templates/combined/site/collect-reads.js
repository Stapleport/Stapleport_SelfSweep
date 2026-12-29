import { isAddress, toHex, zeroAddress } from 'viem'
import { createReader, hubAbi } from './chain-read.js'
import { markets } from './networks.js'
import { readJson } from './read-rpc.js'

const maxPaths = 200
const contractFields = new Set(['chainId', 'contractAddress', 'contractName', 'functionName', 'params', 'rpc'])
const codeFields = new Set(['chainId', 'request', 'rpc'])
const chains = markets.map(({ chainId, name, hub }) => ({ chainId, name, contractAddress: hub }))
const address = value => typeof value === 'string' && isAddress(value)
const account = value => address(value) && value !== zeroAddress
const path = value => typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value)
const paths = values => Array.isArray(values) && values.length > 0 && values.length <= maxPaths && values.every(path)
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function tokenGroups(groups) {
  if (!Array.isArray(groups) || !groups.length || groups.length > maxPaths) return false
  let count = 0
  for (const group of groups) {
    if (!record(group) || Object.keys(group).length !== 2 || !address(group.token) || !paths(group.paths)) return false
    count += group.paths.length
    if (count > maxPaths) return false
  }
  return true
}

const signatures = new Map([
  ['systeminfo', []],
  ['getpath', [value => typeof value === 'string' && value.length > 0 && value.length <= 1024]],
  ['getwalletadd', [account, path]],
  ['getwalletadds', [account, paths]],
  ['gettokensreceiveds', [account, tokenGroups]],
  ['channel_paid_total', [account, address]],
  ['treasury_settings', [account]],
])

function validateContract({ contractAddress, contractName, functionName, params }, network) {
  if (contractName !== 'Imputations' || typeof contractAddress !== 'string'
    || contractAddress.toLowerCase() !== network.hub.toLowerCase()) return reply(403, { error: 'unsupported-contract' })
  const signature = signatures.get(functionName)
  if (!signature || !hubAbi.some(item => item.type === 'function' && item.name === functionName
    && ['view', 'pure'].includes(item.stateMutability))) return reply(403, { error: 'unsupported-function' })
  if (!Array.isArray(params) || params.length !== signature.length
    || !signature.every((validate, index) => validate(params[index]))) return reply(400, { error: 'invalid-params' })
}

function validateCode(call) {
  if (!record(call) || call.method !== 'eth_getCode') return reply(403, { error: 'unsupported-method' })
  const { params } = call
  if (Object.keys(call).length !== 2 || !Array.isArray(params) || params.length !== 2
    || !account(params[0]) || params[1] !== 'latest') return reply(400, { error: 'invalid-params' })
}

function validResult(name, args, result) {
  if (name === 'getwalletadd') return account(result)
  if (name === 'getwalletadds') return result.length === args[1].length && result.every(account)
  if (name !== 'gettokensreceiveds') return result != null
  const groups = args[1]
  return result.length === groups.length && result.every(({ accountinfos, total_received }, index) => {
    const group = groups[index]
    return accountinfos.length === group.paths.length
      && accountinfos.every((row, i) => row.path === group.paths[i].toLowerCase()
        && row.token.toLowerCase() === group.token.toLowerCase() && account(row.account)
        && row.received === row.balance + row.paid_total)
      && accountinfos.reduce((sum, row) => sum + row.received, 0n) === total_received
  })
}

function upstream(network, env) {
  const override = env?.['RPC_URL_' + network.chainId]
  if (override === undefined && network.chainId === 42161) return { ...network, rpc: 'https://arbitrum-one-rpc.publicnode.com' }
  if (override === undefined) return network
  const url = new URL(override)
  if (typeof override !== 'string' || url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('Invalid RPC endpoint.')
  }
  return { ...network, rpc: url.href }
}

function reply(status, data, headers) {
  const body = JSON.stringify({ success: status === 200, ...data }, (_, value) =>
    typeof value === 'bigint' ? String(value) : value)
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
  })
}

export async function collectRead(request, env) {
  const { pathname, search } = new URL(request.url)
  if (search) return reply(400, { error: 'no-query-parameters' })
  if (pathname === '/api/chains') {
    if (request.method !== 'GET') return reply(405, { error: 'method-not-allowed' }, { Allow: 'GET' })
    return reply(200, { service: 'collect-selfhosted', role: env?.ROLE, chains })
  }
  const codeRead = pathname === '/api/rpc'
  if (!codeRead && pathname !== '/api/contract/call') return reply(404, { error: 'not-found' })
  if (request.method !== 'POST') return reply(405, { error: 'method-not-allowed' }, { Allow: 'POST' })
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') ?? '')
    || request.headers.has('content-encoding')) return reply(415, { error: 'expected-json' })

  let body
  try {
    body = await readJson(request, codeRead ? 1024 : 32 * 1024)
  } catch (error) {
    return error.status === 413 ? reply(413, { error: 'body-too-large' }) : reply(400, { error: 'invalid-json' })
  }
  if (!record(body)) return reply(400, { error: 'invalid-request' })
  const fields = codeRead ? codeFields : contractFields
  if (Object.keys(body).some(key => !fields.has(key))) return reply(403, { error: 'unsupported-field' })
  const network = markets.find(m => m.chainId === body.chainId)
  if (!network) return reply(400, { error: 'unsupported-network' })
  if (body.rpc !== undefined && body.rpc !== network.rpc) return reply(403, { error: 'custom-rpc-disabled' })
  const invalid = codeRead ? validateCode(body.request) : validateContract(body, network)
  if (invalid) return invalid

  try {
    const reader = createReader(upstream(network, env))
    const { blockNumber } = await reader.blockAt('latest')
    if (codeRead) {
      const result = await reader.rpc('eth_getCode', [body.request.params[0], toHex(blockNumber)])
      if (typeof result !== 'string' || result.length > 65538 || !/^0x(?:[0-9a-fA-F]{2})*$/.test(result)) {
        return reply(502, { error: 'invalid-code' })
      }
      return reply(200, { result })
    }
    const { functionName, params } = body
    const result = await reader.hubView(functionName, params, blockNumber)
    if (!validResult(functionName, params, result)) return reply(502, { error: 'inconsistent-result' })
    return reply(200, { result })
  } catch {
    return reply(502, { error: 'upstream-unavailable' })
  }
}
