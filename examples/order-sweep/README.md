# 10,000 orders, 10,000 addresses, one sweep key

[中文说明](README.zh-CN.md)

**Try it in your browser.** Download [playground.html](playground.html) and open it locally. Replay the two recorded scenarios, then change whole-token amounts in a separate simulation. The page makes no network requests.

Can the signer who sweeps an order change where its payment goes? Give two stores the same order ID. Send 49 test tokens to the address for treasury T and 7 to the address for treasury X. A sweep for X transfers only 7. All 49 stay at T’s order address. Changing the treasury selects a different source address.

## Run both tests

Use Node.js 24. Change into `examples/order-sweep` before installing dependencies. Skip the first line if you are already there.

```sh
cd examples/order-sweep
npm ci --ignore-scripts
npm test
```

After installation the tests run offline. You need no wallet, private key, RPC server or test funds. Never send funds to an example address.

| Run separately | What the command does |
| --- | --- |
| `npm run test:lab` | The [teaching lab](LAB.md) compiles [a small CREATE2 factory and order wallet](OrderSweepLab.sol). [lab.mjs](lab.mjs) derives 10,000 addresses and executes two payment scenarios on in-memory EVMs. |
| `npm run test:abi` | The [Collect ABI replay](abi/README.md) runs [replay.mjs](abi/replay.mjs) and [four tests](abi/replay.test.mjs). It checks calls, responses, balances, gas costs and receipts from [two treasuries](abi/two-treasuries.json) and [two orders](abi/two-orders.json). |

Both experiments use mock ERC-20 tokens on local chain ID 31337. The figure 10,000 counts order IDs in an address derivation test. The largest sweep covers two orders. One online signer triggers both sweeps in the two-order scenario. The payer and deployer use separate keys. The treasury never signs a sweep.

## Two empty addresses, one unpaid order

A and B each owe 49. B pays in full before A finishes. Both addresses are empty after the first sweep. Only B qualifies for delivery at that point.

| Step | A balance | A paid | B balance | B paid | Treasury received |
| --- | ---: | ---: | ---: | ---: | ---: |
| B pays 49 | 0 | 0 | 49 | 49 | 0 |
| A pays 30 | 30 | 30 | 49 | 49 | 0 |
| Sweep both | 0 | 30 | 0 | 49 | 79 |
| A adds 19 | 19 | 49 | 0 | 49 | 79 |
| Sweep A again | 0 | 49 | 0 | 49 | 98 |

Record the cumulative amount received before showing a payment address. At one confirmed block, add the current balance and gross amount swept to date, then subtract that starting value. Combining 30 from before the sweep with 30 from after it would incorrectly count 60. Here both starting values are zero and the signer pays gas separately.

## What you can reproduce

The teaching code compiles and runs a separate, simplified implementation. The actual Collect Hub uses a different address derivation scheme and transfer route. Use the Hub’s own public interface for its addresses.

The ABI data came from a local deployment of the actual Collect Hub with a mock token. Offline replay checks the records for consistency. It cannot establish their origin or rerun that deployment. The [address summary](abi/addresses.json) contains samples and digests. The offline reader tests use two pairs. Developers with a compatible local Hub can [repeat the full address checks](abi/addresses.mjs).

These scenarios cover the given contract logic and previously issued payment addresses. Merchants still need to protect checkout, verify network and token, wait for confirmation and avoid duplicate fulfillment. Contract upgrades, unusual token behavior and production fees fall outside these tests.
