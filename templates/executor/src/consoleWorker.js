import { verifyMessage, zeroAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { DurableObject } from 'cloudflare:workers';
import { createMerchantDispatch } from './portable/worker-kit/merchant-dispatch.js';
import { maxGasPriceWei } from '@stapleport/collect-kit';
import { loadConfig, walletAddress } from './config.js';
import worker, { executeTick } from './worker.js';
import { resolveChain, tokenDecimals, isV3OnlyToken } from './sweep.js';
import { rpc } from './lib/rpc.js';
import { callView } from './lib/tx.js';
import { command, consoleMessage, consoleNetworks } from './consoleProtocol.js';

// Only these settings are forwarded to the scheduler. Policy fields come from signed commands.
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

function settings(env, state) {
  const p = state.policy;
  const enabled = p && state.mode !== 'paused' && same(signer(env).executor, state.executor);
  return {
    ...env, SCHEDULED: enabled ? 'true' : 'false', DRY_RUN: enabled && state.mode === 'live' ? 'false' : 'true',
    EXECUTOR_ADDRESS: state.executor ?? '', CHAIN_IDS: String(p?.chainId ?? 78756),
    TREASURY: p?.treasury ?? '', CHANNEL_ORDERS: p?.orders ?? '', CHANNEL_SECRET: '',
    MIN_SWEEP: p ? JSON.stringify({ [p.token]: p.threshold }) : '{}',
  };
}

async function inspect(env, state, requestedChain) {
  const { executor, keyState } = signer(env);
  const { policy, version, last } = state;
  const chainId = policy?.chainId ?? requestedChain;
  const chain = resolveChain(loadConfig(env), chainId);
  const mode = same(executor, state.executor) ? state.mode : 'paused';
  const info = { chainId, mode, version, policy, last, executor, keyState, gasWei: null, gasPriceWei: null, authorized: null, canEnable: false };
  if (!chain || !executor) return info;
  const read = async (method, args) => {
    try { return BigInt(await rpc(chain.rpcUrl, method, args)).toString(); } catch { return null; }
  };
  if (await read('eth_chainId', []) !== String(chainId)) return info;
  const [balance, price, treasury] = await Promise.all([
    read('eth_getBalance', [executor, 'pending']), read('eth_gasPrice', []),
    policy ? callView(chain.rpcUrl, chain.imputations, 'treasury_settings', [policy.treasury]).catch(() => null) : null,
  ]);
  info.gasWei = balance;
  info.gasPriceWei = price;
  if (treasury?.collect_auth) info.authorized = treasury.collect_auth === zeroAddress || same(treasury.collect_auth, executor);
  info.canEnable = mode === 'dry' && last?.status === 'dry_run' && Date.now() - last.at < 15 * 60_000 &&
    info.authorized === true && BigInt(balance ?? 0) > 0n && price !== null && BigInt(price) <= maxGasPriceWei(env, chainId);
  return info;
}

async function validateAsset(env, policy) {
  const { chainId, token, threshold } = policy;
  if (isV3OnlyToken(chainId, token)) return 'asset';
  try {
    const { rpcUrl } = resolveChain(loadConfig(env), chainId);
    if (Number(await rpc(rpcUrl, 'eth_chainId', [])) !== chainId) return 'network';
    const precision = token === zeroAddress ? 18 : await tokenDecimals(chainId, rpcUrl, token);
    if (/[1-9]/.test((threshold.split('.')[1] ?? '').slice(precision))) return 'precision';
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
  }

  async current() {
    const env = this.runtime;
    const manager = env.ADMIN_ADDRESS;
    return this.ctx.storage.transaction(async store => {
      const saved = await store.get(key);
      const state = saved ?? { policy: null, executor: null, last: null, mode: 'paused' };
      // A new installation has its own persistent version. Never unpin the treasury on rotation.
      if (!saved || manager !== state.manager ||
        (state.mode !== 'paused' && !same(signer(env).executor, state.executor))) {
        Object.assign(state, { manager, mode: 'paused', version: crypto.randomUUID(), last: null });
        await store.put(key, state);
      }
      return state;
    });
  }

  async health() {
    const state = await this.current();
    const env = settings(this.runtime, state);
    return {
      configured: Boolean(this.runtime.ADMIN_ADDRESS && state.policy && same(state.executor, signer(env).executor)),
      scheduled: env.SCHEDULED === 'true', dryRun: env.DRY_RUN !== 'false',
    };
  }

  async fetch(request) {
    const { pathname, origin } = new URL(request.url);
    if (pathname !== '/internal/sweep-admin') return new Response(null, { status: 404 });
    if (!this.runtime.ADMIN_ADDRESS) {
      await this.current();
      return fail('manager', 409);
    }
    if (request.method === 'GET') {
      if (!this.challenge || this.challenge.until <= Date.now()) {
        this.challenge = { nonce: crypto.randomUUID(), until: Date.now() + 180000 };
      }
      return Response.json({ nonce: this.challenge.nonce });
    }
    if (request.method !== 'POST') return fail('request');
    let data;
    try {
      const body = await request.json();
      data = command(body.data);
      if (data.nonce !== this.challenge?.nonce || this.challenge.until <= Date.now()) return fail('expired', 409);
      const verified = await verifyMessage({ address: this.runtime.ADMIN_ADDRESS,
        message: consoleMessage(origin, data), signature: body.signature });
      if (!verified) return fail('denied', 403);
    } catch {
      return fail('denied', 403);
    }
    // Recheck after asynchronous verification, and consume the nonce before any further await.
    if (data.nonce !== this.challenge?.nonce || this.challenge.until <= Date.now()) return fail('expired', 409);
    this.challenge = null;
    if (data.action === 'status') return Response.json(await inspect(this.runtime, await this.current(), data.chainId));
    if (this.busy) return fail('busy', 409);
    this.busy = true;
    try {
      const state = await this.current();
      if (data.version !== state.version) return fail('changed', 409);
      if (data.action === 'pause') {
        state.mode = 'paused';
      } else {
        const { executor } = signer(this.runtime);
        if (!same(executor, data.executor) || same(executor, data.policy.treasury)) return fail('wallet');
        if (data.action === 'enable') {
          if (JSON.stringify(data.policy) !== JSON.stringify(state.policy) ||
            !(await inspect(this.runtime, state)).canEnable) return fail('rehearse', 409);
          state.mode = 'live';
        } else {
          if (state.mode !== 'paused') return fail('pause', 409);
          if (state.policy && !same(state.policy.treasury, data.policy.treasury)) return fail('treasury', 409);
          const invalid = await validateAsset(this.runtime, data.policy);
          if (invalid) return fail(invalid);
          Object.assign(state, { policy: data.policy, mode: 'dry', executor, last: null });
        }
      }
      state.version = crypto.randomUUID();
      await this.ctx.storage.put(key, state);
      return Response.json(await inspect(this.runtime, state));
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
      const env = settings(this.runtime, state);
      // Continue tracking receipts for earlier policies, including after a pause or a chain change.
      const otherChains = Object.keys(consoleNetworks).filter(id => env.SCHEDULED !== 'true' || id !== env.CHAIN_IDS);
      await worker.scheduled(null, { ...env, SCHEDULED: 'false', CHAIN_IDS: otherChains.join(',') }, this.ctx);
      if (env.SCHEDULED !== 'true') return;
      const run = await executeTick(env, this.ctx);
      state.last = { at: run.at, status: run.chains[0]?.status ?? run.result, tx: run.sweeps[0]?.tx ?? null };
      await this.ctx.storage.put(key, state);
    } finally {
      this.busy = false;
    }
  }
}
