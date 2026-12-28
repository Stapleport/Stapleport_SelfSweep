import { encrypt } from 'ox/Keystore';
import { keccak256 } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { BACKUP_ROUNDS, hex32 } from './sweepProtocol.js';

// The signing record is private to the Durable Object. Reports and exports
// must never include it, even for an authenticated manager.
const signingSlot = 'collect:executor:signer';
const backupSlot = 'collect:executor:backup';

export async function loadWallet(env, stateSlot) {
  if (env.SWEEP_PRIVATE_KEY) return 'external';
  if (!env.ADMIN_ADDRESS) return 'missing';
  const record = await env.scheduleStorage.transaction(async store => {
    const saved = await store.get(signingSlot);
    if (saved) return saved;
    // Never replace a missing key on an existing installation.
    const state = await store.get(stateSlot);
    if (state || await store.get(backupSlot)) return null;
    const privateKey = generatePrivateKey();
    if (privateKeyToAccount(privateKey).address.toLowerCase() === env.ADMIN_ADDRESS) throw Error('wallet');
    const created = { manager: env.ADMIN_ADDRESS, privateKey };
    await store.put(signingSlot, created);
    return created;
  });
  if (!record) return 'missing';
  if (record.manager !== env.ADMIN_ADDRESS) return 'locked';
  env.SWEEP_PRIVATE_KEY = record.privateKey;
  return 'generated';
}

export async function hasBackup(env) {
  return env.source === 'generated' && Boolean(await env.scheduleStorage.get(backupSlot));
}

export async function createBackup(env, command, backupKey) {
  if (env.source !== 'generated' || !hex32(backupKey) || keccak256(backupKey) !== command.keyHash) return null;
  return env.scheduleStorage.transaction(async store => {
    if (await store.get(backupSlot)) return null;
    const record = await store.get(signingSlot);
    if (record?.manager !== env.ADMIN_ADDRESS || record.privateKey !== env.SWEEP_PRIVATE_KEY) return null;
    const backup = {
      address: command.executor.slice(2).toLowerCase(),
      ...encrypt(record.privateKey, backupKey, {
        iv: crypto.getRandomValues(new Uint8Array(16)),
        kdf: 'pbkdf2',
        kdfparams: { dklen: 32, salt: command.salt.slice(2), c: BACKUP_ROUNDS, prf: 'hmac-sha256' },
      }),
    };
    await store.put(backupSlot, backup);
    return backup;
  });
}

export async function downloadBackup(env, executor) {
  if (env.source !== 'generated') return null;
  const backup = await env.scheduleStorage.get(backupSlot);
  return backup?.address === executor.slice(2).toLowerCase() ? backup : null;
}
