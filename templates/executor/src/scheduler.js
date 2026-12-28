import { humanToRaw, loadConfig, walletAddress } from './config.js';
import { consoleNetworks } from './consoleProtocol.js';
import { scopeKey } from './sweepProtocol.js';
import { executeTick, reconcileScheduled } from './worker.js';

const cronMs = 5 * 60_000;
const otherChainsPerScan = 2;

function settings(runtime, state, scope, paths) {
  const { policy, executor, mode } = state;
  return {
    ...runtime,
    SCHEDULED: 'true',
    DRY_RUN: mode === 'live' ? 'false' : 'true',
    EXECUTOR_ADDRESS: executor,
    CHAIN_IDS: String(scope.chainId),
    TREASURY: policy.treasury,
    CHANNEL_SECRET: '',
    CHANNEL_ORDERS: scope.orders,
    ['MIN_SWEEP_' + scope.chainId]: JSON.stringify({ [scope.token]: scope.threshold }),
    MAX_GAS_PRICE_WEI: String(humanToRaw(policy.maxGasGwei, 9)),
    MAX_FEE_WEI: String(humanToRaw(policy.maxFee, 18)),
    DAILY_LIMIT: String(policy.dailyLimit),
    MIN_INTERVAL_MINUTES: String(policy.intervalMinutes),
    MAX_TX_PER_TICK: '1',
    registeredPaths: paths,
    scheduleToken: scope.token.toLowerCase(),
  };
}

function selectScope(state, progress, registrations, pending, now) {
  const { mode, policy, executor } = state;
  if (!policy?.scopes.length || !['dry', 'live'].includes(mode) || !walletAddress(executor) ||
      progress.nextAt > now) return null;
  const { scopes, intervalMinutes } = policy;
  const blocked = new Set(pending.map(sent => sent.chainId));
  for (let i = 0; i < scopes.length; i++) {
    const scope = scopes[progress.cursor % scopes.length];
    progress.cursor = (progress.cursor + 1) % scopes.length;
    if (blocked.has(scope.chainId)) continue;
    const key = scopeKey(scope);
    const paths = registrations[key] ?? [];
    if (scope.orders || paths.length) {
      progress.nextAt = Math.floor(now / cronMs) * cronMs + intervalMinutes * 60_000;
      return { scope, paths, key };
    }
    progress.last[key] = { at: now, status: 'no_orders', tx: null };
  }
  return null;
}

async function scan(runtime, ctx, state, { scope, paths }) {
  try {
    const run = await executeTick(settings(runtime, state, scope, paths), ctx);
    const status = run.chains[0]?.status ?? run.result;
    const sent = status === 'submission_unknown' ? await runtime.dispatch.pending(scope.chainId) : run.sweeps[0];
    return { at: run.at, status, tx: sent?.tx ?? null };
  } catch {
    return { at: Date.now(), status: 'error', tx: null };
  }
}

function receiptBatch(pending, scanning, now) {
  if (!scanning || pending.length <= otherChainsPerScan) return pending;
  const start = Math.floor(now / cronMs) * otherChainsPerScan % pending.length;
  return [...pending.slice(start), ...pending.slice(0, start)].slice(0, otherChainsPerScan);
}

async function reconcile(runtime, ctx, policy, last, sent) {
  const key = scopeKey({ chainId: sent.chainId, token: sent.tokens[0] });
  const env = { ...runtime, SCHEDULED: 'false', DRY_RUN: 'true' };
  const event = await reconcileScheduled(env, loadConfig(env), ctx, sent);
  if (walletAddress(sent.treasury) !== walletAddress(policy?.treasury) ||
      !policy?.scopes.some(scope => scopeKey(scope) === key)) return;
  const status = event?.event ?? (['submitted', 'registered'].includes(sent.status) ? 'pending_tx' : sent.status);
  last[key] = { at: Date.now(), status, tx: sent.tx };
}

export async function runSchedule(runtime, ctx, state, registrations = {}) {
  const now = Date.now();
  const progress = { last: { ...state.last }, cursor: state.cursor ?? 0, nextAt: state.nextAt ?? 0 };
  if (!runtime.dispatch || !runtime.scheduleStorage) throw Error('schedule_storage');
  const pending = (await runtime.dispatch.list()).filter(sent => Object.hasOwn(consoleNetworks, sent.chainId));
  const manager = walletAddress(runtime.ADMIN_ADDRESS);
  const selected = manager && manager !== walletAddress(state.executor)
    ? selectScope(state, progress, registrations, pending, now) : null;
  if (selected) progress.last[selected.key] = await scan(runtime, ctx, state, selected);
  await Promise.allSettled(receiptBatch(pending, selected, now).map(sent =>
    reconcile(runtime, ctx, state.policy, progress.last, sent)));
  return progress;
}
