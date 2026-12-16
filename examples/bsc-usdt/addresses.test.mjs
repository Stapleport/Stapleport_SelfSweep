import { test } from 'node:test';
import assert from 'node:assert/strict';
import { experiment } from './addresses.mjs';
import { zeroAddress } from 'viem';

function mock(options = {}) {
  const ids = new Map();
  return {
    getChainId: () => options.chain ?? 56,
    getBlock: ({ blockTag }) => ({ number: 100n, hash: !blockTag && options.reorg ? 'changed' : 'fixed' }),
    readContract({ functionName, blockNumber, args }) {
      assert.equal(blockNumber, 100n);
      if (functionName === 'Stapleport_version') return options.version ?? 1n;
      assert.equal(functionName, 'getwalletadd');
      const key = options.ignoreOwner ? args[1] : options.ignorePath ? args[0] : args.join('/');
      if (!ids.has(key)) ids.set(key, ids.size + 1);
      return options.zero ? zeroAddress : '0x' + String(ids.get(key)).padStart(40, '0');
    },
  };
}

test('same invoice, new channel, other merchant', async () => {
  assert.deepEqual(await experiment(mock()), {
    block: '100', refreshMatches: true, newChannelDiffers: true, otherTreasuryDiffers: true,
  });
});
for (const options of [{ chain: 1 }, { version: 2n }, { reorg: true }, { zero: true }, { ignorePath: true }, { ignoreOwner: true }]) {
  test('reject ' + JSON.stringify(options, (_, v) => typeof v === 'bigint' ? String(v) : v),
    async () => assert.rejects(experiment(mock(options))));
}
