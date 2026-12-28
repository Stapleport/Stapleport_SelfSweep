# Stapleport SelfSweep

**Try EVM payments from a browser, then integrate with your own RPC.** Give each order a fresh payment address or give each account a reusable address. Read finalized amounts, sign a collection from a separate gas wallet and inspect the contract's records. Your treasury can stay offline.

[Try an order](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=order&lang=en) · [Try a fixed address](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=fixed&lang=en) · [Developer walkthrough](docs/flow.md) · [中文说明](#中文)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep)

The button deploys the browser app and its read-only gateway as **one Worker, on one origin**. No private key, API key, database, KV namespace or scheduled task is required. The default is Stapleport Testnet, chain `78756`. Opening a link cannot switch you to a mainnet.

## Try it on testnet

1. Select **Try example** for a wallet-free read. Never transfer to the example address. For a real test, enter the public address of a test treasury you control.
2. Choose **Address per order** with a fresh ID and 1 test USDSP due, or keep the same ID in **Fixed address · Records**. Save the ID exactly, including case, and the network, treasury and asset. The demo holds the invoice in this tab only.
3. Request **1 test USDSP** for the channel and confirm the destination. Refresh after finality. The [faucet](https://faucet.stapleport.com/app/?chainId=78756) has its own availability and limits. You can also pay from your test wallet.
4. Connect a separate, permitted test wallet with a little test USDSP for gas. You can request 1 test USDSP for that wallet separately. Preview **Standard** with contract storage enabled. Confirm the chain, Hub, zero transaction value, amount, fees and treasury in the plan and wallet. Keep the hash.
5. Refresh the channel and records. Check the net amount at your treasury. A second read of the same payment must not create a second credit. For a lower-cost comparison try **Lean** on a new channel and inspect the `LeanCollect` receipt.

Need two separate incoming transaction hashes and a test withdrawal? Start with [the standalone testnet procedure](docs/testnet.md). It works without SelfSweep or an API account.

## Choose a connection

| Integration | What your service uses | Who signs |
| --- | --- | --- |
| Direct RPC, default | Your node or a public EVM RPC. Derive and query through `eth_call`. [ABI, curl, JavaScript](docs/rpc.md) | Your wallet or your signer |
| Same-origin Worker | Your deployed site plus `/rpc`, `/api/v1/channel` and `/api/v1/logs`. [Request and response formats](docs/gateway.md) | Your wallet. The public Worker only reads and simulates |
| Scheduled self-hosting | A **separate private** [executor](docs/executor.md), your channel list and thresholds, and an RPC | A dedicated gas wallet. Keyless dry run by default |
| Third-party execution | Agree on supported networks, authorization, gas and settlement with the provider separately | The permitted provider |

Keep invoice state, account mapping, finalized checkpoints and credit deduplication in your system. Neither direct reads nor manual sweeps require a hosted order API. The test faucet is an optional external request. The gateway and RPC can see public addresses and queries. Do not put customer information in channel IDs.

**Standard** uses `imputationall`. With `event_switch=false`, `LongSystemLog.getUserLogs` gives contract-stored collection records by treasury over `eth_call`. One sweep can combine several payments. **Lean** uses `collectLean(..., 0, 0, 0)` with zero advance and zero protocol fee. It deliberately emits `LeanCollect` without adding a standard record. The signer pays network gas in both cases. [Accounting, gas and permissions](docs/flow.md)

## Run your own copy

Use Node.js 24 (minimum 22.19.0) and pnpm 11.24.0. The repository includes its two small [local packages](src/portable) and [registry](registry.json). No sibling checkout, registry synchronization or environment file is needed.

```sh
git clone https://github.com/Stapleport/Stapleport_SelfSweep.git
cd Stapleport_SelfSweep
pnpm install --frozen-lockfile
pnpm run dev
```

Open the URL printed by Wrangler, normally [127.0.0.1:8787](http://127.0.0.1:8787). To deploy, use the button above or the following commands in your own Cloudflare account. Pick a unique Worker name in [wrangler.jsonc](wrangler.jsonc) if that name already exists. Wrangler runs the [site build](scripts/build-site.mjs) before dev and deploy.

```sh
pnpm exec wrangler login
pnpm exec wrangler deploy --dry-run
pnpm run deploy
```

Cloudflare [Deploy button](https://developers.cloudflare.com/workers/platform/deploy-buttons/) · [Build environment](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/) · [Custom builds](https://developers.cloudflare.com/workers/wrangler/custom-builds/)

**Upgrading a scheduled installation?** The root deploy now publishes the public demo. Keep your existing automation separate. Review [private migration and dry run](docs/executor.md) and stop duplicate schedulers before enabling live execution. Never bind an execution secret to the public Worker.

## Verify the integration

| Command | Evidence |
| --- | --- |
| `pnpm test` and `pnpm run test:examples` | Offline unit tests, gateway checks, executor behavior and merchant accounting examples |
| `pnpm run test:sp` and `node scripts/rpc-example.mjs` | Live read-only SP snapshot and reproducible JSON-RPC calls |
| `pnpm run test:markets` | Read all six markets directly and check the Hub, both entry points and log address |
| `node scripts/check-markets.mjs https://YOUR-WORKER.workers.dev` | Repeat through your deployed gateway, including both data APIs |
| `pnpm run test:fork` | Local SP fork. Two deposits, repeated checks, standard and lean collections, automatic native forwarding and a separate outgoing transfer |
| `pnpm run test:fork:bsc` and `pnpm run test:fork:base` | Local BSC USDT and Base USDC forks using a simulated token balance |

Fork tests require Anvil on `PATH` or `ANVIL_BIN` and RPC access to the pinned historical state. Transactions run on temporary localhost forks. Public RPCs may throttle reads or limit historical state. You can [set a dedicated upstream](docs/gateway.md#7-自有节点与限流--bring-your-own-rpc) on your own Worker without editing the browser app. A read error is not a zero balance. See the [test procedure and limitations](docs/flow.md).

## 中文

**[一单一地址](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=order&lang=zh) · [固定地址与归集流水](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=fixed&lang=zh) · [流程与接口选型](docs/flow.md)**

先用 SP 测试链 `78756`。点击「查看示例」无需钱包。要实际测试，请换成自己控制的国库公开地址，保存通道编号，向通道申请 1 个测试 USDSP。刷新确认到账后，连接单独的执行钱包，按需领取少量测试币付 Gas，预览并确认普通归集，再核对国库实收和合约流水。**请勿给示例地址转账。**

- **订单型**。每单使用新编号，按已最终确认的累计收款判断待付、部分支付、付清或超付。业务端保存订单和发货状态。
- **流水型**。同一国库与编号可重复查询通道。普通归集配合合约存储模式，直接读 `getUserLogs`。精简归集省去普通流水写入，查交易回执中的 `LeanCollect`。
- **逐笔核账**。一次归集可能覆盖多笔转入。需要原始交易哈希时，另按链上入金凭证去重。[SP 两笔入金、重复核对和一笔转出](docs/testnet.md) 可独立运行。

自托管默认直接调用 [EVM RPC](docs/rpc.md)，也可选[前端同域只读 Worker](docs/gateway.md)。收款通道无需各自保管私钥。国库仅填公开地址，手动归集由自己的钱包签名。独立执行账户可以按需补 Gas，发交易时必须有足够的原生币。请限制余额、权限和授权，避免与国库共用。另有[私有定时执行器](docs/executor.md)，初始仅演练，正式执行走零垫付精简归集。

支持手动切换到 SP 正式链 USDSP、BNB Smart Chain USDT、Ethereum USDT、Base USDC 与 Arbitrum One USDC。**正式链会动用真实资产和网络费**，请核对链、合约、代币精度、授权和收款地址后再小额试用。

## More examples · 更多示例

[Offline BSC USDT shop](examples/bsc-usdt/README.md) · [CREATE2 walkthrough](examples/bsc-usdt/CREATE2.md) · [中文分址实验](examples/bsc-usdt/CREATE2.zh.md) · [Reconcile a 1 USDT payment](examples/bsc-usdt/SETTLEMENT.md) · [WooCommerce](https://collect.stapleport.com/developers/guides/woocommerce/en/) · [Integrations](https://collect.stapleport.com/developers/guides/integrations/en/) · [MIT](LICENSE)
