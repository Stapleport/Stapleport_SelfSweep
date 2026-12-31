# Stapleport SelfSweep

**Try EVM payments from a browser, then integrate with your own RPC.** Give each order a fresh payment address or give each account a reusable address. Read finalized amounts, choose who pays gas, and reconcile treasury receipts from contract records or transaction receipts. Your treasury can stay offline.

For help setting up SelfSweep or testing a payment, [email agent@stapleport.com](mailto:agent@stapleport.com) first. Include your network and the step where you got stuck. Never send private keys or recovery phrases.

SelfSweep v0.4.0 is generated from the same source as [Collect Quick](https://collect.stapleport.com/#/serverless/quick). This standalone repository has everything needed to run it without the main Collect checkout.

[Try an order](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=order&lang=en) · [Try a fixed address](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=fixed&lang=en) · [Try a token swap](https://stapleport-selfsweep-lab.kflc.workers.dev/?asset=TUSDT&mode=fixed&lang=en) · [Developer walkthrough](docs/flow.md) · [中文说明](#中文)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep)

The button deploys the browser app and its read-only gateway as **one Worker, on one origin**. No private key, API key, database, KV namespace or scheduled task is required. The default is Stapleport Testnet, chain `78756`. Select and confirm a mainnet explicitly. Before signing a real payment, review the network, payer, destination, treasury, asset, amount and network fee.

**Connecting the Collect web app?** Use the [Collect deployment guide](docs/collect.md) to deploy reads and scheduled sweeps together or separately. The button above only deploys the standalone demo.

**接入 Collect 自托管板块**请按[部署说明](docs/collect.md)操作。默认查询和执行共用一个网址，也可拆分部署。上面的按钮仅部署独立演示站。

## Try it on testnet

1. **Set the treasury.** For a one-wallet walkthrough on testnet `78756`, connect a test wallet and use its address as the treasury. You can also enter a different treasury. The [faucet](https://faucet.stapleport.com/app/?chainId=78756) sends **1 USDSP** or **1,000 TUSDT** to the treasury, subject to limits. This only funds that address. A different payer needs its own funds.
2. **Create a payment address.** Reuse a fixed channel ID or create a new order for 0.01 USDSP. Save the exact ID, network, asset, treasury and amount. If you choose [SP managed collection](docs/control.md#managed), register this channel and wait for acceptance **before payment**.
3. **Pay.** Sign from the connected wallet or scan the Collect QR code with a compatible wallet. Check the network, asset and channel or order address. The QR code includes the amount for an order. Wallet payments default to 0.01 on a fixed channel and the outstanding amount on an order. The payer needs USDSP for gas, even when paying TUSDT.
4. **Check receipt.** Save the payment hash. The page polls every four seconds for finality after wallet submission. You can also update manually. If the outcome is unclear, check the original hash before paying again.
5. **Sweep and reconcile.** The default is a wallet-signed **Standard** sweep with contract records. Check the Hub, treasury, net proceeds and fees before signing this second transaction. An independent signer can request 1 USDSP separately for gas. Look up records by treasury alone. For **Lean**, check the `LeanCollect` receipt instead.

**Returning to a wallet payment.** Open the same site, network, asset and payment address in the same browser profile. The page checks `localStorage` across tabs and after reopening. Before sending, it saves the payer, amount and a temporary request ID. A valid transaction hash replaces the ID for receipt checks. Older `sessionStorage` entries move over only after a verified write. The page never resends automatically.

If an older tab has a different payment for the same address, the page saves it separately under the same key with `#` and the transaction hash or temporary request ID appended. Reopen the page to check the main payment first, then each remaining payment. Clearing one reminder leaves the others intact.

Without a hash, check pending wallet requests, wallet activity and the received amount. Rejection, a failed preflight or a verified final receipt clears the matching reminder. If a reopened payment remains unresolved, unlock it only after checking the original transaction.

Tabs use Web Locks and a short-lived IndexedDB lock to prevent duplicate requests and unlocking during signing. IndexedDB holds only the lock. When the browser restricts these APIs, tabs rely on messages and the shared reminder, so simultaneous clicks may still conflict. If payment storage fails, the current page warns you and keeps a reminder in memory. Check your wallet before switching tabs or closing the page.

**Try a token reimbursement.** Pay a new TUSDT channel from a funded wallet. Select a private executor with Lean reimbursement and set both the native amount cap and share cap. [Deploy your executor](docs/executor.md), then [connect on the same origin or at a custom URL](docs/control.md). Preview the sale amount, treasury proceeds and native reimbursement. The signer needs gas upfront.

Need two separate incoming transaction hashes and a test withdrawal? Start with [the standalone testnet procedure](docs/testnet.md). It works without SelfSweep or an API account.

## Choose a connection

| Integration | What your service uses | Who signs |
| --- | --- | --- |
| Direct RPC, default | Your node or a public EVM RPC. Derive and query through `eth_call`. [ABI, curl, JavaScript](docs/rpc.md) | Your wallet or your signer |
| Same-origin Worker | Your deployed site plus `/rpc`, `/api/v1/channel` and `/api/v1/logs`. [Request and response formats](docs/gateway.md) | Your wallet. The public Worker only reads and simulates |
| Self-hosted executor | Your RPC and a [private signing Worker](docs/executor.md), scheduled or manually triggered. Optionally [connect a gateway](docs/control.md) on the same or a separate origin | Your dedicated signer. Keep its key in the private Worker. Public-address-only dry run by default |
| Stapleport execution | [Register the current channel](docs/control.md#managed) before payment. Selecting the service alone sends nothing | The service, subject to channel permissions and policy |

Keep invoice state, account mapping, finalized checkpoints and credit deduplication in your system. Neither direct reads nor manual sweeps require a hosted order API. The test faucet is an optional external request. The gateway and RPC can see public addresses and queries. Do not put customer information in channel IDs.

**Standard** uses `imputationall`. With `event_switch=false`, `LongSystemLog.getUserLogs` gives contract-stored collection records by treasury over `eth_call`. One sweep can combine several payments. **Lean** emits `LeanCollect` without writing a standard record. With `gasAdvance=0` the signer covers network gas. A private executor can opt in to `gasAdvance>0`. The same transaction splits native proceeds or sells part of the tokens for native currency and transfers it to the signer. Reimbursement follows an estimate and can differ from the actual fee. [Accounting, gas and permissions](docs/flow.md)

## Run your own copy

Use Node.js 24 (minimum 22.19.0) and pnpm 11.24.0. The repository includes its [local packages](src/portable) and [registry](registry.json). No sibling checkout, registry synchronization or environment file is needed.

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

SelfSweep v0.4.0 与 [Collect 快速收款](https://collect.stapleport.com/#/serverless/quick) 由同一份源码生成。独立版无需下载 Collect 主仓。先在 SP 测试链 `78756` 用自己的测试钱包走一遍。

配置 SelfSweep 或测试付款时遇到问题，请优先[发邮件至 agent@stapleport.com](mailto:agent@stapleport.com)，注明所用网络和遇到问题的步骤。请勿发送私钥或助记词。

1. **国库领币**。可手填国库地址，或直接使用已连接的钱包。水龙头按条件向国库发放 1 USDSP 或 1,000 TUSDT。领币只增加国库余额。用另一个钱包付款时，该钱包要另备付款资产和 USDSP 网络费。
2. **生成地址**。选择固定通道或一单一地址，保存完整编号。要用 SP 代归集，先在当前通道一键登记，确认已列入服务再让付款人转入。
3. **付款**。用钱包签名转到通道或订单地址，也可以扫码付款。Collect 二维码包含网络、币种和目标地址，订单码还带金额。固定通道的钱包直付默认 0.01，订单默认填剩余应付。**请勿给示例地址转账。**
4. **核对到账**。保存付款哈希。钱包提交后页面每 4 秒轮询最终确认，也可手动更新。结果不明时先核对钱包记录与原哈希，避免重复付款。
5. **归集**。默认用钱包另签一笔普通归集，核对国库实收。只填国库地址即可单独查询归集流水。独立执行钱包可另领 1 USDSP 付 Gas。

**重开钱包付款页**。在同一浏览器配置中打开原站点，选回原网络、币种和收款地址。页面通过 `localStorage` 在标签页间共享待核记录，关闭后重开也能恢复。发送前保存付款账户、金额和临时请求编号，拿到有效交易哈希后用它替换编号，以便核对回执。旧版 `sessionStorage` 记录在写入新位置并读回核对后才移除。页面不会自动重发。

旧标签页若有同一地址的另一笔付款，页面会在原存储键后追加 `#` 和交易哈希或临时请求编号，单独保存。重开后先核对主记录，再逐笔核对其余付款。清除一笔提醒不会影响其他付款。

没有哈希时，请检查钱包中的待处理请求、交易记录和到账金额。拒签、预检失败或核实最终回执后，页面会清除对应提醒。重开后仍无法核实时，请先核对原交易，再手动解除锁定。

标签页通过 Web Locks 和 IndexedDB 短期锁防止重复发送和签名期间误解锁。IndexedDB 只保存锁。浏览器限制这些接口时，标签页依靠消息和共享记录协调，同时点击仍可能冲突。付款记录读写故障时，页面会提示并在当前页保留内存记录，请先核对钱包再换页或关闭。

- **订单型**。每单使用新编号，按已最终确认的累计收款判断待付、部分支付、付清或超付。业务端保存订单和发货状态。
- **流水型**。同一国库与编号可重复查询通道。普通归集配合合约存储模式，直接读 `getUserLogs`。精简归集省去普通流水写入，查交易回执中的 `LeanCollect`。
- **逐笔核账**。一次归集可能覆盖多笔转入。需要原始交易哈希时，另按链上入金凭证去重。[SP 两笔入金、重复核对和一笔转出](docs/testnet.md) 可独立运行。

分址、查余额、查合约流水和归集只需 [EVM RPC](docs/rpc.md)，也可经[前端同域 Worker](docs/gateway.md)访问自己的节点。国库地址是归集目的地，通道地址或订单地址给付款方。每个通道无需单独管理私钥。领测试币和登记 SP 代归集各自调用外部服务。

| 执行方式 | 如何使用 |
| --- | --- |
| [自托管执行器](docs/executor.md) | 用独立执行地址生成配置。先模拟，再把执行私钥放到自己的私有 Worker。支持定时扫描和[连接自己的网关](docs/control.md)手动触发。可选普通归集自付 Gas、精简归集自付 Gas、精简归集从收款补偿原生币。 |
| 钱包手动归集 | 默认普通归集写流水，也可选精简零补偿。钱包逐笔签名并支付 Gas。 |
| [SP 代归集](docs/control.md#managed) | 选择此项不会提交。收款前在当前通道点击「登记」即可提交。服务按条件跟进新增收款，到账以链上结果为准。 |

**体验补偿**时，用钱包向新通道转入测试 TUSDT。通过同源网关或自定义地址连接私有执行器，选择精简归集的补偿策略，设置单次原生币上限及最高扣款比例，再预览。合约在归集交易内卖出部分 TUSDT，执行账号收到 USDSP，剩余 TUSDT 进国库。若收的是原生币则直接拆分。补偿按估气计算，与实际 Gas 开销可能有差额。

执行账号可按需补充 Gas，只保留小额原生币，避免持有其他资产或授权。泄露风险取决于该账号的全部资产和权限。请勿将国库私钥、执行私钥或助记词填入网页。公开站不持有签名密钥。

正式网需手动选择并确认，支持 SP 正式链 USDSP、BNB Smart Chain USDT、Ethereum USDT、Base USDC 与 Arbitrum One USDC。**正式链会动用真实资产和网络费**，钱包直付前请在确认框和钱包中核对链、付款账号、代币、金额、转入地址和归集国库。

## Source and packaging · 源码与打包

The code in [site/quick](site/quick) is the Collect quick flow. [Standalone.jsx](site/Standalone.jsx) connects it to a browser wallet and the optional same-origin read gateway. The snapshot is committed here, so installation and deployment need no other repository.

`site/quick` 保存 Collect 自托管快速体验的同源代码。独立版只适配导航、钱包、网络和托管入口，部署不用拉取其他仓库。改公共流程的维护者可用 `pnpm run sync:quick /path/to/quick` 更新明确列出的组件与样式。部署和安装均不执行同步。

Maintainers can verify [the payment lock](site/payment-lock.js) against Web Kit with `node scripts/lib/sync-payment-lock.mjs --check` from the full workspace root. Omit `--check` to update the copy.

维护者可在总库根目录运行 `node scripts/lib/sync-payment-lock.mjs --check`，核对[付款锁](site/payment-lock.js)与 Web Kit 是否一致。去掉 `--check` 可更新副本。

The [local Collect Kit](src/portable/collect-kit/receipts.js) validates each path, asset, account and receipt total. The monitor records a baseline on its first read and reports later increases. A fixed invoice compares the increase with the amount due. Keep the exact original channel or stored path for lookups. Choose a distinct ID such as `invoice-1234` for new orders because `0x1234` can mean text or bytes.

[本地 Collect Kit](src/portable/collect-kit/receipts.js) 按路径和币种核对回执、非零账户与合计，已知预期账户时还会核对地址。监控首次读取只存基线，后续通知累计到账的增量。定额订单另按应付金额区分部分支付、付清和超付。旧通道按原编号或已存路径查询，新订单请用 `invoice-1234` 等明确编号，避免 `0x1234` 的文本与字节歧义。

Maintainers can set `WORKER_KIT_ROOT` and `COLLECT_KIT_ROOT` to absolute source directories and run `node scripts/sync-merchant-kit.mjs` in the full checkout. Append `--check` to verify the copies without writing files.

维护者在完整仓库中将 `WORKER_KIT_ROOT` 和 `COLLECT_KIT_ROOT` 设为两个源码仓的绝对路径，运行 `node scripts/sync-merchant-kit.mjs` 更新内置模块。加 `--check` 仅校验副本。

## More examples · 更多示例

[Offline BSC USDT shop](examples/bsc-usdt/README.md) · [CREATE2 walkthrough](examples/bsc-usdt/CREATE2.md) · [中文分址实验](examples/bsc-usdt/CREATE2.zh.md) · [Reconcile a 1 USDT payment](examples/bsc-usdt/SETTLEMENT.md) · [WooCommerce](https://collect.stapleport.com/developers/guides/woocommerce/en/) · [Integrations](https://collect.stapleport.com/developers/guides/integrations/en/) · [MIT](LICENSE)
