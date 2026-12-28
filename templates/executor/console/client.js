
export const LOCAL_TEST_CHAIN_ID = 31341;
export const REMOTE_TEST_CHAIN_ID = 78756;
export const FAUCET_CHAIN_IDS = Object.freeze([31338, 31340, 31341, 78756]);

export function parseFaucetExtraChainIds(raw) {
  const text = Array.isArray(raw) ? raw.join(',') : raw;
  if (typeof text !== 'string') return [];
  const out = [];
  for (const token of text.split(',')) {
    const t = token.trim();
    if (!/^\d+$/.test(t)) continue;
    const id = Number(t);
    if (!Number.isSafeInteger(id) || id <= 0 || out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

export function faucetChainIds(extra) {
  const base = new Set(FAUCET_CHAIN_IDS);
  const ids = parseFaucetExtraChainIds(extra).filter((id) => !base.has(id));
  return ids.length ? Object.freeze([...FAUCET_CHAIN_IDS, ...ids]) : FAUCET_CHAIN_IDS;
}

export const isFaucetChain = (chainId, extra) => faucetChainIds(extra).includes(Number(chainId));
export const SP_TEST_CHAIN_ID = LOCAL_TEST_CHAIN_ID;

export const NATIVE_ASSET = '0x0000000000000000000000000000000000000000';

export function isNativeAsset(a) {
  if (!a) return false;
  return String(a.asset).toLowerCase() === NATIVE_ASSET || a.kind === 'native';
}

export function selectAsset(assets, selector = 'native') {
  const list = Array.isArray(assets) ? assets : [];
  const sel = selector == null ? 'native' : String(selector);
  const selLc = sel.toLowerCase();
  if (selLc === 'native' || selLc === NATIVE_ASSET) {
    return list.find((a) => a?.enabled && isNativeAsset(a)) ?? null;
  }
  if (selLc === 'erc20') {
    return list.find((a) => a?.enabled && !isNativeAsset(a)) ?? null;
  }
  return list.find((a) => a?.enabled && String(a.asset).toLowerCase() === selLc) ?? null;
}

export function readableClaimError(e, texts = {}) {
  const raw = String(e?.detail || e?.message || '');
  if (/balance too high/i.test(raw)) return texts.balanceGate || raw;
  if (/cooldown/i.test(raw)) return texts.cooldownRejected || raw;
  return raw || texts.claimFailed || '';
}

export class FaucetError extends Error {
  constructor(message, { code, detail, status } = {}) {
    super(message);
    this.name = 'FaucetError';
    this.code = code;
    this.detail = detail;
    this.status = status;
  }
}

function combineSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

const GET_CACHE = new Map();
const GET_TTL_MS = 30_000;
function cachedGet(base, path, timeoutMs, signal) {
  const key = `${base} ${path}`;
  const hit = GET_CACHE.get(key);
  let promise;
  if (hit && Date.now() - hit.at < GET_TTL_MS) {
    promise = hit.promise;
  } else {
    promise = fetch(base + path, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json' },
    }).then(async (res) => {
      let body = null;
      try { body = await res.json(); } catch { body = null; }
      if (!res.ok) {
        const detail = body?.detail ?? body?.message ?? body?.error ?? `HTTP ${res.status}`;
        throw new FaucetError(detail, { code: body?.code ?? `HTTP_${res.status}`, detail, status: res.status });
      }
      return body ?? {};
    }, (e) => { throw new FaucetError(e?.message || String(e), { code: 'network' }); });
    GET_CACHE.set(key, { at: Date.now(), promise });
    promise.catch(() => {
      if (GET_CACHE.get(key)?.promise === promise) GET_CACHE.delete(key);
    });
  }
  if (!signal) return promise;
  return Promise.race([
    promise,
    new Promise((_, rej) => signal.addEventListener('abort', () => rej(new FaucetError('aborted', { code: 'aborted' })), { once: true })),
  ]);
}

export function createFaucetClient({ baseUrl = '/faucet', timeoutMs = 15000 } = {}) {
  const base = String(baseUrl ?? '/faucet').replace(/\/+$/, '');

  async function request(path, init) {
    let res;
    try {
      res = await fetch(base + path, init);
    } catch (e) {
      throw new FaucetError(e?.message || String(e), { code: 'network' });
    }
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) {
      const detail = body?.detail ?? body?.message ?? body?.error ?? `HTTP ${res.status}`;
      throw new FaucetError(detail, {
        code: body?.code ?? `HTTP_${res.status}`,
        detail,
        status: res.status,
      });
    }
    return body ?? {};
  }

  async function fetchChains({ signal } = {}) {
    const data = await cachedGet(base, '/config', timeoutMs, signal);
    return {
      chains: Array.isArray(data?.chains) ? data.chains : [],
      nativeAsset: data?.nativeAsset ?? NATIVE_ASSET,
    };
  }

  async function fetchAssets(chainId, { signal } = {}) {
    const data = await cachedGet(base, `/assets?chainId=${encodeURIComponent(chainId)}`, timeoutMs, signal);
    return Array.isArray(data?.assets) ? data.assets : [];
  }

  async function claim({ chainId, asset, target }, { signal } = {}) {
    return request('/claim', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ chainId, asset, target }),
      signal: combineSignal(signal, timeoutMs),
    });
  }

  async function claimBatch({ chainId, target, assets }, { signal } = {}) {
    return request('/claims', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ chainId, target, assets }),
      signal: combineSignal(signal, timeoutMs),
    });
  }

  return { fetchChains, fetchAssets, claim, claimBatch };
}
