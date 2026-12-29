import { keccak256, verifyMessage, zeroAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { DurableObject } from 'cloudflare:workers';
import { createMerchantDispatch } from './portable/worker-kit/merchant-dispatch.js';
import { runSchedule } from './scheduler.js';
import { loadConfig, walletAddress } from './config.js';
import { resolveChain, tokenDecimals, isV3OnlyToken } from './sweep.js';
import { rpc } from './lib/rpc.js';
import { callView } from './lib/tx.js';
import { consoleNetworks } from './consoleProtocol.js';
import { DEFAULTS, planCommand, planMessage, scopeKey } from './sweepProtocol.js';
import { createBackup, downloadBackup, hasBackup, loadWallet } from './executorWallet.js';
import { deviceKey, registered, register } from './registeredChannels.js';

const defaults = {
  SWEEP_MODE: 'lean', GAS_MODE: 'manual', MAX_GAS_ADVANCE_WEI: '0', MAX_ADVANCE_BPS: '100',
  GAS_BUFFER_X10: '12', MAX_TX_PER_TICK: '1', MAX_FEE_WEI: '10000000000000000',
  DAILY_LIMIT: '24', MIN_INTERVAL_MINUTES: '5', DELAY_MINUTES: '0',
  WALLET_GAS_RESERVE_X: '3', TICK_LOCK_SECONDS: '55', MAX_GAS_PRICE_WEI: '50000000000',
};
const key = 'collect:console:v1';
const fail = (error, status = 400) => Response.json({ error }, { status });
const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

function signer(env) {
  const value = String(env.SWEEP_PRIVATE_KEY ?? '').trim();
  if (!value) return { executor: null, keyState: 'missing' };
  try {
    if (!/^0x[0-9a-fA-F]{64}$/.test(value)) throw Error('invalid');
    const { address } = privateKeyToAccount(value);
    if (same(address, env.ADMIN_ADDRESS)) return { executor: null, keyState: 'manager' };
    return { executor: address, keyState: 'ready' };
  } catch {
    return { executor: null, keyState: 'invalid' };
  }
}

async function inspectNetwork(env, executor, treasury, chainId) {
  const chain = resolveChain(loadConfig(env), chainId);
  const info = { chainId, gasWei: null, gasPriceWei: null, authorized: null };
  if (!chain || !executor) return info;
  const read = async (method, args) => {
    try { return BigInt(await rpc(chain.rpcUrl, method, args)).toString(); } catch { return null; }
  };
  if (await read('eth_chainId', []) !== String(chainId)) return info;
  const [balance, price, auth] = await Promise.all([
    read('eth_getBalance', [executor, 'pending']), read('eth_gasPrice', []),
    treasury ? callView(chain.rpcUrl, chain.imputations, 'treasury_settings', [treasury]).catch(() => null) : null,
  ]);
  info.gasWei = balance;
  info.gasPriceWei = price;
  if (auth?.collect_auth) info.authorized = auth.collect_auth === zeroAddress || same(auth.collect_auth, executor);
  return info;
}

function inspectNetworks(env, executor, policy, fallback) {
  const chains = new Set(policy?.scopes?.map(scope => scope.chainId).filter(Number.isSafeInteger));
  if (!chains.size) chains.add(Number.isSafeInteger(policy?.chainId) ? policy.chainId : fallback);
  return Promise.all([...chains].map(id => inspectNetwork(env, executor, policy?.treasury, id)));
}

async function inspectPublic(env) {
  const state = await env.scheduleStorage.get(key);
  const { executor: address } = signer(env);
  const executor = same(address, state?.policy?.treasury) ? null : address;
  const mode = state?.policy && state.manager === env.ADMIN_ADDRESS && same(executor, state.executor) &&
    ['live', 'dry'].includes(state.mode) ? state.mode : 'paused';
  const networks = await inspectNetworks(env, executor, state?.policy, 78756);
  return { executor, networks, mode };
}

function publicPlan(policy, results) {
  const last = {};
  const manualCounts = {};
  if (!policy) return { policy: null, last, manualCounts, deviceHash: '' };
  const { treasury, intervalMinutes, dailyLimit, maxGasGwei, maxFee, device } = policy;
  const scopes = policy.scopes.map(scope => {
    const id = scopeKey(scope);
    const { chainId, token, threshold, orders } = scope;
    manualCounts[id] = orders ? orders.split(',').length : 0;
    const result = results?.[id];
    if (result) {
      const { at, status, tx } = result;
      last[id] = { at, status, tx };
    }
    return { chainId, token, threshold, orders: '' };
  });
  return {
    policy: { treasury, scopes, intervalMinutes, dailyLimit, maxGasGwei, maxFee, device: '' },
    last, manualCounts, deviceHash: device ? keccak256(device) : '',
  };
}

async function inspect(env, state, requestedChain, publicOnly = false) {
  const account = signer(env);
  const { policy, version, mode, last } = state;
  const { executor, keyState } = publicOnly && same(account.executor, policy?.treasury)
    ? { executor: null, keyState: 'invalid' } : account;
  const [networks, entries] = await Promise.all([
    inspectNetworks(env, executor, policy, requestedChain),
    registered(env.scheduleStorage, policy),
  ]);
  const counts = Object.fromEntries(Object.entries(entries).map(([scope, paths]) => [scope, paths.length]));
  const report = { version, mode, executor, keyState, networks, counts,
    walletSource: env.source, hasBackup: await hasBackup(env) };
  if (publicOnly) return { ...report, ...publicPlan(policy, last) };
  return Response.json({ ...report, policy, last });
}

async function validatePlan(env, policy) {
  if (policy.device) {
    try { await deviceKey(policy.device); } catch { return 'device'; }
  } else if (policy.scopes.some(scope => !scope.orders)) {
    const entries = await registered(env.scheduleStorage, policy);
    if (policy.scopes.some(scope => !scope.orders && !entries[scopeKey(scope)].length)) return 'policy';
  }
  const cfg = loadConfig(env);
  const chains = new Map();
  try {
    for (const { chainId, token, threshold } of policy.scopes) {
      if (isV3OnlyToken(chainId, token)) return 'asset';
      if (!chains.has(chainId)) {
        const { rpcUrl } = resolveChain(cfg, chainId);
        if (Number(await rpc(rpcUrl, 'eth_chainId', [])) !== chainId) return 'network';
        chains.set(chainId, rpcUrl);
      }
      const precision = token === zeroAddress ? 18 : await tokenDecimals(chainId, chains.get(chainId), token);
      if (/[1-9]/.test((threshold.split('.')[1] ?? '').slice(precision))) return 'precision';
    }
  } catch {
    return 'network';
  }
  return null;
}

export class MerchantSigner extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.runtime = {
      ...defaults, ADMIN_ADDRESS: walletAddress(env.ADMIN_ADDRESS), SWEEP_PRIVATE_KEY: env.SWEEP_PRIVATE_KEY,
      scheduleStorage: ctx.storage, dispatch: createMerchantDispatch({ storage: ctx.storage }),
    };
    ctx.blockConcurrencyWhile(async () => {
      this.runtime.source = await loadWallet(this.runtime, key);
    });
  }

  async current(readOnly = false) {
    const env = this.runtime;
    const manager = env.ADMIN_ADDRESS;
    const load = async store => {
      const saved = await store.get(key);
      const state = saved ? { ...saved } : { policy: null, executor: null, mode: 'paused' };
      if (!readOnly && !saved && !manager && env.source === 'missing') return state;
      const upgrade = state.schema !== 2;
      if (upgrade) {
        const old = state.policy;
        const last = state.last;
        Object.assign(state, { schema: 2, cursor: 0, nextAt: 0, last: {} });
        if (old) {
          const { treasury, ...scope } = old;
          state.policy = { treasury, scopes: [scope], ...DEFAULTS, device: '' };
          if (last) state.last[scopeKey(scope)] = last;
        }
      }
      const rotated = manager !== state.manager ||
        (state.mode !== 'paused' && !same(signer(env).executor, state.executor));
      if (rotated) Object.assign(state, { manager, mode: 'paused' });
      if (upgrade || rotated) {
        this.initialVersion ??= crypto.randomUUID();
        state.version = this.initialVersion;
        if (!readOnly) {
          await store.put(key, state);
          this.initialVersion = null;
          this.publicCache = null;
          this.reportCache.clear();
        }
      }
      return state;
    };
    return readOnly ? load(this.ctx.storage) : this.ctx.storage.transaction(load);
  }

  async health() {
    const state = await this.current();
    return {
      protocol: 2, configured: Boolean(this.runtime.ADMIN_ADDRESS && state.policy && same(state.executor, signer(this.runtime).executor)),
      scheduled: state.mode !== 'paused', dryRun: state.mode !== 'live', publicStatus: true, publicReport: true,
    };
  }

  async publicStatus() {
    if (this.publicCache?.until > Date.now()) return this.publicCache.result;
    const cache = { until: Infinity };
    cache.result = inspectPublic(this.runtime).finally(() => {
      cache.until = Date.now() + 15000;
    });
    this.publicCache = cache;
    return cache.result;
  }

  reportCache = new Map();

  async publicReport(chainId) {
    if (!Number.isSafeInteger(chainId) || !Object.hasOwn(consoleNetworks, chainId)) throw Error('network');
    const existing = this.reportCache.get(chainId);
    if (existing?.until > Date.now()) return existing.result;
    const cache = { until: Infinity };
    cache.result = this.current(true).then(state => inspect(this.runtime, state, chainId, true)).finally(() => {
      cache.until = Date.now() + 15000;
    });
    this.reportCache.set(chainId, cache);
    return cache.result;
  }

  async fetch(request) {
    const { pathname, origin } = new URL(request.url);
    if (!this.runtime.ADMIN_ADDRESS) {
      await this.current();
      return fail('manager', 409);
    }
    if (pathname === '/internal/sweep-channel' && request.method === 'POST') {
      const response = await register(request, await this.current(), this.ctx.storage, key);
      if (response.ok) this.reportCache.clear();
      return response;
    }
    if (pathname !== '/internal/sweep-admin') return new Response(null, { status: 404 });
    if (request.method === 'GET') {
      if (!this.challenge || this.challenge.until <= Date.now()) {
        this.challenge = { nonce: crypto.randomUUID(), until: Date.now() + 180000 };
      }
      return Response.json({ nonce: this.challenge.nonce });
    }
    if (request.method !== 'POST') return fail('request');
    let data, backupKey;
    try {
      const body = await request.json();
      data = planCommand(body.data);
      if (data.action === 'createBackup') backupKey = body.backupKey;
      if (typeof body.signature !== 'string' || !/^0x[0-9a-f]{128}([0-9a-f]{2})?$/i.test(body.signature)) return fail('denied', 403);
      if (data.nonce !== this.challenge?.nonce || this.challenge.until <= Date.now()) return fail('expired', 409);
      const verified = await verifyMessage({ address: this.runtime.ADMIN_ADDRESS,
        message: planMessage(origin, data), signature: body.signature });
      if (!verified) return fail('denied', 403);
    } catch {
      return fail('denied', 403);
    }
    if (data.nonce !== this.challenge?.nonce || this.challenge.until <= Date.now()) return fail('expired', 409);
    this.challenge = null;
    if (data.action === 'status') return inspect(this.runtime, await this.current(), data.chainId);
    if (this.busy) return fail('busy', 409);
    this.busy = true;
    try {
      const state = await this.current();
      if (data.version !== state.version) return fail('changed', 409);
      if (data.action === 'createBackup' || data.action === 'downloadBackup') {
        if (!same(signer(this.runtime).executor, data.executor)) return fail('wallet', 409);
        const backup = data.action === 'createBackup'
          ? await createBackup(this.runtime, data, backupKey)
          : await downloadBackup(this.runtime, data.executor);
        if (backup && data.action === 'createBackup') this.reportCache.clear();
        return backup ? Response.json({ backup }) : fail('backup', 409);
      }
      if (data.action === 'pause') {
        state.mode = 'paused';
      } else {
        const { executor } = signer(this.runtime);
        if (!same(executor, data.executor) || same(executor, data.policy.treasury)) return fail('wallet');
        if (state.policy && !same(state.policy.treasury, data.policy.treasury)) return fail('treasury', 409);
        const invalid = await validatePlan(this.runtime, data.policy);
        if (invalid) return fail(invalid);
        Object.assign(state, { policy: data.policy, mode: data.action === 'enable' ? 'live' : 'dry',
          executor, cursor: 0, nextAt: 0, last: {} });
      }
      state.version = crypto.randomUUID();
      await this.ctx.storage.put(key, state);
      this.publicCache = null;
      this.reportCache.clear();
      return inspect(this.runtime, state, data.chainId ?? 78756);
    } finally {
      this.busy = false;
    }
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const state = await this.current();
      if (!state.policy) return;
      const paths = await registered(this.ctx.storage, state.policy);
      const progress = await runSchedule(this.runtime, this.ctx, state, paths);
      Object.assign(state, progress);
      await this.ctx.storage.put(key, state);
      this.reportCache.clear();
    } finally {
      this.busy = false;
    }
  }
}
