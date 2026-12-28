import { keccak256 } from 'viem';

const DAY = 86400000;
const PREPARE_MS = 180000;
const PENDING = 'merchant:pending:';
const USAGE = 'merchant:usage:';
const LEASE = 'merchant:lease:';
const ALERTS = ['sweep_unconfirmed', 'sweep_empty', 'sweep_review', 'sweep_failed'];
const address = value => typeof value === 'string' && /^0x[\da-f]{40}$/i.test(value);
const hash = value => typeof value === 'string' && /^0x[\da-f]{64}$/i.test(value) && BigInt(value) > 0n;
const bytes = value => typeof value === 'string' && /^0x(?:[\da-fA-F]{2})+$/.test(value);
const quantity = value => typeof value === 'string' && /^0x(?:0|[1-9a-f][\da-f]*)$/i.test(value);
const equal = (a, b) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
const blocked = status => ({ status, sent: [] });

function uint(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return false;
  return ['number', 'string', 'bigint'].includes(typeof value) && /^(0|[1-9]\d{0,77})$/.test(String(value));
}

function metadata(input) {
  const { chainId, treasury, hub, account, mode, gasMode, data, nonce, gasAdvance,
    gasCostNative, tokens, paths, totalByToken } = input ?? {};
  if (!Number.isSafeInteger(chainId) || chainId <= 0 ||
      ![treasury, hub, account].every(a => address(a) && BigInt(a) !== 0n) || equal(treasury, account) ||
      !['lean', 'normal'].includes(mode) || !['auto', 'manual'].includes(gasMode) ||
      !bytes(data) || !uint(nonce) || !uint(gasAdvance) || !uint(gasCostNative) || BigInt(gasCostNative) === 0n ||
      !Array.isArray(tokens) || !tokens.length || !Array.isArray(paths) || !paths.length ||
      ![...paths].every(hash) || ![...tokens].every(t => address(t) && uint(totalByToken?.[t]) && BigInt(totalByToken[t]) > 0n)) {
    return null;
  }
  return {
    chainId, treasury, hub, account, mode, gasMode, data, nonce: String(nonce),
    gasAdvance: String(gasAdvance), gasCostNative: String(gasCostNative),
    tokens: [...tokens], paths: [...paths], totalByToken: Object.fromEntries(tokens.map(t => [t, String(totalByToken[t])])),
  };
}

function budget(previous, at, sent, { dailyLimit, dailyGasLimitWei, minIntervalMs }) {
  if (!Number.isSafeInteger(at) || at < 0) return { status: 'invalid_record' };
  if (previous != null && (!Number.isSafeInteger(previous.at) || previous.at < 0 ||
      !Number.isSafeInteger(previous.count) || previous.count < 1 || !uint(previous.wei) ||
      !address(previous.account) || !uint(previous.nonce))) return { status: 'invalid_record' };
  if (previous && at - previous.at < Number(minIntervalMs ?? 0)) return { status: 'interval' };
  const sameDay = previous && Math.floor(previous.at / DAY) === Math.floor(at / DAY);
  const count = (sameDay ? previous.count : 0) + 1;
  const gas = (sameDay ? BigInt(previous.wei) : 0n) + BigInt(sent.gasCostNative);
  if ((dailyLimit != null && count > Number(dailyLimit)) ||
      (dailyGasLimitWei != null && gas > BigInt(dailyGasLimitWei))) return { status: 'daily_limit' };
  if (previous && equal(previous.account, sent.account) && BigInt(previous.nonce) >= BigInt(sent.nonce)) {
    return { status: 'nonce_mismatch' };
  }
  return { usage: { at, count, wei: String(gas), account: sent.account, nonce: sent.nonce } };
}

async function checkReceipt(sent, rpc, verify) {
  const { chainId, tx, tokens, hub, account } = sent;
  const alert = event => ({ event, tx, chainId, tokens });
  const review = alert('sweep_review');
  const id = await rpc('eth_chainId', []);
  if (!quantity(id) || BigInt(id) !== BigInt(chainId)) return review;
  const receipt = await rpc('eth_getTransactionReceipt', [tx]);
  if (receipt == null) return null;
  const { blockNumber, blockHash, logs, status } = receipt;
  if (!equal(receipt.transactionHash, tx) || !equal(receipt.from, account) || !equal(receipt.to, hub) ||
      !quantity(blockNumber) || BigInt(blockNumber) === 0n || !hash(blockHash) ||
      !['0x0', '0x1'].includes(status) || !Array.isArray(logs) ||
      logs.some(log => !log || log.removed || (log.transactionHash != null && !equal(log.transactionHash, tx)) ||
        (log.blockHash != null && !equal(log.blockHash, blockHash)))) return review;
  const head = await rpc('eth_getBlockByNumber', ['finalized', false]);
  if (!quantity(head?.number) || BigInt(head.number) < BigInt(blockNumber)) return null;
  if (!hash(head.hash) || (BigInt(head.number) === BigInt(blockNumber) && !equal(head.hash, blockHash))) return review;
  const block = await rpc('eth_getBlockByNumber', [blockNumber, false]);
  if (!equal(block?.number, blockNumber) || !equal(block?.hash, blockHash)) return review;
  if (block.transactions != null && (!Array.isArray(block.transactions) ||
      !block.transactions.some(value => equal(value, tx)))) return review;
  if (status === '0x0') return alert('sweep_failed');
  const result = await verify(sent, receipt);
  if (result == null) return null;
  if (result.tx !== tx || result.chainId !== chainId) return review;
  if (result.event === 'sweep_confirmed') return result;
  return result.event === 'sweep_empty' ? alert('sweep_empty') : review;
}

export function createMerchantDispatch({ storage, now = Date.now }) {
  const pending = chainId => storage.get(PENDING + chainId);
  const list = async () => [...(await storage.list({ prefix: PENDING })).values()];

  async function submit({ sent: input, sign, broadcast, dailyLimit, dailyGasLimitWei, minIntervalMs }) {
    const sent = metadata(input);
    if (!sent || typeof sign !== 'function' || typeof broadcast !== 'function') return blocked('invalid_record');
    if ([dailyLimit, minIntervalMs].some(v => v != null && (!uint(v) || !Number.isSafeInteger(Number(v)))) ||
        (dailyGasLimitWei != null && !uint(dailyGasLimitWei))) return blocked('invalid_limits');
    const limits = { dailyLimit, dailyGasLimitWei, minIntervalMs };
    const key = PENDING + sent.chainId;
    const usageKey = USAGE + sent.chainId;
    const leaseKey = LEASE + sent.chainId;
    const id = crypto.randomUUID();
    const reservation = await storage.transaction(async store => {
      if (await store.get(key) != null) return blocked('pending_tx');
      const at = now();
      if ((await store.get(leaseKey))?.expires > at) return blocked('busy');
      const previous = await store.get(usageKey);
      const { status } = budget(previous, at, sent, limits);
      if (status) return blocked(status);
      await store.put(leaseKey, { id, expires: at + PREPARE_MS });
      return { previous };
    });
    if (reservation.status) return reservation;

    let raw;
    try {
      raw = await sign();
    } catch {
      raw = null;
    }
    const tx = bytes(raw) ? keccak256(raw) : null;
    const registered = await storage.transaction(async store => {
      const lease = await store.get(leaseKey);
      if (lease?.id !== id) return blocked('busy');
      await store.delete(leaseKey);
      if (!tx) return blocked('signing');
      const at = now();
      if (lease.expires <= at || await store.get(key) != null) return blocked('busy');
      const { usage, status } = budget(reservation.previous, at, sent, limits);
      if (status) return blocked(status);
      const record = { ...sent, tx, at, status: 'registered' };
      await store.put(key, record);
      await store.put(usageKey, usage);
      return record;
    });
    if (!registered.tx) return registered;

    let status = 'submission_unknown';
    try {
      await storage.sync?.();
      if (equal(await broadcast(raw), tx)) status = 'submitted';
    } catch {
      status = 'submission_unknown';
    }
    const record = { ...registered, status };
    try {
      await storage.transaction(async store => {
        const current = await store.get(key);
        if (current?.tx === tx && current.status === 'registered') await store.put(key, record);
      });
    } catch {
      return { ...blocked('submission_unknown'), hash: tx };
    }
    return status === 'submitted' ? { status: 'swept', sent: [record] } : { ...blocked(status), hash: tx };
  }

  async function reconcile({ sent, rpc, verify }) {
    const original = await pending(sent.chainId);
    if (!original || original.tx !== sent.tx) return null;
    let result;
    try {
      result = await checkReceipt(original, rpc, verify);
    } catch {
      result = null;
    }
    const { chainId, tx } = original;
    if (!result && now() - original.at >= DAY) result = { event: 'sweep_unconfirmed', tx, chainId };
    if (!result) return null;

    const key = PENDING + chainId;
    return storage.transaction(async store => {
      const current = await store.get(key);
      if (current?.tx !== tx || current.status === result.event) return null;
      if (result.event === 'sweep_confirmed') {
        await store.delete(key);
      } else {
        if (ALERTS.indexOf(current.status) >= ALERTS.indexOf(result.event)) return null;
        await store.put(key, { ...current, status: result.event });
      }
      return result;
    });
  }

  return { pending, list, submit, reconcile };
}
