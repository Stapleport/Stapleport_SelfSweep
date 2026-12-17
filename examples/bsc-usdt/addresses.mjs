// Public demonstration inputs only. Never pay any address from this experiment.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createPublicClient, http, isAddress, keccak256, stringToBytes, zeroAddress } from 'viem';
import config from './collect.json' with { type: 'json' };

export async function experiment(client) {
  assert.equal(await client.getChainId(), 56, 'Expected BNB Smart Chain');
  const block = await client.getBlock({ blockTag: 'finalized' });
  assert.ok(block.hash && typeof block.number === 'bigint', 'Missing finalized block');
  const read = (functionName, args = []) => client.readContract({
    address: config.hub, abi: config.abi, blockNumber: block.number, functionName, args,
  });
  assert.equal(await read('Stapleport_version'), 1n, 'Unknown deployment version');
  const treasury = '0x000000000000000000000000000000000000dEaD';
  const other = '0x0000000000000000000000000000000000000001';
  const wallet = (owner, channel) => read('getwalletadd', [owner, keccak256(stringToBytes(channel))]);
  const [first, refresh, next, changedOwner] = await Promise.all([
    wallet(treasury, 'demo-invoice-1001'), wallet(treasury, 'demo-invoice-1001'),
    wallet(treasury, 'demo-invoice-1002'), wallet(other, 'demo-invoice-1001'),
  ]);
  assert.equal((await client.getBlock({ blockNumber: block.number })).hash, block.hash, 'Block changed');
  for (const w of [first, refresh, next, changedOwner]) {
    assert.ok(isAddress(w) && w.toLowerCase() !== zeroAddress, 'Invalid result');
  }
  const checks = {
    refreshMatches: first.toLowerCase() === refresh.toLowerCase(),
    newChannelDiffers: first.toLowerCase() !== next.toLowerCase(),
    otherTreasuryDiffers: first.toLowerCase() !== changedOwner.toLowerCase(),
  };
  assert.ok(Object.values(checks).every(Boolean), 'Unexpected wallet mapping');
  return { block: String(block.number), ...checks };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const rpc = new URL(process.env.RPC_URL || 'https://bsc-dataseed.bnbchain.org');
    assert.ok(rpc.protocol === 'https:' && !rpc.username && !rpc.password);
    const client = createPublicClient({
      ccipRead: false, transport: http(rpc.href, { retryCount: 0, timeout: 12000, fetchOptions: { redirect: 'error' } }),
    });
    console.log(await experiment(client));
  } catch {
    console.error('No result. Check BSC 56, HTTPS RPC, finalized block support and hub version.');
    process.exitCode = 1;
  }
}
