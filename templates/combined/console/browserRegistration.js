import { bytesToHex, isAddress } from 'viem';
import { subscribeEnv } from './consoleEnvironment.jsx';
import { activeServices } from './consoleEnvironment.jsx';
import { channelCommand, channelMessage, scopeKey } from '../src/sweepProtocol.js';

const storageKey = 'collect.sweep.enrollment.v2';
const changed = 'collect:sweep-enrollment';
const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
const confirmed = new Map();
const idFor = (base, address) => base + '/' + address.toLowerCase();

async function browserKey(id, create = false) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('collect-sweep-devices', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('devices');
    request.onblocked = request.onerror = () => reject(Error('device'));
    request.onsuccess = () => resolve(request.result);
  });
  try {
    const read = () => new Promise((resolve, reject) => {
      const tx = db.transaction('devices', 'readonly');
      const req = tx.objectStore('devices').get(id);
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(Error('device'));
    });
    const existing = await read();
    if (existing || !create) return existing;
    const keys = await crypto.subtle.generateKey(algorithm, false, ['sign', 'verify']);
    const device = bytesToHex(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)));
    await new Promise((resolve, reject) => {
      const tx = db.transaction('devices', 'readwrite');
      const store = tx.objectStore('devices');
      const check = store.get(id);
      check.onsuccess = () => {
        if (!check.result) store.add({ device, key: keys.privateKey }, id);
      };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(Error('device'));
    });
    return await read();
  } finally {
    db.close();
  }
}

export async function deviceFor(base, address, create = true) {
  try {
    const entry = await browserKey(idFor(base, address), create);
    if (create) {
      if (!entry?.key || !localStorage) throw Error('device');
    }
    return entry?.device || '';
  } catch {
    if (!create) return '';
    throw Error('device');
  }
}

function currentGrant() {
  try {
    const grant = JSON.parse(localStorage.getItem(storageKey));
    if (grant?.base && grant.base === activeServices().executor && Array.isArray(grant.scopes)) return grant;
  } catch {}
  return null;
}

export function subscribeRegistration(listener) {
  const unsubscribe = subscribeEnv(listener);
  window.addEventListener('storage', listener);
  window.addEventListener(changed, listener);
  return () => {
    unsubscribe();
    window.removeEventListener('storage', listener);
    window.removeEventListener(changed, listener);
  };
}

export function registrationSnapshot() {
  return JSON.stringify(currentGrant());
}

export function rememberGrant(base, address, report) {
  if (base !== activeServices().executor) return;
  const { version, mode, policy } = report;
  const grant = mode !== 'paused' && policy?.device ? {
    base, version, mode, address, device: policy.device, treasury: policy.treasury.toLowerCase(),
    scopes: policy.scopes.map(scopeKey),
  } : null;
  try {
    localStorage.setItem(storageKey, JSON.stringify(grant));
    window.dispatchEvent(new Event(changed));
  } catch {
    return !grant;
  }
  return true;
}

export function registrationEligibility({ chainId, treasury, token }) {
  const grant = currentGrant();
  if (!grant) return 'inactive';
  if (!isAddress(treasury) || !isAddress(token) || treasury.toLowerCase() !== grant.treasury ||
    !grant.scopes.includes(scopeKey({ chainId, token }))) return 'outside';
  return grant.stale ? 'stale' : 'eligible';
}

export async function registerChannel({ chainId, treasury, token, path, signal }) {
  const eligibility = registrationEligibility({ chainId, treasury, token });
  if (eligibility !== 'eligible') return eligibility;
  const grant = currentGrant();
  if (!grant) return 'inactive';
  const { base, address, version, device } = grant;
  const id = [base, version, chainId, token, path].join('/');
  if (confirmed.get(id) > Date.now()) return 'registered';
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timeout = setTimeout(cancel, 15000);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (new URL(base).origin !== base || !base.startsWith('https://')) return 'inactive';
    const local = await browserKey(idFor(base, address));
    if (!local?.key || local.device !== device) return 'stale';
    const data = channelCommand({ chainId, treasury, token, path, version, at: Date.now() });
    const signature = bytesToHex(new Uint8Array(await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' }, local.key, channelMessage(base, data)
    )));
    if (signal?.aborted || currentGrant()?.version !== version) return 'inactive';
    const response = await fetch(base + '/api/v2/sweep-channel', {
      method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'strict-origin',
      headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
      body: JSON.stringify({ data, signature }),
    });
    const reply = await response.json();
    if (currentGrant()?.version !== version) return 'inactive';
    if (response.ok && reply?.result === 'registered' && reply.version === version && reply.path === data.path) {
      if (confirmed.size >= 500) confirmed.delete(confirmed.keys().next().value);
      confirmed.set(id, Date.now() + 60000);
      return 'registered';
    }
    if (reply?.error === 'full') return 'full';
    if (['stale', 'denied', 'manager'].includes(reply?.error)) {
      localStorage.setItem(storageKey, JSON.stringify({ ...grant, stale: true }));
      window.dispatchEvent(new Event(changed));
      return 'stale';
    }
    return 'failed';
  } catch {
    return 'failed';
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
  }
}
