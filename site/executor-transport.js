const limit = 16 * 1024
const address = value => typeof value === 'string' && /^0x[\da-fA-F]{40}$/.test(value)
const account = value => address(value) && !/^0x0{40}$/.test(value)
const hash = value => typeof value === 'string' && /^0x[\da-fA-F]{64}$/.test(value)
const positive = value => Number.isSafeInteger(value) && value > 0

function valid({ base, token, action, body }) {
  if (typeof base !== 'string' || typeof token !== 'string' || !/^ssx_[A-Za-z0-9_-]{43}$/.test(token)
    || !['status', 'preview', 'submit'].includes(action) || typeof body !== 'string'
    || body.length > 2048 || new TextEncoder().encode(body).length > 2048) return false
  const url = new URL(base)
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
  if ((!local && url.protocol !== 'https:') || base !== url.origin + url.pathname.replace(/\/+$/, '')
    || decodeURIComponent(base).includes(token)) return false
  const data = JSON.parse(body)
  const submit = action === 'submit'
  return data && JSON.stringify(data) === body && Object.keys(data).length === (submit ? 10 : 7)
    && positive(data.chainId) && account(data.hub) && account(data.treasury) && address(data.token) && hash(data.path)
    && ['manual', 'auto'].includes(data.gasMode) && ['normal', 'lean'].includes(data.mode)
    && (!submit || (hash(data.planId) && positive(data.validUntil)
      && typeof data.deadline === 'string' && /^(0|[1-9]\d{0,11})$/.test(data.deadline)))
}

async function read(response) {
  const length = response.headers.get('content-length')
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (response.redirected || (response.status >= 300 && response.status < 400) || type !== 'application/json' || !response.body
    || (length !== null && (!/^\d+$/.test(length) || Number(length) > limit))) {
    response.body?.cancel().catch(() => {})
    return null
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let text = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return { httpOk: response.ok, text: text + decoder.decode() }
      bytes += value.byteLength
      if (bytes > limit) throw new RangeError()
      text += decoder.decode(value, { stream: true })
    }
  } catch {
    reader.cancel().catch(() => {})
    return null
  } finally {
    reader.releaseLock()
  }
}

self.addEventListener('message', async ({ data }) => {
  try {
    if (!valid(data)) return self.postMessage('invalid')
  } catch {
    return self.postMessage('invalid')
  }
  const { base, token, action, body } = data
  try {
    const response = await fetch(base + '/api/v1/executor/' + action, {
      method: 'POST', mode: 'cors', redirect: 'error', credentials: 'omit',
      referrerPolicy: 'no-referrer', cache: 'no-store',
      signal: AbortSignal.timeout(action === 'submit' ? 60000 : 30000),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body,
    })
    self.postMessage(await read(response))
  } catch {
    self.postMessage(null)
  }
}, { once: true })
