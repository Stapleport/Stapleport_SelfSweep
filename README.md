# Stapleport SelfSweep

**Try EVM payments from a browser, then integrate with your own RPC.** Give each order a fresh payment address or give each account a reusable address. Read finalized amounts, choose who pays gas, and reconcile treasury receipts from contract records or transaction receipts. Your treasury can stay offline.

[Try an order](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=order&lang=en) · [Try a fixed address](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=fixed&lang=en) · [Try a token swap](https://stapleport-selfsweep-lab.kflc.workers.dev/?asset=TUSDT&mode=fixed&lang=en) · [Developer walkthrough](docs/flow.md) · [中文说明](#中文)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep)

The button deploys the browser app and its read-only gateway as **one Worker, on one origin**. No private key, API key, database, KV namespace or scheduled task is required. The default is Stapleport Testnet, chain `78756`. Opening a link cannot switch you to a mainnet.

## Try it on testnet

1. Select **Try example** for a wallet-free read. Never transfer to the example address. Enter your own test treasury as the sweep destination. Give the payer the channel or order address shown in step 02.
2. Choose **Address per order** with a fresh ID and 1 test USDSP due, or keep the same ID in **Fixed address · Records**. Save the ID exactly, including case, and the network, treasury and asset. The demo holds the invoice in this tab only.
3. Simulate a payment of **1 USDSP**. Before confirming, check where the faucet sends the payment now and which treasury receives the proceeds after the sweep. Refresh after finality. The [faucet](https://faucet.stapleport.com/app/?chainId=78756) has its own availability and limits. You can also pay from your test wallet.
4. Select **Manual wallet** for this walkthrough. Connect a permitted signer with test USDSP for gas. Click its address in the fixed header to copy it or switch networks. Refreshing restores authorized accounts without prompting or filling in the treasury. Preview **Standard** with contract storage enabled. Confirm the chain, Hub, zero transaction value, amount, fees and treasury in the plan and wallet. Keep the hash.
5. Refresh the channel and records. Check the net amount at your treasury. A second read of the same payment must not create a second credit. For a lower-cost comparison try **Lean** on a new channel and inspect the `LeanCollect` receipt.

**Try a token reimbursement.** Switch to SP Testnet · TUSDT. Simulate a 1,000 TUSDT payment. Separately request 1 USDSP for the signer’s gas. Under **My executor**, export a private Worker configuration with Lean reimbursement. Set the per-sweep native cap and share cap. [Deploy your executor](docs/executor.md), then [connect its URL](docs/control.md). Preview the sale amount, expected treasury proceeds and native reimbursement. The signer must be able to pay gas before the transaction. The faucet is rate-limited. No claim or registration happens automatically.

Need two separate incoming transaction hashes and a test withdrawal? Start with [the standalone testnet procedure](docs/testnet.md). It works without SelfSweep or an API account.

## Choose a connection

| Integration | What your service uses | Who signs |
| --- | --- | --- |
| Direct RPC, default | Your node or a public EVM RPC. Derive and query through `eth_call`. [ABI, curl, JavaScript](docs/rpc.md) | Your wallet or your signer |
| Same-origin Worker | Your deployed site plus `/rpc`, `/api/v1/channel` and `/api/v1/logs`. [Request and response formats](docs/gateway.md) | Your wallet. The public Worker only reads and simulates |
| Self-hosted executor | Your RPC and a [private signing Worker](docs/executor.md), scheduled or manually triggered. Optionally [connect a gateway](docs/control.md) on the same or a separate origin | Your dedicated signer. Keep its key in the private Worker. Public-address-only dry run by default |
| Stapleport execution | Choose **Stapleport service**, then click **Register** on the current channel before payment. Only the button submits the [registration](docs/control.md#managed) | The service, subject to channel permissions and policy |

Keep invoice state, account mapping, finalized checkpoints and credit deduplication in your system. Neither direct reads nor manual sweeps require a hosted order API. The test faucet is an optional external request. The gateway and RPC can see public addresses and queries. Do not put customer information in channel IDs.

**Standard** uses `imputationall`. With `event_switch=false`, `LongSystemLog.getUserLogs` gives contract-stored collection records by treasury over `eth_call`. One sweep can combine several payments. **Lean** emits `LeanCollect` without writing a standard record. With `gasAdvance=0` the signer covers network gas. A private executor can opt in to `gasAdvance>0`. The same transaction splits native proceeds or sells part of the tokens for native currency and transfers it to the signer. Reimbursement follows an estimate and can differ from the actual fee. [Accounting, gas and permissions](docs/flow.md)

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
| `pnpm run test:markets` | Read seven assets across six networks directly and check the Hub, both entry points and log address |
| `node scripts/check-markets.mjs https://YOUR-WORKER.workers.dev` | Repeat through your deployed gateway, including both data APIs |
| `pnpm run test:fork` | Local SP fork. Two deposits, repeated checks, standard and lean collections, automatic native forwarding and a separate outgoing transfer |
| `pnpm run test:fork:executor` | Exercise the private control API, both manual-gas modes and native reimbursement on a local SP fork |
| `pnpm run test:fork:swap:sp` | Buy TUSDT from the SP test pool and sweep with a swap. Compare gross, net, signer reimbursement and gas |
| `node scripts/test-swap-fork.mjs 56` or `node scripts/test-swap-fork.mjs 8453` | Check reimbursement through the BSC or Base token pool on a local fork |
| `pnpm run test:fork:bsc` and `pnpm run test:fork:base` | Local BSC USDT and Base USDC forks using a simulated token balance |

Fork tests require Anvil on `PATH` or `ANVIL_BIN` and RPC access to the pinned historical state. Transactions run on temporary localhost forks. Public RPCs may throttle reads or limit historical state. You can [set a dedicated upstream](docs/gateway.md#7-自有节点与限流--bring-your-own-rpc) on your own Worker without editing the browser app. A read error is not a zero balance. See the [test procedure and limitations](docs/flow.md).

## 中文

**[一单一地址](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=order&lang=zh) · [固定地址与归集流水](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=fixed&lang=zh) · [测试代币换原生币](https://stapleport-selfsweep-lab.kflc.workers.dev/?asset=TUSDT&mode=fixed&lang=zh) · [流程与接口选型](docs/flow.md)**

先用 SP 测试链 `78756`。点击「查看示例」无需钱包。在第 01 区填自己的测试国库地址，保存编号，点「查询通道地址」或「生成订单地址」。在第 02 区点「模拟付款 1 USDSP」，核对本次转入的通道或订单地址、归集后入账的国库地址，再点「确认模拟付款」。刷新确认到账后，选「钱包手动归集」，连接单独的执行钱包，按需给执行钱包另领 1 USDSP 付 Gas，预览并确认普通归集，再核对国库实收和合约流水。**请勿给示例地址转账。**

- **订单型**。每单使用新编号，按已最终确认的累计收款判断待付、部分支付、付清或超付。业务端保存订单和发货状态。
- **流水型**。同一国库与编号可重复查询通道。普通归集配合合约存储模式，直接读 `getUserLogs`。精简归集省去普通流水写入，查交易回执中的 `LeanCollect`。
- **逐笔核账**。一次归集可能覆盖多笔转入。需要原始交易哈希时，另按链上入金凭证去重。[SP 两笔入金、重复核对和一笔转出](docs/testnet.md) 可独立运行。

分址、查余额、查合约流水和归集只需 [EVM RPC](docs/rpc.md)，也可经[前端同域 Worker](docs/gateway.md)访问自己的节点。国库地址是归集目的地，通道地址或订单地址给付款方。每个通道无需单独管理私钥。领测试币和登记 SP 代归集各自调用外部服务。

| 执行方式 | 如何使用 |
| --- | --- |
| [自托管执行器](docs/executor.md) | 用独立执行地址生成配置。先模拟，再把执行私钥放到自己的私有 Worker。支持定时扫描和[连接自己的网关](docs/control.md)手动触发。可选普通归集自付 Gas、精简归集自付 Gas、精简归集从收款补偿原生币。 |
| 钱包手动归集 | 点击固定在页顶的钱包地址可复制地址或切换网络。刷新后只读取仍获授权的账号，不弹窗、不自动填写国库。普通和精简零补偿均由钱包逐笔签名付 Gas。 |
| [SP 代归集](docs/control.md#managed) | 选择此项不会提交。收款前在当前通道点击「登记」即可提交。服务按条件跟进新增收款，到账以链上结果为准。 |

**体验补偿**时，选 SP 测试链 TUSDT，点「模拟付款 1,000 TUSDT」并核对地址后确认。执行账号可另领 1 USDSP 付首笔 Gas。选择精简归集的补偿策略，设置单次原生币上限及最高扣款比例，再预览。合约在归集交易内卖出部分 TUSDT，执行账号收到 USDSP，剩余 TUSDT 进国库。若收的是原生币则直接拆分。补偿按估气计算，与实际 Gas 开销可能有差额。

执行账号可按需补充 Gas，只保留小额原生币，避免持有其他资产或授权。泄露风险取决于该账号的全部资产和权限。请勿将国库私钥、执行私钥或助记词填入网页。公开站不持有签名密钥。

支持手动切换到 SP 正式链 USDSP、BNB Smart Chain USDT、Ethereum USDT、Base USDC 与 Arbitrum One USDC。**正式链会动用真实资产和网络费**，请核对链、合约、代币精度、授权和收款地址后再小额试用。

## More examples · 更多示例

[Offline BSC USDT shop](examples/bsc-usdt/README.md) · [CREATE2 walkthrough](examples/bsc-usdt/CREATE2.md) · [中文分址实验](examples/bsc-usdt/CREATE2.zh.md) · [Reconcile a 1 USDT payment](examples/bsc-usdt/SETTLEMENT.md) · [WooCommerce](https://collect.stapleport.com/developers/guides/woocommerce/en/) · [Integrations](https://collect.stapleport.com/developers/guides/integrations/en/) · [MIT](LICENSE)
