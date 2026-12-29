import { isAddress, keccak256, zeroAddress } from 'viem';
import { prepareBackup, readBackup } from './executorBackup.js';
import { deviceFor, rememberGrant } from './browserRegistration.js';
import { contact, failure } from './consoleClient.js';
import { consoleNetworks, uuid } from '../src/consoleProtocol.js';
import { cleanPlan, hex32, MAX_CHANNELS, planCommand, planMessage, scopeKey } from '../src/sweepProtocol.js';

export { deviceFor } from './browserRegistration.js';

const amount = v => v === null || (typeof v === 'string' && /^\d{1,78}$/.test(v));

function validateNetworks(networks, expected) {
  if (!Array.isArray(networks) || networks.length !== expected.size) throw failure('service');
  for (const row of networks) {
    if (!expected.delete(row?.chainId) || !Object.hasOwn(consoleNetworks, row.chainId) ||
      !amount(row.gasWei) || !amount(row.gasPriceWei) ||
      (row.authorized !== null && typeof row.authorized !== 'boolean')) throw failure('service');
  }
}

export async function readPublicStatus(base, signal) {
  const { executor, networks, mode } = await contact(base + '/api/v2/sweep-public', signal);
  if (!['paused', 'live', 'dry'].includes(mode) || (executor !== null &&
      (typeof executor !== 'string' || !isAddress(executor) || executor === zeroAddress)) ||
      !Array.isArray(networks) || !networks.length || networks.length > Object.keys(consoleNetworks).length ||
      networks.some(row => !Number.isSafeInteger(row?.chainId))) throw failure('service');
  validateNetworks(networks, new Set(networks.map(row => row.chainId)));
  return { executor, networks, mode };
}

function readReport(raw, command) {
  const { version, executor, keyState, mode, networks } = raw;
  if (!uuid(version) || !['paused', 'dry', 'live'].includes(mode) ||
    !['missing', 'invalid', 'manager', 'ready'].includes(keyState) ||
    (keyState === 'ready' ? typeof executor !== 'string' || !isAddress(executor) || executor === zeroAddress : executor !== null)) {
    throw failure('service');
  }
  let policy = null;
  if (raw.policy !== null) {
    try { policy = cleanPlan(raw.policy); } catch { throw failure('service'); }
  }
  if (mode !== 'paused' && (!policy || !executor || policy.treasury.toLowerCase() === executor.toLowerCase())) {
    throw failure('service');
  }
  if ((command.action === 'pause' && mode !== 'paused') ||
    (command.policy && (mode !== (command.action === 'enable' ? 'live' : 'dry') ||
      executor !== command.executor || JSON.stringify(policy) !== JSON.stringify(command.policy)))) throw failure('unknown');

  const expected = new Set(policy ? policy.scopes.map(scope => scope.chainId) : [command.chainId ?? 78756]);
  validateNetworks(networks, expected);
  const last = {};
  const counts = {};
  for (const scope of policy?.scopes ?? []) {
    const id = scopeKey(scope);
    const count = raw.counts?.[id];
    if (!Number.isInteger(count) || count < 0 || count > MAX_CHANNELS) throw failure('service');
    counts[id] = count;
    const result = raw.last?.[id];
    if (result == null) continue;
    const { at, status, tx } = result;
    if (!Number.isSafeInteger(at) || typeof status !== 'string' || !status ||
      (tx !== null && (typeof tx !== 'string' || !/^0x[0-9a-f]{64}$/i.test(tx)))) throw failure('service');
    last[id] = { at, status, tx };
  }
  const { walletSource, hasBackup } = raw;
  if (walletSource === 'generated' && (!executor || typeof hasBackup !== 'boolean')) throw failure('service');
  return { version, executor, keyState, mode, networks, policy, last, counts, walletSource, hasBackup };
}

export async function readPublicReport({ base, chainId, signal, address, previous }) {
  if (!Number.isSafeInteger(chainId) || !Object.hasOwn(consoleNetworks, chainId)) throw failure('service');
  const raw = await contact(base + '/api/v2/sweep-status/' + chainId, signal);
  signal?.throwIfAborted();
  if (raw.error) throw failure('publicReport');
  const report = readReport(raw, { action: 'status', chainId });
  const { policy } = report;
  if (!policy) return report;
  if (policy.device || (raw.deviceHash !== '' && !hex32(raw.deviceHash))) throw failure('service');
  const manualCounts = {};
  for (const scope of policy.scopes) {
    const id = scopeKey(scope);
    const count = raw.manualCounts?.[id];
    if (scope.orders || !Number.isInteger(count) || count < 0 || count > MAX_CHANNELS) throw failure('service');
    manualCounts[id] = count;
  }
  report.manualCounts = manualCounts;
  report.deviceHash = raw.deviceHash;
  if (previous?.version === report.version && previous.policy && !previous.restricted) {
    report.policy = previous.policy;
  } else {
    const local = address && raw.deviceHash && await deviceFor(base, address, false);
    if (local && keccak256(local) === raw.deviceHash) policy.device = local;
    report.restricted = Object.values(manualCounts).some(Boolean) || (!!raw.deviceHash && !policy.device);
  }
  return report;
}

export async function requestV2({ base, address, signMessageAsync, signal, password, ...input }) {
  let origin;
  try { origin = new URL(base).origin; } catch { throw failure('service'); }
  if (!origin.startsWith('https://') || origin !== base) throw failure('service');
  const endpoint = origin + '/api/v2/sweep-admin';
  const { backupKey, salt, keyHash } = input.action === 'createBackup' ? await prepareBackup(password) : {};
  const challenge = await contact(endpoint, signal);
  if (!uuid(challenge.nonce)) throw failure(challenge.error || 'service');
  let data;
  try { data = planCommand({ ...input, salt, keyHash, nonce: challenge.nonce }); } catch (error) { throw failure(error.message); }
  signal?.throwIfAborted();
  let signature;
  try {
    signature = await signMessageAsync({ account: address, message: planMessage(origin, data) });
  } catch {
    throw failure('sign');
  }
  const result = await contact(endpoint, signal, { data, signature, backupKey });
  signal?.throwIfAborted();
  if (result.error) throw failure(result.error);
  if (data.action === 'createBackup' || data.action === 'downloadBackup') {
    return { backup: readBackup(result.backup, data.executor, salt) };
  }
  const report = readReport(result, data);
  report.storageUnavailable = rememberGrant(base, address, report) === false;
  return report;
}
