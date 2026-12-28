const methods = new Set([
  'eth_chainId', 'eth_getBlockByNumber', 'eth_getTransactionReceipt', 'eth_gasPrice',
  'eth_getBalance', 'eth_call', 'eth_estimateGas',
])
const backoff = [500, 1000]
export const isReadMethod = method => methods.has(method)

function replayable({ method, body, headers }) {
  if (method !== 'POST' || typeof body !== 'string' || body.length > 16384) return false
  try {
    const type = new Headers(headers).get('content-type')?.split(';')[0].trim().toLowerCase()
    if (type !== 'application/json') return false
    const parsed = JSON.parse(body)
    const batch = Array.isArray(parsed) ? parsed : [parsed]
    if (!batch.length || batch.length > 8) return false
    const ids = new Set()
    for (const row of batch) {
      if (row?.jsonrpc !== '2.0' || !isReadMethod(row.method) || ids.has(row.id)
        || !(Number.isSafeInteger(row.id) || (typeof row.id === 'string' && /^[\x21-\x7e]{1,64}$/.test(row.id)))
        || (row.params !== undefined && !Array.isArray(row.params))
        || Object.keys(row).some(k => !['id', 'jsonrpc', 'method', 'params'].includes(k))) return false
      ids.add(row.id)
    }
    return true
  } catch {
    return false
  }
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    function abort() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
  })
}

function retryDelay(response, minimum) {
  const hint = response.headers.get('retry-after')
  if (hint === null) return minimum
  const delay = /^\d+$/.test(hint) ? Number(hint) * 1000
    : / GMT$/i.test(hint) ? Date.parse(hint) - Date.now() : NaN
  return Math.max(minimum, delay)
}

export async function fetchRead(url, init) {
  const request = { ...init }
  const { signal } = request
  let remaining = 3000
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw signal.reason
    const response = await fetch(url, request)
    if (signal?.aborted) {
      response?.body?.cancel().catch(() => {})
      throw signal.reason
    }
    if (!(response instanceof Response) || response.bodyUsed || response.body?.locked) return response
    const status = response.status
    if (attempt >= backoff.length || !(status === 408 || status === 429 || (status >= 500 && status < 600))
      || !replayable(request)) return response
    const delay = retryDelay(response, backoff[attempt])
    if (!Number.isFinite(delay) || delay > remaining) return response
    response.body?.cancel().catch(() => {})
    remaining -= delay
    await wait(delay, signal)
  }
}
