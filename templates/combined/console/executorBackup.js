import { bytesToHex, keccak256 } from 'viem';
import { uuid } from '../src/consoleProtocol.js';
import { BACKUP_ROUNDS } from '../src/sweepProtocol.js';
import { failure } from './consoleClient.js';

// Web3 Secret Storage v3. Only the derived encryption key travels to the
// user's Worker over HTTPS. Bind its hash to the one-time signed command.
export async function prepareBackup(password) {
  if (!password || password.trim().length < 12 || !globalThis.crypto?.subtle) throw failure('password');
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const bytes = new TextEncoder().encode(password);
  try {
    const material = await crypto.subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({
      name: 'PBKDF2', hash: 'SHA-256', salt, iterations: BACKUP_ROUNDS,
    }, material, 256);
    const backupKey = bytesToHex(new Uint8Array(bits));
    new Uint8Array(bits).fill(0);
    return { backupKey, salt: bytesToHex(salt), keyHash: keccak256(backupKey) };
  } catch {
    throw failure('password');
  } finally {
    bytes.fill(0);
  }
}

// The service URL is user-supplied. Accept only the expected keystore
// fields and fixed KDF cost, never arbitrary content or a remote filename.
export function readBackup(value, executor, expectedSalt) {
  const { id, address, version, crypto: box } = value ?? {};
  const { cipher, ciphertext, cipherparams, kdf, kdfparams, mac } = box ?? {};
  const { c, dklen, prf, salt } = kdfparams ?? {};
  const iv = cipherparams?.iv;
  const hex = (v, length) => typeof v === 'string' && v.length === length && /^[0-9a-f]+$/.test(v);
  if (!uuid(id) || version !== 3 || !hex(address, 40) || '0x' + address !== executor?.toLowerCase() ||
      cipher !== 'aes-128-ctr' || !hex(iv, 32) || !hex(ciphertext, 64) || !hex(mac, 64) ||
      kdf !== 'pbkdf2' || c !== BACKUP_ROUNDS || dklen !== 32 || prf !== 'hmac-sha256' ||
      !hex(salt, 64) || (expectedSalt && '0x' + salt !== expectedSalt)) throw failure('backup');
  return { version, id, address, crypto: { cipher, ciphertext, cipherparams: { iv }, mac, kdf, kdfparams: { c, dklen, prf, salt } } };
}
