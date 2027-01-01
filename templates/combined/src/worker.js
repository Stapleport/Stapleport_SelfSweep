import { privateKeyToAccount } from 'viem/accounts';
import { isAddress, zeroAddress } from 'viem';
import { handleControl } from './control.js';
import { verifyStandard } from './lib/standard.js';
import { sweepPolicy } from './policy.js';
import { clearConfirmed, FAIL_BACKOFF_TICKS, needsBackoff, recordAttempts } from './limits.js';
import { loadConfig } from './config.js';
import { sweepChain, resolveChain } from './sweep.js';
import { monitorChain } from './monitor.js';
import { notify } from './notify.js';
import { leanCollectEvents } from './lib/tx.js';
import { rpc } from './lib/rpc.js';
import { receiptStatus, createTickLock, safeEqual } from '@stapleport/worker-kit';

export { validateSweepConfig } from './validate.js';

let running = false;
let tickLock = null;
let lastRun = null;
const pendingSweeps = new Map();
const groupCursors = new Map();
const failedTokens = new Map();
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

export default {
  async scheduled(controller, env, ctx = { waitUntil() {} }) {
    if (env.SCHEDULED != null && env.SCHEDULED !== 'true') {
      await settlePending(env, loadConfig(env), ctx);
      return;
    }
    await executeTick(env, ctx);
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/internal/executor/')) {
      const context = ctx ?? { waitUntil() {} };
      return handleControl(request, env, {
        resolveExecutor,
        async refresh(chainId) {
          if (env.dispatch) await settlePending(env, loadConfig(env), context, chainId);
        },
        async exclusive(execute, chainId) {
          if (running) return null;
          running = true;
          try {
            const cfg = loadConfig(env);
            if (!env.dispatch) {
              await settlePending(env, cfg, context, chainId);
              if (hasPending(chainId)) return null;
            }
            return await execute();
          } finally {
            running = false;
          }
        },
        onSent(sent) {
          if (!env.dispatch) pendingSweeps.set(sent.tx, sent);
          context.waitUntil(notify(env, { event: 'sweep_sent', ...sent }));
        },
      });
    }
    if (url.pathname === '/internal/tick') {
      const expected = env.INTERNAL_TICK_TOKEN ?? '';
      const provided = request.headers.get('x-internal-token') ?? '';
      if (typeof expected !== 'string' || !expected.trim() || expected.trim() === '<SET_ME>' || !safeEqual(provided, expected)) {
        return new Response('unauthorized', { status: 401 });
      }
      if (request.method === 'GET') return Response.json({ ok: true, last_run: lastRun });
      if (request.method !== 'POST') return new Response('not found', { status: 404 });
      const summary = await executeTick(env, ctx).catch((e) => {
        console.error('[selfsweep] tick 异常', e);
        return { ok: false, error: 'tick_failed' };
      });
      return Response.json({ ok: true, ...summary });
    }
    if (url.pathname === '/status') {
      const cors = corsHeaders(request);
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
      if (request.method !== 'GET') return new Response('not found', { status: 404, headers: cors });
      const statusToken = env.STATUS_TOKEN ?? '';
      const providedStatus = request.headers.get('x-status-token') ?? '';
      if (typeof statusToken !== 'string' || !statusToken.trim() || statusToken.trim() === '<SET_ME>' || !safeEqual(providedStatus, statusToken)) {
        return new Response('not found', { status: 404, headers: cors });
      }
      return Response.json({ ok: true, last_run: lastRun }, { headers: cors });
    }
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      const cfg = loadConfig(env);
      return Response.json({
        ok: true,
        service: 'stapleport-selfsweep',
        configured: Boolean(cfg.treasury) && cfg.orders.length > 0,
        treasury: cfg.treasury,
        chains: cfg.chainIds,
        channels: cfg.orders.length,
        tokens: ['native', ...cfg.tokens],
        tokensByChain: Object.fromEntries(cfg.chainIds.map(id => [id, [...cfg.forChain(id).minSweep.keys()]])),
        kvState: Boolean(env.STATE),
        webhook: Boolean(cfg.webhookUrl),
        dryRun: cfg.dryRun,
        method: sweepPolicy(env).mode === 'normal' ? 'imputationall' : 'collectLean',
        scheduled: env.SCHEDULED !== 'false',
        modes: Object.fromEntries(cfg.chainIds.map(id => {
          const { mode, gasMode } = sweepPolicy(env, id);
          return [id, mode ? { mode, gasMode } : null];
        })),
        maxTxPerTick: cfg.maxPerTick,
      });
    }
    return new Response('not found', { status: 404 });
  },
};

function corsHeaders(request) {
  const origin = request.headers.get('origin');
  if (!origin) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'x-status-token, content-type',
  };
}

export function resetWorkerStateForTest() {
  running = false;
  tickLock = null;
  lastRun = null;
  pendingSweeps.clear();
  groupCursors.clear();
  failedTokens.clear();
}

export async function executeTick(env, ctx = { waitUntil() {} }) {
  const cfg = loadConfig(env);
  if (!tickLock) tickLock = createTickLock({ lockMs: cfg.lockMs, tag: 'selfsweep' });

  if (running || !tickLock.tryAcquire()) {
    lastRun = {
      at: Date.now(),
      executed: false,
      result: 'locked',
      reason: 'tick_locked',
      thresholdReached: false,
      sweeps: [],
      tokens: {},
      chains: [],
    };
    return lastRun;
  }
  running = true;
  try {
    const run = await runTick(env, cfg, ctx);
    lastRun = { at: Date.now(), ...run };
    return lastRun;
  } finally {
    running = false;
  }
}

function emptySummary() {
  return { executed: true, result: 'ok', thresholdReached: false, sweeps: [], tokens: {}, chains: [] };
}

function hasPending(chainId) {
  return [...pendingSweeps.values()].some(s => Number(s.chainId) === Number(chainId));
}

function cooledDown(key) {
  const fail = failedTokens.get(key);
  if (!fail) return false;
  if (fail.ticks <= 0) {
    failedTokens.delete(key);
    return false;
  }
  fail.ticks -= 1;
  return true;
}

function resolveExecutor(env, dryRun) {
  const address = String(env.EXECUTOR_ADDRESS ?? '').trim();
  if (address && (!isAddress(address) || address.toLowerCase() === zeroAddress)) {
    return { reason: 'executor_address_invalid' };
  }
  if (dryRun && address) return { wallet: { address } };
  const pk = String(env.SWEEP_PRIVATE_KEY ?? '').trim();
  if (!pk) return { reason: dryRun ? 'executor_address_missing' : 'private_key_missing' };
  if (!/^0x[0-9a-fA-F]{64}$/.test(pk)) return { reason: 'private_key_invalid' };
  try {
    const account = privateKeyToAccount(pk);
    if (address && address.toLowerCase() !== account.address.toLowerCase()) {
      return { reason: 'executor_address_mismatch' };
    }
    return { wallet: dryRun ? { address: account.address } : account };
  } catch {
    return { reason: 'private_key_invalid' };
  }
}

async function runTick(env, cfg, ctx) {
  const summary = emptySummary();
  if (env.dispatch) await settlePending(env, cfg, ctx);
  if (!cfg.treasury || cfg.treasury === zeroAddress) {
    summary.result = 'not_configured';
    summary.reason = 'treasury_missing';
    console.log('[selfsweep] 未配置 TREASURY，空转');
    return summary;
  }
  const { wallet, reason } = resolveExecutor(env, cfg.dryRun);
  if (!wallet) {
    summary.result = 'not_configured';
    summary.reason = reason;
    console.log(`[selfsweep] 执行钱包配置无效（${reason}），空转`);
    return summary;
  }

  if (wallet.address.toLowerCase() === cfg.treasury) {
    return { ...summary, result: 'not_configured', reason: 'treasury_signer' };
  }
  if (!env.dispatch) await settlePending(env, cfg, ctx);

  for (const chainId of cfg.chainIds) {
    const chain = resolveChain(cfg, chainId);
    if (!chain) {
      console.log(`[selfsweep] 链 ${chainId} 缺 rpc/imputations（registry 无此链且未设 RPC_URL_<id>/IMPUTATIONS_<id>），跳过`);
      summary.chains.push({ chainId: Number(chainId), status: 'no_chain', thresholdReached: false, qualifying: [] });
      continue;
    }
    try {
      const scoped = cfg.forChain(chainId);
      if (!scoped.minSweep.size) {
        summary.chains.push({ chainId: Number(chainId), status: 'no_threshold', thresholdReached: false, qualifying: [] });
        continue;
      }
      const rpcChain = await rpc(chain.rpcUrl, 'eth_chainId', []);
      if (!/^0x[0-9a-f]+$/i.test(rpcChain) || Number(rpcChain) !== Number(chainId)) throw Error('wrong RPC chain');
      if (env.STATE) {
        const arrivals = await monitorChain(env, scoped, chainId, chain);
        for (const a of arrivals) {
          console.log(`[selfsweep] 到账 chain=${chainId} 通道=${a.channel} token=${a.token} deltaRaw=${a.delta}`);
          ctx.waitUntil(notify(env, { event: 'arrival', ...a }));
        }
      }
      if (env.dispatch ? await env.dispatch.pending(chainId) : hasPending(chainId)) {
        summary.chains.push({ chainId: Number(chainId), status: 'pending_tx', thresholdReached: false, qualifying: [] });
        continue;
      }
      const storage = env.dispatch && env.scheduleStorage;
      const prefix = `${chainId}:${chain.imputations.toLowerCase()}:${cfg.treasury}:${wallet.address}:${cfg.dryRun}:`;
      const eligible = storage ? scoped : {
        ...scoped, minSweep: new Map([...scoped.minSweep].filter(([token]) => !cooledDown(prefix + token))),
      };
      const outcome = await sweepChain(env, eligible, wallet, chainId, {
        maxTx: scoped.maxPerTick, cursor: groupCursors.get(chainId), rotate: !storage,
      });
      if (storage) {
        await recordAttempts(storage, chainId, outcome.groups);
      } else {
        if (Number.isInteger(outcome.nextCursor)) groupCursors.set(chainId, outcome.nextCursor);
        for (const { token, status } of outcome.groups) {
          if (needsBackoff(status)) failedTokens.set(prefix + token, { ticks: FAIL_BACKOFF_TICKS });
        }
      }
      summary.chains.push({
        chainId: Number(chainId),
        status: outcome.status,
        thresholdReached: outcome.qualifying.length > 0,
        qualifying: outcome.qualifying,
        groups: outcome.groups,
        errors: outcome.errors,
      });
      if (outcome.qualifying.length) summary.thresholdReached = true;
      if (outcome.sent.length) {
        const channelsByToken = new Map(outcome.qualifying.map((q) => [q.token, q.channels]));
        for (const s of outcome.sent) {
          if (!env.dispatch) pendingSweeps.set(s.tx, s);
          ctx.waitUntil(notify(env, { event: 'sweep_sent', ...s }));
          summary.sweeps.push({ chainId: s.chainId, tx: s.tx, tokens: s.tokens, paths: s.paths.length });
          for (const token of s.tokens) {
            const cur = summary.tokens[token] ?? (summary.tokens[token] = { count: 0, txs: [], channels: 0 });
            cur.count += 1;
            cur.txs.push(s.tx);
            cur.channels += channelsByToken.get(token) ?? 0;
          }
        }
      }
    } catch (e) {
      console.log(`[selfsweep] 链 ${chainId} tick 异常：${e.message}`);
      summary.chains.push({ chainId: Number(chainId), status: 'error', error: e.message, thresholdReached: false, qualifying: [] });
    }
  }
  if (summary.chains.some((c) => c.status === 'error')) summary.result = 'partial';
  return summary;
}

function verifiedLean(s, receipt) {
  const token = s.tokens[0];
  const events = leanCollectEvents(receipt, { hub: s.hub, treasury: s.treasury, token, paths: s.paths });
  const ev = events[0];
  if (events.length !== 1 || ev.paths.length !== s.paths.length ||
    ev.paths.some((path, i) => path !== s.paths[i]) || ev.swept !== BigInt(s.totalByToken[token]) ||
    ev.paidOut <= 0n || ev.paidOut > ev.swept) return null;
  const advance = BigInt(s.gasAdvance);
  const sold = ev.swept - ev.paidOut;
  if (advance === 0n) return !ev.helperEth && !sold ? ev : null;
  if (s.gasMode !== 'auto' || !sold || sold * 10000n > ev.swept * 150n) return null;
  if (token === zeroAddress) return sold === advance && ev.helperEth === advance ? ev : null;
  return ev.helperEth >= advance ? ev : null;
}

async function settlement(chain, s, receipt, canonical = false) {
  const { tx, chainId, treasury, paths, tokens, hub, account, data } = s;
  const token = tokens[0];
  const { rpcUrl } = chain;
  const review = { event: 'sweep_review', tx, chainId, tokens };
  if (!canonical) {
    const head = await rpc(rpcUrl, 'eth_getBlockByNumber', ['finalized', false]);
    if (!head?.number || !receipt.blockNumber || BigInt(head.number) < BigInt(receipt.blockNumber)) return null;
    const block = await rpc(rpcUrl, 'eth_getBlockByNumber', [receipt.blockNumber, false]);
    if (!block?.hash || block.hash !== receipt.blockHash || receipt.transactionHash !== tx ||
      receipt.to?.toLowerCase() !== hub.toLowerCase() || receipt.from?.toLowerCase() !== account.toLowerCase() ||
      receipt.logs?.some(log => log.removed)) return review;
  }
  const normal = s.mode === 'normal';
  const result = normal ? await verifyStandard({
    rpcUrl, receipt, hub, chainId, treasury, token, paths, account, data, tx, total: BigInt(s.totalByToken[token]),
  }) : verifiedLean(s, receipt);
  if (!result) return { event: 'sweep_empty', tx, chainId, tokens };
  if (result.review) return review;
  return {
    event: 'sweep_confirmed', tx, chainId, token, treasury, paths, mode: s.mode, gasMode: s.gasMode,
    swept: String(result.swept), paidOut: String(result.paidOut), helperEth: String(result.helperEth ?? 0n),
    ...(normal ? { logId: String(result.logId) } : {}),
  };
}

export async function reconcileScheduled(env, cfg, ctx, sent) {
  const chain = resolveChain(cfg, sent.chainId);
  if (!chain || chain.imputations.toLowerCase() !== sent.hub.toLowerCase()) return null;
  const event = await env.dispatch.reconcile({
    sent, rpc: (method, params) => rpc(chain.rpcUrl, method, params),
    verify: async (record, receipt) => {
      const result = await settlement(chain, record, receipt, true);
      if (result?.event === 'sweep_confirmed' && env.scheduleStorage) {
        await clearConfirmed(env.scheduleStorage, record);
      }
      return result;
    },
  });
  if (event) ctx.waitUntil(notify(env, event));
  return event;
}

async function settlePending(env, cfg, ctx, onlyChain) {
  if (env.dispatch) {
    const records = onlyChain ? [await env.dispatch.pending(onlyChain)] : await env.dispatch.list();
    for (const sent of records) {
      if (!sent || !cfg.chainIds.includes(String(sent.chainId))) continue;
      await reconcileScheduled(env, cfg, ctx, sent);
    }
    return;
  }
  for (const [tx, s] of pendingSweeps) {
    if (onlyChain && Number(s.chainId) !== Number(onlyChain)) continue;
    try {
      const chain = resolveChain(cfg, String(s.chainId));
      const receipt = chain ? await rpc(chain.rpcUrl, 'eth_getTransactionReceipt', [tx]) : null;
      const status = receiptStatus(receipt);
      let event;
      if (status === 'confirmed') event = await settlement(chain, s, receipt);
      if (status === 'reverted') event = { event: 'sweep_failed', tx, chainId: s.chainId, tokens: s.tokens };
      if (!event && Date.now() - s.at > PENDING_TTL_MS) event = { event: 'sweep_unconfirmed', tx, chainId: s.chainId };
      if (!event) continue;
      ctx.waitUntil(notify(env, event));
      pendingSweeps.delete(tx);
    } catch {
      console.log(`[selfsweep] 回执查询失败 tx=${tx}（留在途，下轮再查）`);
    }
  }
}
