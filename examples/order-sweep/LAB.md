# 10,000 orders, 10,000 addresses, one sweep key

Can the wallet that triggers a sweep redirect a customer's payment? Try it with two stores, the same order path and two different treasuries. Then reconcile two orders after a sweep leaves both addresses empty.

This is an independent teaching experiment. It compiles [three small contracts](./OrderSweepLab.sol) locally and runs them on two disposable in-memory EVMs. The article's Collect measurements came from a different deployment. This lab reproduces the scenarios and accounting, with its own addresses, transfer route and gas costs. Never send real funds to these addresses.

## Run

Use Node.js 24 and npm in [`examples/order-sweep`](README.md).

```sh
npm ci --ignore-scripts
npm run test:lab
```

The initial install needs the npm registry or a populated npm cache. The test runs offline. It needs no RPC URL, local node, account, private key or environment file. A failed assertion exits with a nonzero status.

[fixture.mjs](./fixture.mjs) runs the Cancun EVM with EDR on chain ID 31337. It generates temporary signers for deployment, payment, sweeping and a replacement executor. The treasuries are addresses only. Each run uses a fresh deployer, shared across its two chains so that the factory addresses match.

## What the tests check

### Address derivation

[lab.mjs](./lab.mjs) hashes the UTF-8 strings `demo-invoice-1001` through `demo-invoice-11000` with Keccak-256. At a fixed block it queries the factory in batches, repeats each lookup and changes only the treasury. It checks that the 10,000 addresses are nonzero and unique, every retry matches and the second treasury's address set is disjoint. It queries the second chain in reverse order, checks all results against ethers' `getCreate2Address` and reads the code at every original address. All 10,000 are empty. This measures address derivation only. The largest sweep below covers two orders.

The lab uses `keccak256(abi.encode(treasury, path))` as the salt and the same `OrderWallet` creation code for every order. The [Collect deployment described in the article](https://github.com/Stapleport/Stapleport_SelfSweep/blob/main/examples/bsc-usdt/CREATE2.md) hashes a packed treasury and path for its salt. Its initialization code also includes the proxy target, treasury and path. Use the deployment's own public interface to obtain its addresses.

### Who receives the tokens?

A payer transfers 49 LAB to the address for treasury T and 7 LAB to the address for treasury X. Both addresses have empty code. Sweeping with X selects the second address and sends only 7 to X. Supplying the executor's own address selects a third, empty address. The original 49 stay in place.

Anyone can trigger this lab's factory. It derives the source from the same treasury it passes to the wallet as the destination. Only the factory can call the wallet's transfer function. A different executor can sweep the original 49 to T. A duplicate path and a repeated sweep leave the total at 49.

### Two orders at 49 LAB each

On the second chain, the payer sends the full amount for B before completing A. Each row below is asserted against contract state at the transaction's block. LAB is an 18-decimal test ERC-20. The test uses integers in the smallest token unit.

| Step | A balance | A paid | B balance | B paid | T received |
| --- | ---: | ---: | ---: | ---: | ---: |
| B pays 49 | 0 | 0 | 49 | 49 | 0 |
| A pays 30 | 30 | 30 | 49 | 49 | 0 |
| Sweep A and B | 0 | 30 | 0 | 49 | 79 |
| A adds 19 | 19 | 49 | 0 | 49 | 79 |
| Sweep A | 0 | 49 | 0 | 49 | 98 |

```text
paid = current balance + cumulative gross swept − gross received before checkout
```

Both starting values are zero. Mixing A's pre-sweep balance with its post-sweep total gives a false 60. Reading both values at either block gives 30. After the final top-up, a historical read at the first sweep block still shows that only B had paid in full by that point.

The first sweep deploys both wallets via CREATE2. A direct transfer request from the executor fails while the 19 is available. The second sweep reuses A's code. The order addresses hold zero native currency throughout. One executor pays both network fees and receives zero LAB. T receives 98 LAB and sends no transactions.

The lab transfers LAB directly from each wallet to its treasury. It omits fees in tokens, swaps, executor allowlists and upgrades. It does not implement checkout, finality, fulfillment or production token support.
