import { privateKeyToAccount } from 'viem/accounts';
import { isAddress, zeroAddress } from 'viem';
import { loadConfig } from './config.js';
import { sweepChain, resolveChain } from './sweep.js';
import { monitorChain } from './monitor.js';
import { notify } from './notify.js';
import { leanCollectEvents } from './lib/tx.js';
import { rpc } from './lib/rpc.js';
import { receiptStatus, createTickLock } from '@stapleport/worker-kit';

export { validateSweepConfig } from './validate.js';

let tickLock = null;
let lastRun = null;
const pendingSweeps = new Map();
const groupCursors = new Map();
const failedTokens = new Map();
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
const FAIL_BACKOFF_TICKS = 6;

export default {
  async scheduled(controller, env, ctx) {
    await executeTick(env, ctx);
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/internal/tick') {
      const expected = env.INTERNAL_TICK_TOKEN ?? '';
      if (!expected || request.headers.get('x-internal-token') !== expected) {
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
      if (!statusToken || request.headers.get('x-status-token') !== statusToken) {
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
        method: 'collectLean',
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
  tickLock = null;
  lastRun = null;
  pendingSweeps.clear();
  groupCursors.clear();
  failedTokens.clear();
}

export async function executeTick(env, ctx = { waitUntil() {} }) {
  const cfg = loadConfig(env);
  if (!tickLock) tickLock = createTickLock({ lockMs: cfg.lockMs, tag: 'selfsweep' });

  if (!tickLock.tryAcquire()) {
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
  const run = await runTick(env, cfg, ctx);
  lastRun = { at: Date.now(), ...run };
  return lastRun;
}

function emptySummary() {
  return { executed: true, result: 'ok', thresholdReached: false, sweeps: [], tokens: {}, chains: [] };
}

function hasPending(env, cfg) {
  if (!pendingSweeps.size) return false;
  const active = [...pendingSweeps.values()].filter((s) => Date.now() - s.at <= PENDING_TTL_MS);
  return active.some((s) => resolveChain(cfg, String(s.chainId)));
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

function markFailed(key) {
  failedTokens.set(key, { ticks: FAIL_BACKOFF_TICKS });
}

function clearFailed(key) {
  failedTokens.delete(key);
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

  await settlePending(env, cfg, ctx);

  const pending = hasPending(env, cfg);
  if (pending) console.log('[selfsweep] 存在在途归集交易，本轮只查回执不抢发');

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
      if (pending) {
        summary.chains.push({ chainId: Number(chainId), status: 'pending_tx', thresholdReached: false, qualifying: [] });
        continue;
      }
      const prefix = `${chainId}:${chain.imputations.toLowerCase()}:${cfg.treasury}:`;
      const cursor = groupCursors.get(chainId) ?? 0;
      const outcome = await sweepChain(env, scoped, wallet, chainId, { maxTx: scoped.maxPerTick, cursor, rotate: true });
      if (Number.isInteger(outcome.nextCursor)) groupCursors.set(chainId, outcome.nextCursor);
      const activeQualifying = outcome.qualifying.filter((q) => !cooledDown(prefix + String(q.token).toLowerCase()));
      summary.chains.push({
        chainId: Number(chainId),
        status: outcome.status,
        thresholdReached: activeQualifying.length > 0,
        qualifying: activeQualifying,
        groups: outcome.groups,
        errors: outcome.errors,
      });
      if (activeQualifying.length) summary.thresholdReached = true;
      for (const g of outcome.groups ?? []) {
        if (g.status === 'swept' || g.status === 'dry_run') clearFailed(prefix + g.token);
        else if (g.status !== 'below_threshold') markFailed(prefix + g.token);
      }
      if (outcome.sent.length) {
        const channelsByToken = new Map(outcome.qualifying.map((q) => [q.token, q.channels]));
        for (const s of outcome.sent) {
          pendingSweeps.set(s.tx, s);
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

async function settlePending(env, cfg, ctx) {
  for (const [tx, s] of pendingSweeps) {
    try {
      const chain = resolveChain(cfg, String(s.chainId));
      const receipt = chain ? await rpc(chain.rpcUrl, 'eth_getTransactionReceipt', [tx]) : null;
      const status = receiptStatus(receipt);
      const now = Date.now();
      if (status === 'confirmed') {
        const events = leanCollectEvents(receipt, {
          hub: s.hub,
          treasury: s.treasury,
          token: s.tokens[0],
          paths: s.paths,
        }).filter((ev) => ev.paths.length === s.paths.length && ev.helperEth === 0n);
        if (!events.length) {
          ctx.waitUntil(notify(env, { event: 'sweep_empty', tx, chainId: s.chainId, tokens: s.tokens }));
          console.log(`[selfsweep] 回执成功但无有效 LeanCollect 归集事件，不计到账 tx=${tx}`);
        } else {
          const eventsByToken = new Map();
          for (const ev of events) {
            const key = ev.token.toLowerCase();
            const acc = eventsByToken.get(key) ?? { paidOut: 0n, swept: 0n, paths: [] };
            acc.paidOut += BigInt(ev.paidOut);
            acc.swept += BigInt(ev.swept);
            acc.paths.push(...(ev.paths ?? []));
            eventsByToken.set(key, acc);
          }
          const confirmedTokens = [];
          for (const token of s.tokens) {
            const ev = eventsByToken.get(token.toLowerCase());
            if (!ev || ev.paidOut <= 0n) continue;
            confirmedTokens.push(token);
            ctx.waitUntil(notify(env, {
              event: 'sweep_confirmed',
              tx,
              chainId: s.chainId,
              token,
              treasury: s.treasury,
              swept: ev.swept.toString(),
              paidOut: ev.paidOut.toString(),
              helperEth: '0',
              paths: ev.paths,
            }));
          }
          if (!confirmedTokens.length) {
            ctx.waitUntil(notify(env, { event: 'sweep_empty', tx, chainId: s.chainId, tokens: s.tokens }));
          }
        }
        pendingSweeps.delete(tx);
      } else if (status === 'reverted') {
        ctx.waitUntil(notify(env, { event: 'sweep_failed', tx, chainId: s.chainId, tokens: s.tokens }));
        pendingSweeps.delete(tx);
      } else if (now - s.at > PENDING_TTL_MS) {
        ctx.waitUntil(notify(env, { event: 'sweep_unconfirmed', tx, chainId: s.chainId }));
        pendingSweeps.delete(tx);
      }
    } catch (e) {
      console.log(`[selfsweep] 回执查询失败 tx=${tx}：${e.message}（留在途，下轮再查）`);
    }
  }
}
