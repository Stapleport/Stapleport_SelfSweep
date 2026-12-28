// Let Wrangler provision the instance, then wake its signer without any
// credentials. DNS propagation can lag, so the first console visit or cron
// also runs the same idempotent initialization.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const output = process.env.WRANGLER_OUTPUT_FILE_PATH ||
  join(process.env.WRANGLER_OUTPUT_FILE_DIRECTORY || '.wrangler', 'wrangler-output-' + randomUUID() + '.json');
const offset = existsSync(output) ? statSync(output).size : 0;
const result = spawnSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'deploy', ...process.argv.slice(2)], {
  stdio: 'inherit', env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: output },
});
if (result.status !== 0) process.exit(result.status ?? 1);
if (process.argv.includes('--dry-run')) process.exit(0);

async function initialize() {
  const deployment = readFileSync(output).subarray(offset).toString().trim().split('\n')
    .map(line => JSON.parse(line)).findLast(row => row.type === 'deploy');
  const target = deployment?.targets?.find(url => /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\/?$/i.test(url));
  if (!target) return false;
  for (const wait of [0, 1500, 3500]) {
    await delay(wait);
    try {
      const response = await fetch(new URL('/api/health', target), {
        redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(5000),
      });
      if (response.ok && (await response.json()).executor?.protocol === 2) return true;
    } catch { /* First deployment may still be propagating. */ }
  }
  return false;
}
if (!await initialize().catch(() => false)) {
  console.warn('Signer warm-up pending. Opening the console or the next scheduled run will retry.');
}
