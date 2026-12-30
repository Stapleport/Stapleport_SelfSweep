# Check the Collect ABI against recorded local runs

The two experiments here used the Collect Hub on a fresh Hardhat 2.28.0 in-memory chain for each run. Both used chain ID 31337, the Cancun hard fork, a mock ERC-20 with 18 decimals and mock liquidity. There was no network fork. All addresses are test fixtures. Never send funds to them.

Use Node.js 24. Run `npm ci --ignore-scripts` in [`examples/order-sweep`](../README.md). Stay in that directory for the commands below. The shortcut `npm run test:abi` runs both.

```sh
node abi/replay.mjs
node --test abi/replay.test.mjs
```

Both commands run offline. They require only Node and ethers v6. They decode saved contract responses and check the consistency of the recorded evidence. They cannot prove its origin or rerun the Hub implementation, which is outside this repository.

## What to look for

- **[Two treasuries](two-treasuries.json)** use the same channel text, `shared-order`. The payer transfers 49 tokens to T's address and 7 to X's. The executor calls `collectLean(X, token, [path], 0, 0, 0)`. Only X receives 7. The 49 at T's order address remain there.
- **[Two orders](two-orders.json)** use `order-A` and `order-B` under treasury T. After B pays 49 and A pays 30, a single sweep clears both balances. Gross receipts are 30 and 49. A then pays 19. The next sweep brings T's net total to 98.
- **The executor** receives no tokens. Its native balance falls by the sum of the recorded sweep costs. Neither treasury submits a transaction. The two order addresses start without code or native currency. Each gains code when first swept.

The program hashes the exact UTF-8 channel text with Keccak-256. It checks calldata against the [public ABI](https://github.com/Stapleport/Stapleport_SelfSweep/blob/main/examples/bsc-usdt/collect.json) and checks the zero-advance call and receipt against the [Lean interface](https://github.com/Stapleport/Stapleport_SelfSweep/blob/main/examples/bsc-usdt/lean.mjs).

## Reading a trace

Each file starts with two `getwalletadd` calls. The first step is a baseline. Each later step pairs one transaction with reads at its receipt block. The files retain calldata, return data and only the relevant ERC-20 `Transfer` and Hub `LeanCollect` logs. They omit signatures and contract code.

| Field | Order or meaning |
| --- | --- |
| `reads` | Raw `gettokensreceiveds` inputs and results, one call per treasury involved in the scenario |
| `balances` | ERC-20 balances of the first wallet, second wallet, T, X and executor, in base units |
| `native` | Native balances of the first wallet, second wallet and executor, in wei |
| `nonces` | Transaction counts for T, X and executor |
| `hasCode` | Whether each order wallet had nonempty code at that block |

The checker reconciles each return tuple with the payments, transfers and token balances. For these fresh channels the baseline is zero. In general, compute the paid amount as current balance plus gross swept to date minus the cumulative baseline recorded before checkout. Confirmation depth, deadlines, reorgs and delivery decisions are outside these runs.

## Repeat the address checks on a local Hub

[The recorded summary](addresses.json) comes from a fresh run of the 10,000-address experiment at block 21. The local deployment determines the addresses and digests. A different deployment can produce different hashes while passing the same checks. The offline tests exercise the reader with two saved pairs. They do not recompute the full summary.

If you already have a version 1 Hub on an in-process test chain, pass your EIP-1193 provider and local Hub address to [addresses.mjs](addresses.mjs). The functions accept no endpoint, request only reads and check for chain ID 31337. They use the test treasuries ending in `dead` and `0001`.

```js
import { checkAddresses, checkReverse } from './abi/addresses.mjs'

const report = await checkAddresses(provider, hub, 10_000)
const reverse = await checkReverse(secondProvider, report)
console.log(report, reverse)
```

For an independent check, use a second fresh chain with the same deployment at the same height. You can pass the first provider again for a same-chain check. Start with a count of 2 for a quick test.

The first pass reads `demo-invoice-1001` through `demo-invoice-11000` at a pinned block, repeats the queries and changes only the treasury. It requires unique nonzero addresses, exact retry matches and disjoint sets. The reverse pass queries the first treasury in descending order and checks each address with `eth_getCode`. Each digest uses SHA-256 over lowercase addresses in ascending invoice order, joined by a single newline with no trailing newline. This measures address derivation and code presence. The largest sweep in these experiments contains two paths.
