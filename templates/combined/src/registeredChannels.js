import { hexToBytes } from 'viem';
import { channelCommand, channelMessage, MAX_CHANNELS, scopeKey } from './sweepProtocol.js';

const slot = (treasury, scope) => 'channels:v2:' + treasury.toLowerCase() + ':' + scopeKey(scope);
const denied = (error = 'stale', status = 409) => Response.json({ error }, { status });

export async function deviceKey(device) {
  return crypto.subtle.importKey('raw', hexToBytes(device), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
}

export async function registered(storage, plan) {
  if (!plan) return {};
  const paths = await storage.get(plan.scopes.map(scope => slot(plan.treasury, scope)));
  return Object.fromEntries(plan.scopes.map(scope => [scopeKey(scope), paths.get(slot(plan.treasury, scope)) ?? []]));
}

export async function register(request, state, storage, stateKey) {
  const { policy, version, mode } = state;
  if (!policy?.device || mode === 'paused') return denied();
  let data;
  try {
    const body = await request.json();
    data = channelCommand(body.data);
    if (version !== data.version || Math.abs(Date.now() - data.at) > 300000 ||
      policy.treasury.toLowerCase() !== data.treasury ||
      !policy.scopes.some(scope => scopeKey(scope) === scopeKey(data))) return denied();
    const origin = new URL(request.url).origin;
    if (typeof body.signature !== 'string' || !/^0x[0-9a-f]{128}$/.test(body.signature) ||
      !await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await deviceKey(policy.device),
        hexToBytes(body.signature), channelMessage(origin, data))) return denied('denied', 403);
  } catch {
    return denied('denied', 403);
  }
  // Append only, idempotent even with concurrent tabs or a replay. A settings update
  // revokes old signatures without invalidating unrelated concurrent registrations.
  const name = slot(data.treasury, data);
  const result = await storage.transaction(async store => {
    const current = await store.get(stateKey);
    if (current?.version !== version || current.mode === 'paused') return 'stale';
    const paths = await store.get(name) ?? [];
    if (paths.includes(data.path)) return 'registered';
    if (paths.length >= MAX_CHANNELS) return 'full';
    await store.put(name, [...paths, data.path]);
    return 'registered';
  });
  return result === 'registered' ? Response.json({ result, path: data.path, version }) : denied(result);
}
