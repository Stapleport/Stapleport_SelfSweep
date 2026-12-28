import { getAddress, isAddress, keccak256, toBytes, zeroAddress } from 'viem'
import { humanToRaw, loadConfig } from './config.js'
import { orderToPath } from './lib/imputations.js'
import { callView } from './lib/tx.js'
import { rpc } from './lib/rpc.js'
import { dispatchLimits } from './limits.js'
import { sweepPolicy } from './policy.js'
import { broadcastGroup, isV3OnlyToken, preflightGroup, resolveChain, tokenDecimals } from './sweep.js'

const pathPattern = /^0x[0-9a-f]{64}$/i
const inputs = ['chainId', 'hub', 'token', 'treasury', 'path', 'gasMode', 'mode']
const submitInputs = [...inputs, 'planId', 'validUntil', 'deadline']
const lifetime = 90
const json = data => JSON.stringify(data, (_, value) => typeof value === 'bigint' ? String(value) : value)
const now = () => Math.floor(Date.now() / 1000)

function reply(body, status = 200) {
  return new Response(json(body), { status, headers: {
    'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff',
  } })
}

class Problem extends Error {
  constructor(code, status = 409) {
    super(code)
    this.status = status
  }
}

function requireThat(ok, code, status) {
  if (!ok) throw new Problem(code, status)
}

function checkAccess(request, env) {
  const token = env.EXECUTOR_TOKEN
  requireThat(typeof token === 'string' && /^ssx_[a-zA-Z0-9_-]{43}$/.test(token), 'control_disabled', 403)
  const header = request.headers.get('authorization')
  const expected = 'Bearer ' + token
  requireThat(header?.length === expected.length, 'unauthorized', 401)
  const valid = typeof crypto.subtle.timingSafeEqual === 'function'
    ? crypto.subtle.timingSafeEqual(toBytes(header), toBytes(expected))
    : header === expected
  requireThat(valid, 'unauthorized', 401)
}

async function readInput(request, action) {
  requireThat(request.method === 'POST', 'bad_method', 405)
  requireThat(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') ?? '') &&
    !request.headers.has('content-encoding'), 'expected_json', 415)
  requireThat(Number(request.headers.get('content-length') || 0) <= 2048, 'bad_request', 413)
  let input
  try {
    const bytes = await request.arrayBuffer()
    if (bytes.byteLength > 2048) throw new Error()
    input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Problem('bad_request', 400)
  }
  const keys = action === 'submit' ? submitInputs : inputs
  requireThat(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).length === keys.length && keys.every(key => Object.hasOwn(input, key)) &&
    Number.isSafeInteger(input.chainId) && input.chainId > 0 &&
    [input.hub, input.treasury, input.token].every(value => typeof value === 'string' && isAddress(value)) &&
    typeof input.path === 'string' && pathPattern.test(input.path) &&
    ['manual', 'auto'].includes(input.gasMode) && ['lean', 'normal'].includes(input.mode), 'bad_request', 400)
  if (action === 'submit') {
    requireThat(typeof input.planId === 'string' && pathPattern.test(input.planId) &&
      typeof input.deadline === 'string' && /^(0|[1-9][0-9]{0,11})$/.test(input.deadline) &&
      Number.isSafeInteger(input.validUntil), 'bad_request', 400)
    requireThat(input.validUntil > now() && input.validUntil <= now() + lifetime, 'preview_expired')
  }
  return input
}

async function inspect(env, input, resolveExecutor) {
  const { chainId } = input
  const cfg = loadConfig(env).forChain(String(chainId))
  const policy = sweepPolicy(env, chainId)
  requireThat(policy.ok, 'policy_invalid')
  requireThat(dispatchLimits(env, chainId), 'invalid_limits')
  requireThat(cfg.treasury && cfg.treasury === input.treasury.toLowerCase(), 'treasury_mismatch')
  requireThat(cfg.chainIds.includes(String(chainId)), 'chain_mismatch')
  const chain = resolveChain(cfg, chainId)
  requireThat(chain && chain.imputations.toLowerCase() === input.hub.toLowerCase(), 'hub_mismatch')
  const { wallet, reason } = resolveExecutor(env, cfg.dryRun)
  requireThat(wallet, reason || 'signer_missing')
  requireThat(wallet.address.toLowerCase() !== cfg.treasury, 'treasury_signer')
  const token = input.token.toLowerCase()
  const path = input.path.toLowerCase()
  requireThat(cfg.minSweep.has(token) && !isV3OnlyToken(chainId, token), 'asset_mismatch')
  const { rpcUrl, imputations } = chain
  const id = await rpc(rpcUrl, 'eth_chainId')
  requireThat(/^0x[0-9a-f]+$/i.test(id) && Number(id) === chainId, 'chain_mismatch')
  const account = getAddress(wallet.address)
  const treasury = getAddress(cfg.treasury)
  const [gasBalance, settings, decimals] = await Promise.all([
    rpc(rpcUrl, 'eth_getBalance', [account, 'pending']),
    callView(rpcUrl, imputations, 'treasury_settings', [treasury]),
    token === zeroAddress ? 18 : tokenDecimals(chainId, rpcUrl, token),
  ])
  const authorized = [zeroAddress, account.toLowerCase()].includes(settings.collect_auth?.toLowerCase())
  const pendingRecord = await env.dispatch?.pending(chainId)
  const status = {
    ...(pendingRecord && { pendingTx: pendingRecord.tx, pendingStatus: pendingRecord.status }),
    chainId, hub: getAddress(imputations), token: getAddress(token), treasury, path, account, decimals,
    mode: policy.mode, gasMode: policy.gasMode, dryRun: cfg.dryRun, scheduled: env.SCHEDULED !== 'false',
    registered: cfg.orders.some(order => orderToPath(order) === path), authorized,
    gasReserveX: cfg.gasReserveX, gasBalance: BigInt(gasBalance), threshold: humanToRaw(cfg.minSweep.get(token), decimals),
    maxAdvanceWei: policy.maxAdvanceWei, maxShareBps: policy.maxShareBps,
  }
  return { cfg, chain, wallet, status }
}

async function prepare(env, input, context) {
  const { cfg, chain, wallet, status } = context
  const { treasury, token, path, chainId, account, decimals, threshold } = status
  requireThat(!status.pendingTx, 'pending_tx')
  requireThat(status.registered, 'channel_unlisted')
  requireThat(status.authorized, 'auth_denied')
  requireThat(status.mode === input.mode && status.gasMode === input.gasMode, 'policy_mismatch')
  const { rpcUrl, imputations } = chain
  const paths = [path]
  const [rows, pending, latest] = await Promise.all([
    callView(rpcUrl, imputations, 'gettokensreceiveds', [treasury, [{ token, paths }]]),
    rpc(rpcUrl, 'eth_getTransactionCount', [account, 'pending']),
    rpc(rpcUrl, 'eth_getTransactionCount', [account, 'latest']),
  ])
  requireThat(/^0x[0-9a-f]+$/i.test(pending) && pending === latest && BigInt(pending) <= BigInt(Number.MAX_SAFE_INTEGER), 'nonce_mismatch')
  const row = rows?.[0]?.accountinfos?.[0]
  requireThat(rows?.length === 1 && rows[0]?.accountinfos?.length === 1 &&
    row?.path === path && row.token === token && row.account !== zeroAddress &&
    row.received === row.balance + row.paid_total, 'balance_changed')
  requireThat(row.balance > 0n && row.balance >= threshold, 'below_threshold')
  const group = {
    chainId, hub: imputations, treasury: cfg.treasury, token: token.toLowerCase(), paths, total: row.balance,
  }
  const deadline = input.deadline == null ? undefined : BigInt(input.deadline)
  const quote = await preflightGroup(env, cfg, chain, wallet, group, decimals, { interactive: true, deadline })
  requireThat(quote.ok, quote.status)
  if (quote.budget) requireThat(BigInt(quote.budget.nonce) === BigInt(pending), 'nonce_mismatch')
  const validUntil = input.validUntil ?? now() + lifetime
  const plan = {
    chainId, hub: status.hub, token, treasury, path, account, decimals, address: row.account, mode: status.mode,
    gasMode: status.gasMode, dryRun: status.dryRun, nonce: BigInt(pending), balance: row.balance,
    paid: row.paid_total, fee: quote.fee, net: quote.net, gas: quote.gas, gasPrice: quote.gasPrice, extraWei: quote.extraWei ?? 0n,
    gasAdvance: quote.gasAdvance, minPayout: quote.minPayout, maxTokenIn: quote.maxTokenIn,
    minOut: quote.minOut, deadline: quote.deadline, logic: quote.logic, logAddress: quote.logAddress ?? null,
    router: quote.router ?? null, pair: quote.pair ?? null, validUntil,
  }
  const planId = keccak256(toBytes(json({ plan, data: quote.data, threshold, maxAdvanceWei: status.maxAdvanceWei,
    maxShareBps: status.maxShareBps, gasReserveX: cfg.gasReserveX })))
  return { group, quote, plan, planId }
}

export async function handleControl(request, env, { resolveExecutor, exclusive, onSent, refresh }) {
  try {
    checkAccess(request, env)
    const { pathname, search } = new URL(request.url)
    const action = /^\/internal\/executor\/(status|preview|submit)$/.exec(pathname)?.[1]
    requireThat(action && !search, 'bad_request', 400)
    const input = await readInput(request, action)
    const execute = async () => {
      await refresh?.(input.chainId)
      const context = await inspect(env, input, resolveExecutor)
      const { cfg, status, wallet } = context
      if (action === 'status') return reply({ ok: true, ...status })
      if (action === 'submit') requireThat(!cfg.dryRun, 'dry_run')
      const { group, quote, plan, planId } = await prepare(env, input, context)
      if (action === 'preview') return reply({ ok: true, ...status, ...plan, planId })
      requireThat(input.planId === planId && plan.validUntil > now() && String(quote.deadline) === input.deadline, 'stale_plan')
      let result
      try {
        result = await broadcastGroup(env, cfg, wallet, group, { ...quote, validUntil: plan.validUntil }, plan.nonce)
      } catch {
        throw new Problem('submission_unknown', 502)
      }
      requireThat(result.status === 'swept', result.status)
      const sent = result.sent[0]
      requireThat(typeof sent?.tx === 'string' && pathPattern.test(sent.tx) && BigInt(sent.tx) !== 0n, 'submission_unknown', 502)
      onSent(sent)
      return reply({ ok: true, hash: sent.tx })
    }
    if (action !== 'submit') return await execute()
    const result = await exclusive(execute, input.chainId)
    requireThat(result, 'executor_busy')
    return result
  } catch (err) {
    if (err instanceof Problem) return reply({ ok: false, error: err.message }, err.status)
    return reply({ ok: false, error: 'rpc_failed' }, 502)
  }
}
