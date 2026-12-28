const controlToken = /^ssx_[A-Za-z0-9_-]{43}$/
const tokenInText = /ssx_[\w-]{43}/i
const requestFields = ['chainId', 'hub', 'token', 'treasury', 'path', 'gasMode', 'mode']
const submitFields = [...requestFields, 'planId', 'validUntil', 'deadline']
const gatewayErrors = new Set([
  'invalid-json', 'no-query-parameters', 'unauthorized', 'origin-mismatch', 'preflight-denied',
  'method-not-allowed', 'body-too-large', 'expected-json', 'executor-not-configured',
  'executor-unavailable', 'executor-unknown',
])

function failure(code) {
  return Object.assign(new Error(code), { code })
}

export function executorBase(raw) {
  const invalid = failure('executor-url')
  if (typeof raw !== 'string' || /[\x00-\x1f\x7f]/.test(raw)) throw invalid
  const input = raw.trim()
  const authority = /^https?:\/\/([^/?#]+)/i.exec(input)?.[1]
  if (!authority || authority.includes('@') || /[\s\\?#]/.test(input)) throw invalid
  try {
    const url = new URL(input)
    if (url.protocol !== 'https:' && !/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(input)) throw invalid
    const decoded = decodeURIComponent(input)
    if (tokenInText.test(decoded) || /[a-f\d]{64}/i.test(decoded)) throw invalid
    return url.origin + url.pathname.replace(/\/+$/, '')
  } catch {
    throw invalid
  }
}

function fields(source, names) {
  try {
    if (!source || Object.getPrototypeOf(source) !== Object.prototype) throw failure('executor-request')
    const result = Object.create(null)
    for (const key of Reflect.ownKeys(source)) {
      const field = Object.getOwnPropertyDescriptor(source, key)
      if (!names.includes(key) || !field.enumerable || !Object.hasOwn(field, 'value')) throw failure('executor-request')
      result[key] = field.value
    }
    return result
  } catch {
    throw failure('executor-request')
  }
}

function prepare(input) {
  const request = fields(input, ['base', 'token', 'action', 'body'])
  const base = executorBase(request.base)
  const { token, action } = request
  if (typeof token !== 'string' || !controlToken.test(token)) throw failure('executor-token')
  if (!['status', 'preview', 'submit'].includes(action)) throw failure('executor-request')
  const names = action === 'submit' ? submitFields : requestFields
  const body = fields(request.body, names)
  for (const name of names) {
    const value = body[name]
    if (name === 'chainId' || name === 'validUntil') {
      if (!Number.isSafeInteger(value) || value <= 0) throw failure('executor-request')
    } else if (typeof value !== 'string' || value.length > 2048 || tokenInText.test(value)) {
      throw failure('executor-request')
    }
  }
  const json = JSON.stringify(body)
  if (new TextEncoder().encode(json).length > 2048) throw failure('executor-request')
  return { base, token, action, body: json }
}

function publicValue(key, value) {
  if (/^(?:__proto__|constructor|prototype|networks|rpc|rpc_?url|mnemonic|password|authorization)$|private_?key|secret/i.test(key)
    || tokenInText.test(key) || (typeof value === 'string' && tokenInText.test(value))
    || (typeof value === 'number' && !Number.isFinite(value))) throw new TypeError()
  return value
}

function decode(message, fallback, action) {
  if (message === 'invalid') throw failure('executor-request')
  let response
  try {
    const { text, httpOk } = fields(message, ['text', 'httpOk'])
    if (typeof httpOk !== 'boolean' || typeof text !== 'string' || text.length > 16384) throw new TypeError()
    response = JSON.parse(text, publicValue)
    if (!response || Object.getPrototypeOf(response) !== Object.prototype || !Object.hasOwn(response, 'ok')) throw new TypeError()
    if (httpOk && response.ok === true && !Object.hasOwn(response, 'error')) {
      if (action !== 'submit') return response
      if (typeof response.hash !== 'string' || !/^0x[\da-fA-F]{64}$/.test(response.hash) || BigInt(response.hash) === 0n) throw new TypeError()
      return { ok: true, hash: response.hash }
    }
  } catch {
    throw failure(fallback)
  }
  const code = response.error
  if (response.ok === false && typeof code === 'string' && code.length <= 64
    && !code.startsWith('ssx_') && !/^[\da-f]{64}$/.test(code)
    && (gatewayErrors.has(code) || /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(code))) throw failure(code)
  throw failure(fallback)
}

function startWorker() {
  return new Worker('/executor-transport.js', { type: 'module' })
}

export async function executorRequest(input, createWorker = startWorker) {
  const request = prepare(input)
  let worker, timer, message
  let fallback = 'executor-unavailable'
  try {
    worker = createWorker()
    message = await new Promise((resolve, reject) => {
      timer = setTimeout(reject, request.action === 'submit' ? 60000 : 30000)
      worker.onmessage = event => resolve(event.data)
      worker.onmessageerror = () => reject()
      worker.onerror = event => {
        event.preventDefault?.()
        reject()
      }
      worker.postMessage(request)
      if (request.action === 'submit') fallback = 'executor-unknown'
    })
  } catch {
    throw failure(fallback)
  } finally {
    clearTimeout(timer)
    worker?.terminate()
  }
  return decode(message, fallback, request.action)
}
