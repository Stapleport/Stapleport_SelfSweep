import { collectRead } from './collect-reads.js'
import connected from './connected.js'

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'Content-Type',
  'access-control-max-age': '86400',
  'cache-control': 'no-store',
}
const reads = new Set(['/api/chains', '/api/contract/call', '/api/rpc'])
const controls = new Set(['status', 'preview', 'submit'].map(action => '/api/v1/executor/' + action))

async function executorStatus(binding) {
  try {
    const response = await binding.fetch(new Request('https://collect-sweep-private.invalid/health', { redirect: 'manual' }))
    if (!response.ok) return null
    const { ok, service, configured, scheduled, dryRun } = await response.json()
    if (ok === true && service === 'stapleport-selfsweep'
      && [configured, scheduled, dryRun].every(value => typeof value === 'boolean')) {
      return { configured, scheduled, dryRun }
    }
  } catch {
    // Neither private configuration nor internal errors belong in public health.
  }
  return null
}

export default {
  async fetch(request, env) {
    const { pathname, search } = new URL(request.url)
    const read = env.ROLE === 'combined' || env.ROLE === 'read'
    const execute = env.ROLE === 'combined' || env.ROLE === 'executor'
    if (execute && controls.has(pathname)) return connected.fetch(request, env)

    const health = pathname === '/api/health' && (read || execute)
    if (search || request.headers.has('authorization') || (!health && !(read && reads.has(pathname)))) {
      return new Response(null, { status: 404, headers: cors })
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    if (health) {
      if (request.method !== 'GET') return new Response(null, { status: 405, headers: cors })
      const executor = execute ? await executorStatus(env.SELF_SWEEP) : null
      return Response.json({ service: 'collect-selfhosted', role: env.ROLE, read, executor }, { headers: cors })
    }
    const response = await collectRead(request, env)
    for (const [key, value] of Object.entries(cors)) response.headers.set(key, value)
    return response
  },
}
