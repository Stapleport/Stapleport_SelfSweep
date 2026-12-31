import { decodeFunctionData, encodeFunctionData, isAddress, toFunctionSelector, zeroAddress } from 'viem'
import { maxGasPriceWei } from '@stapleport/collect-kit'
import { hubAbi, logAbi } from './chain-read.js'
import { testnet as defaultNetwork } from './networks.js'
import { fetchRead, isReadMethod } from './read-fetch.js'

const requestLimit = 16 * 1024
const responseLimit = 4 * 1024 * 1024
const timeoutMs = 9000
const functions = new Set([
  'long_system_log', 'systeminfo', 'getwalletadd', 'gettokensreceiveds',
  'treasuryView', 'logicOf', 'imputationall', 'collectLean',
])
const abi = hubAbi.filter(item => item.type === 'function' && functions.has(item.name))
const selectors = new Set(abi.filter(item => ['imputationall', 'collectLean'].includes(item.name)).map(item => toFunctionSelector(item)))

function failure(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

export async function readJson(request, byteLimit) {
  if (!Number.isSafeInteger(byteLimit) || byteLimit < 1) throw new RangeError('Invalid byte limit')
  const tooLarge = failure(413, 'body-too-large', 'JSON body exceeds the byte limit.')
  const invalid = failure(400, 'invalid-json', 'Expected a valid UTF-8 JSON body.')
  const advertised = request.headers.get('content-length')
  if (advertised !== null && !/^\d+$/.test(advertised)) throw invalid
  if (Number(advertised) > byteLimit) {
    request.body?.cancel().catch(() => {})
    throw tooLarge
  }
  if (!request.body || request.bodyUsed || request.body.locked) throw invalid
  const reader = request.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > byteLimit) throw tooLarge
      text += decoder.decode(value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } catch (error) {
    reader.cancel().catch(() => {})
    throw error === tooLarge ? tooLarge : invalid
  } finally {
    reader.releaseLock()
  }
}

const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
const exactly = (value, keys) => record(value) && Object.keys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key))
const address = value => typeof value === 'string' && isAddress(value) && value !== zeroAddress
const quantity = value => typeof value === 'string' && /^0x(?:0|[1-9a-f][0-9a-f]{0,15})$/i.test(value)
const block = value => value === 'finalized' || value === 'latest' || quantity(value)
const id = value => Number.isSafeInteger(value) || (typeof value === 'string' && /^[\x21-\x7e]{1,64}$/.test(value))
const same = (value, target) => typeof target === 'string' && value.toLowerCase() === target.toLowerCase()
const singlePath = (tasks, token) => tasks.length === 1 && same(tasks[0].token, token) && tasks[0].paths.length === 1

function callKind(to, data, { hub, logAddress, token }) {
  if (typeof data !== 'string' || data.length > 586 || !/^0x[0-9a-f]{8}(?:[0-9a-f]{64})*$/i.test(data)) return
  const allowedAbi = same(to, hub) ? abi : same(to, logAddress) ? logAbi : null
  if (!allowedAbi) return
  try {
    const { functionName, args = [] } = decodeFunctionData({ abi: allowedAbi, data: data.toLowerCase() })
    const canonical = encodeFunctionData({ abi: allowedAbi, functionName, args })
    if (canonical.toLowerCase() !== data.toLowerCase()) return
    switch (functionName) {
      case 'long_system_log':
      case 'systeminfo':
        return 'view'
      case 'getwalletadd':
      case 'treasuryView':
        return address(args[0]) && 'view'
      case 'logicOf':
        return selectors.has(args[0]) && 'view'
      case 'getUserLogs':
        return same(args[0], hub) && address(args[1]) && args[3] > 0n && args[3] <= 50n && 'view'
      case 'gettokensreceiveds':
        return address(args[0]) && singlePath(args[1], token) && 'view'
      case 'imputationall':
        return address(args[0].treasury) && singlePath(args[0].tokentasks, token) && 'simulation'
      case 'collectLean':
        return address(args[0]) && same(args[1], token) && args[2].length === 1
          && args[3] === 0n && args[4] === 0n && args[5] === 0n && 'simulation'
    }
  } catch {
    return
  }
}

function allowedCall(params, estimate, network) {
  const [tx, tag] = params
  if (!record(tx) || !address(tx.to) || params.length !== (estimate ? 1 : 2)) return false
  const kind = callKind(tx.to, tx.data, network)
  if (kind === 'view') return !estimate && block(tag) && exactly(tx, ['to', 'data'])
  if (kind !== 'simulation' || !address(tx.from) || tx.value !== '0x0'
    || !quantity(tx.gasPrice) || BigInt(tx.gasPrice) > maxGasPriceWei({}, network.chainId)) return false
  const keys = ['from', 'to', 'data', 'value', 'gasPrice']
  if (estimate) return exactly(tx, keys)
  return tag === 'latest' && exactly(tx, [...keys, 'gas']) && quantity(tx.gas)
    && BigInt(tx.gas) >= 21000n && BigInt(tx.gas) <= 6000000n
}

function allowedParams(method, params, network) {
  if (!Array.isArray(params)) return false
  switch (method) {
    case 'eth_chainId':
    case 'eth_gasPrice':
      return params.length === 0
    case 'eth_getTransactionReceipt':
      return params.length === 1 && typeof params[0] === 'string' && /^0x[0-9a-f]{64}$/i.test(params[0])
    case 'eth_getBlockByNumber':
      return params.length === 2 && block(params[0]) && typeof params[1] === 'boolean'
        && (!params[1] || quantity(params[0]))
    case 'eth_getBalance':
      return params.length === 2 && address(params[0]) && params[1] === 'pending'
    case 'eth_call':
    case 'eth_estimateGas':
      return allowedCall(params, method === 'eth_estimateGas', network)
    default:
      return false
  }
}

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
}

function error(status, code, message) {
  return reply({ jsonrpc: '2.0', id: null, error: { code, message } }, status)
}

function validateReply(payload, batch, requests, network) {
  if (batch !== Array.isArray(payload)) throw new Error('Unexpected batch shape')
  const rows = batch ? payload : [payload]
  if (rows.length !== requests.size) throw new Error('Missing RPC responses')
  const results = rows.map(row => {
    if (!record(row) || row.jsonrpc !== '2.0' || !requests.has(row.id)
      || Object.hasOwn(row, 'result') === Object.hasOwn(row, 'error')) throw new Error('Invalid RPC response')
    const method = requests.get(row.id)
    requests.delete(row.id)
    const envelope = { jsonrpc: '2.0', id: row.id }
    if (Object.hasOwn(row, 'error')) {
      if (!Number.isSafeInteger(row.error?.code)) throw new Error('Invalid RPC error')
      return { ...envelope, error: { code: row.error.code, message: 'The upstream RPC rejected this request.' } }
    }
    if (method === 'eth_chainId' && (!quantity(row.result) || BigInt(row.result) !== BigInt(network.chainId))) {
      throw new Error('Unexpected RPC chain')
    }
    return { ...envelope, result: row.result }
  })
  return batch ? results : results[0]
}

export async function readRpc(request, network = defaultNetwork) {
  if (request.method !== 'POST') return error(405, -32600, 'Use POST.')
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') ?? '')
    || request.headers.has('content-encoding')) return error(415, -32600, 'Use uncompressed application/json.')
  if (new URL(request.url).search) return error(400, -32600, 'Query parameters are not supported.')
  let body
  try {
    body = await readJson(request, requestLimit)
  } catch (cause) {
    return error(cause.status ?? 400, -32700, cause.message)
  }
  const batch = Array.isArray(body)
  const calls = batch ? body : [body]
  if (calls.length < 1 || calls.length > 8) return error(400, -32600, 'Send between one and eight requests.')
  const requests = new Map()
  for (const call of calls) {
    if (!record(call) || call.jsonrpc !== '2.0' || !id(call.id) || requests.has(call.id)
      || !exactly(call, Object.hasOwn(call, 'params') ? ['jsonrpc', 'id', 'method', 'params'] : ['jsonrpc', 'id', 'method'])) {
      return error(400, -32600, 'Expected a JSON-RPC 2.0 request with a unique ID.')
    }
    if (!isReadMethod(call.method)) return error(403, -32601, 'This RPC method is not allowed.')
    if (!allowedParams(call.method, call.params === undefined ? [] : call.params, network)) {
      return error(400, -32602, 'Unsupported parameters for this network read.')
    }
    requests.set(call.id, call.method)
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchRead(network.rpc, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'manual',
      credentials: 'omit',
      signal: controller.signal,
    })
    if (!response.ok) {
      response.body?.cancel().catch(() => {})
      if (response.status === 429) return error(502, -32005, 'Upstream read limit reached. Try again later.')
      return error(502, -32000, 'Upstream RPC unavailable.')
    }
    return reply(validateReply(await readJson(response, responseLimit), batch, requests, network))
  } catch {
    return controller.signal.aborted
      ? error(504, -32000, 'Upstream RPC timed out.')
      : error(502, -32000, 'Invalid or unavailable upstream RPC response.')
  } finally {
    clearTimeout(timer)
  }
}
