# One address per invoice on BSC, without a private key per address

[中文实验](./CREATE2.zh.md) · [Read the example](./addresses.mjs) · [Reconcile a split payment](./README.md)

Two customers each order a 10 USDT download. One refreshes checkout after scanning the QR code. You need two addresses for two invoices, yet the refresh must return the original one. What should the server store?

## Run a four-read experiment

From a checkout of this repository, use Node.js 24 or newer. The script reads the Stapleport Collect hub on BNB Smart Chain (56). It uses public fixtures and prints only the block number and three checks. **Never pay the demonstration addresses.** No wallet, account, hosted order or transaction is involved.

```sh
cd examples/bsc-usdt
npm ci --ignore-scripts
node addresses.mjs
node --test addresses.test.mjs shop.test.mjs
```

The default HTTPS RPC is public. Set `RPC_URL` to a trusted BSC endpoint with finalized-block support if necessary. The tests run offline after installation. On block 139735219 the three results were true. Your block number will change.

| Call | Treasury | Channel text | Comparison with call 1 |
| --- | --- | --- | --- |
| 1 · First checkout | A | demo-invoice-1001 | Reference |
| 2 · Refresh | A | demo-invoice-1001 | Same wallet |
| 3 · Second buyer | A | demo-invoice-1002 | Different wallet |
| 4 · Another merchant | B | demo-invoice-1001 | Different wallet |

The script is a test of address derivation. **None of these checks establishes payment.** Both buyers owing 10 USDT is irrelevant to the address calculation.

## What CREATE2 commits to

[EIP-1014](https://eips.ethereum.org/EIPS/eip-1014) derives the address from the deployer, a salt and the hash of the initialization code. In this deployment, the path is Keccak-256 of the exact UTF-8 channel string. The salt hashes the packed treasury address and path. The initialization code also includes the proxy target, treasury and path. A generic CREATE2 calculator with just an order number will miss those inputs.

Use the [pinned ABI and deployment](./collect.json). The example checks the chain and hub version, runs four calls against one finalized height and rechecks the block hash. The core call in viem is:

```js
const path = keccak256(stringToBytes(channel))
const wallet = await client.readContract({
  address: hub, abi, functionName: 'getwalletadd',
  args: [treasury, path], blockNumber
})
```

Prediction costs an RPC read. The first sweep may deploy the channel wallet and use more gas than a later sweep of the same channel. Reusing a channel for a standing payment link gives up automatic attribution to a specific invoice. Keep a fresh channel per invoice for a store. A separate operator can pay sweep gas while the treasury key stays offline.

## Store the binding before showing the QR code

1. Reserve one random channel per internal purchase ID in a database transaction. Enforce uniqueness across invoices. On a timeout or concurrent refresh, load the existing reservation. The predictable strings above are test fixtures.
2. Pin the chain, hub, treasury, channel, path, wallet, token, precision, positive amount in base units and deadline. For BSC USDT in this example, use the pinned token and 18 decimals. Save a verified cumulative receipt baseline and its block hash before displaying the invoice. If a later derivation differs, hold for review.
3. Read the same channel and token with `gettokensreceiveds`. A buyer pays 6, a sweep moves the 6, then the buyer pays 4. The wallet balance can be 4 while the cumulative increase is 10. Run `npm run demo` to replay this in SQLite. Verify canonical history, finality, deadline and exact gross increase. Hold late, excess or uncertain receipts for review. Reconcile the net treasury payout separately.
4. Atomically mark the invoice paid and enqueue one delivery with a unique order key. The delivery worker must also honor that key on retries. Test mode must never release a real product.

An offline treasury key cannot protect a QR code substituted by a compromised checkout. Protect the displayed address and configuration, monitor upgrade permissions and outstanding balances, and limit the operator's gas budget.

## Which part do you want to run?

Before choosing a channel policy, compare [one address per order](https://collect.stapleport.com/developers/guides/order-addresses/en/) with reuse and estimate [first and repeat sweep costs](https://collect.stapleport.com/developers/guides/sweep-costs/en/).

- [Direct contract guide](https://collect.stapleport.com/docs/contract.md) for your own invoice ledger and sweep policy. These reads do not schedule a sweep. The repository's range-based Worker will not discover arbitrary random channels on its own.
- [Hosted order API](https://collect.stapleport.com/developers/managed-api/en/) and [OpenAPI](https://collect.stapleport.com/openapi.json) for managed orders and eligible sweeps. Use the returned invoice binding and baseline. Preserve them across retries.
- [Testnet walkthrough](https://collect.stapleport.com/quickstart/en/) and [SDK and plugins](https://collect.stapleport.com/developers/guides/integrations/en/) for an existing store. Check supported networks and assets for each adapter.
