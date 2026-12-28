# Optional self-hosted executor · 可选自托管执行器

[SelfSweep](../README.md) · [Worker config / 执行器配置](../wrangler.sweep.jsonc) · [Dry-run template / 演练模板](./sweep.vars.example)

The [public site](../wrangler.jsonc) defaults to testnet `78756`. It can read the selected network directly or through the optional [same-origin read gateway](./gateway.md). Neither needs the private executor. Your browser wallet signs manual sweeps and pays network gas. Choose the standard sweep for contract logs when the treasury has event-only mode disabled. **Keep the treasury key out of the executor and the gateway.**

[公开站](../wrangler.jsonc)默认选择 `78756` 测试链。网页优先直连所选网络，也可使用[同域只读网关](./gateway.md)，两种方式都无需私有执行器。手动归集由浏览器钱包签名并支付网络费。需要普通合约流水时，确认国库已关闭仅事件模式，再在网页选普通归集。**执行器和网关都只需国库公开地址，切勿提供国库私钥。**

| Mode / 方式 | Who pays and what happens / 谁付费、如何执行 |
| --- | --- |
| SelfSweep · 零垫付 | The executor pays network gas. It only submits `collectLean(treasury, token, paths, 0, 0, 0)`. This path has zero protocol fee and uses `LeanCollect` events. 执行钱包自付网络费，协议费和垫付均为零。核对归集事件，此入口不写普通合约流水。 |
| Reimbursement · 补给 | Some contract paths can reimburse the caller from proceeds. The caller still needs gas up front. SelfSweep has no reimbursement or automatic refill. 部分合约路径能从收款中补偿执行人，仍需先有 Gas。本执行器不补偿、不自动充值。 |
| Delegation · 委托 | Arrange execution, authorization and fees with a provider separately. SelfSweep never switches to a provider or another entry point. 另行与服务方约定通道、授权和费用。本执行器不会自动登记、转委托或改走其他归集入口。 |

## 1. Rehearse without a key · 无私钥演练

Use Node.js 24 (minimum 22.19.0) and pnpm from the repository root. The first test uses a mock RPC. The copy preserves an existing `.dev.vars`. Check that file before continuing, or use a fresh checkout.

在仓库根目录使用 Node.js 24（最低 22.19.0）和 pnpm。第一项测试使用模拟 RPC。复制命令会保留已有的 `.dev.vars`，如已有配置请先检查，或使用干净的工作目录。

```sh
pnpm install --frozen-lockfile
node --test --test-name-pattern='public executor dry run' test/lean-sweep.test.mjs
cp -n docs/sweep.vars.example .dev.vars
```

In `.dev.vars`, set `TREASURY` to the public address that owns a test channel and `EXECUTOR_ADDRESS` to a separate test wallet's public address. Replace `demo-000001` with the exact order name. Keep `DRY_RUN=true`, omit the signing key and webhook, and leave KV unbound. The next command reads the testnet RPC and prints one run. No transfer is required.

在 `.dev.vars` 填入测试通道所属的国库公开地址 `TREASURY` 和独立测试执行钱包的公开地址 `EXECUTOR_ADDRESS`。把 `demo-000001` 换成完整订单名，大小写须一致。保留 `DRY_RUN=true`，不填私钥和通知地址，不绑定 KV。以下命令只读测试链并打印一轮结果，无需转账。

```sh
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { executeTick } from './src/worker.js'
const { TREASURY, EXECUTOR_ADDRESS, CHANNEL_ORDERS, MIN_SWEEP } =
  parseEnv(readFileSync('.dev.vars', 'utf8'))
const result = await executeTick({
  CHAIN_IDS: '78756', DRY_RUN: 'true',
  TREASURY, EXECUTOR_ADDRESS, CHANNEL_ORDERS, MIN_SWEEP
})
console.log(JSON.stringify(result, null, 2))
JS
```

Check `chains[].status`, `groups` and `errors`. For example, two distinct channels holding 0.006 and 0.004 native units meet the 0.01 threshold together. Empty channels give `below_threshold` and skip gas checks. Only `dry_run` means a group passed preflight. Verify the amount, token, path count, gas estimate and zero advance in the log. `sweeps` stays empty.

看 `chains[].status`、`groups` 和 `errors`。例如两个不同通道各有 0.006 和 0.004 个原生币，合计达到 0.01 的门槛。空通道会返回 `below_threshold`，尚未检查 Gas。只有分组出现 `dry_run` 才表示预检通过。核对日志中的金额、币种、路径数、预估 Gas 和零垫付，`sweeps` 应为空。

To exercise the local scheduler, start the Worker, then run the two requests in another terminal. Use the port printed by Wrangler. Restart after edits to `.dev.vars`.

测试本地调度时，先启动 Worker，再在另一个终端运行两条请求。端口以 Wrangler 输出为准。改动 `.dev.vars` 后重启。

```sh
pnpm run dev:sweep
```

```sh
curl -fsS http://127.0.0.1:8787/health
curl -fsS 'http://127.0.0.1:8787/__scheduled?cron=*/5+*+*+*+*'
```

Check `dryRun: true`, `chains`, `channels` and `tokensByChain` first. `configured` only checks treasury and channel presence. `/__scheduled` is local only. Its response acknowledges the trigger. Check the Worker log for the outcome.

先核对 `dryRun: true`、链号、通道数和 `tokensByChain`。`configured` 只检查国库和通道是否已填。`/__scheduled` 仅供本地测试，响应只代表调度已触发，执行结果看 Worker 日志。

## 2. Configure and check · 配置与预检

| Setting / 配置 | Behavior / 行为 |
| --- | --- |
| `CHAIN_IDS` | Comma-separated IDs. Check each RPC and Hub against [registry.json](../registry.json). For an unlisted chain supply both `RPC_URL_<id>` and `IMPUTATIONS_<id>`. 逗号分隔链号，逐链核对 RPC 和 Hub。未收录的链须同时指定两项。 |
| `CHANNEL_ORDERS` | Comma-separated, case-sensitive full names take precedence. For a range, clear this field and set `CHANNEL_SECRET`, `CHANNEL_FROM`, `CHANNEL_TO` (inclusive, up to 200 names such as `demo-000001`). 逗号分隔的完整订单名优先，区分大小写。用号段时先清空该项，按前缀加六位编号生成，首尾都包含，最多 200 个。 |
| `MIN_SWEEP` | JSON in asset units, e.g. `{"native":"0.01"}`. Use ERC-20 contract addresses as keys. Balances are summed per token across unique nonempty paths. 按币种汇总非空通道余额，路径去重。填写币种单位的金额，代币用合约地址作键。 |
| `MIN_SWEEP_<id>` | Replaces the whole map. With no usable entries, the global map falls back to 0.01 native units, while a chain override skips that chain. 按链整表替换。全局表无有效项时回落为原生币 0.01，链级覆盖表无有效项则跳过该链。 |
| `MAX_GAS_PRICE_WEI` | Default 50,000,000,000 wei. Override per chain with `MAX_GAS_PRICE_WEI_<id>`. 默认单价上限 50 gwei，可按链覆盖。 |
| `GAS_BUFFER_X10` | Default 12. Native sweeps must cover 1.2 × estimated gas cost. ERC-20 amounts use their own thresholds, with no comparison to gas in wei. Failed decimals reads skip that asset. 原生币默认需覆盖预估网络费的 1.2 倍。ERC-20 不与原生币 wei 比价，需自行设定合理门槛，精度读取失败则跳过。 |
| `WALLET_GAS_RESERVE_X` | Default 3. Even a dry run checks the executor's native balance against 3 × estimated cost. 默认执行钱包须有预估网络费三倍的原生币，演练同样检查。 |
| `MAX_TX_PER_TICK`, `TICK_LOCK_SECONDS` | Default one group per chain per run, rotating tokens. The 55-second lock is local to one isolate. 默认每链每轮尝试一组，按币种轮转。55 秒锁只在单个运行实例内生效。 |

| Result / 结果 | What to check / 排查 |
| --- | --- |
| `not_configured` | Read `reason`. Check both public addresses for a keyless run. 查看原因，无钥演练需两个有效的非零公开地址。 |
| `no_chain`, `chain_mismatch`, `error` | Compare RPC `eth_chainId` and Hub deployment. 核对 RPC 返回的链号和该链合约地址。 |
| `implementation_unverified`, `auth_denied` | Hub `logicOf(0xd8af2e8f)` must be nonzero. If `collect_auth` is nonzero, only the treasury or its named executor may call. 核对 Hub 已注册该入口，且国库允许该执行地址归集。 |
| `no_group`, `simulate_revert` | Known V3-only assets are skipped. If `eth_estimateGas` and the fallback `eth_call` both fail, check routing and liquidity. 估算失败时用 `eth_call` 复核，两者都失败则跳过。检查代币路由和池深，已识别的仅 V3 资产会跳过。 |
| `gas_price_cap`, `gas_reserve`, `unprofitable` | Check the price cap, executor balance and native amount respectively. 分别核对单价上限、执行钱包余额、可归集的原生币金额。 |
| `tick_locked`, `pending_tx`, `nonce_mismatch` | Check prior runs and receipts before retrying. Pending and latest nonces are compared only before live signing. 先查上一轮和在途交易回执，实发签名前才会比较待处理和最新 nonce。 |

## 3. Deploy or upgrade · 部署与升级

1. Stop previous schedulers and check outstanding receipts. Update the code and registry together. The private Worker `collect-sweep-private` runs every five minutes with `workers_dev` and `preview_urls` disabled. Keep it private.

   停止旧调度，核对在途回执，一起更新代码和链表。私有 Worker 默认每五分钟运行一次，关闭公开域名和预览地址。不要为它增加公开路由。
2. Copy the verified **public** settings into `wrangler.sweep.jsonc`. Local `.dev.vars` does not configure deployment. Set `DRY_RUN` to `"true"`, run `pnpm run deploy:sweep` and review several runs.

   将已核对的**公开参数**写入私有 Worker 配置。本地演练文件不会随部署生效。先用演练模式部署，检查多轮结果。
3. For live sweeps only, run `pnpm exec wrangler secret put SWEEP_PRIVATE_KEY --config wrangler.sweep.jsonc`. Enter the dedicated gas wallet key at the prompt. Never put it in source, plain variables or site assets. Keep `EXECUTOR_ADDRESS` set to catch a mismatch. Then explicitly set `DRY_RUN` to `"false"` and redeploy with `pnpm run deploy:sweep`.

   只有准备实发时，才通过上面的交互命令把独立 Gas 钱包私钥存入私有 Worker 的 Secret。不要写进源码、普通变量、公开站或网关。建议保留执行地址，地址不匹配时会停止。显式设置 `DRY_RUN="false"` 并重新部署后才可能广播。
4. Check the first transaction's `LeanCollect` event and the treasury's actual proceeds. To pause new broadcasts, restore `"true"` and redeploy. Already submitted transactions can still settle.

   首笔交易核对事件及国库实收。要暂停新广播，恢复演练模式并重新部署，已提交的交易仍可能上链。

## 4. Status and notifications · 状态与通知

- Private callers can use `GET /status` with `x-status-token` matching the `STATUS_TOKEN` secret. Missing or wrong credentials return 404. For a separate scheduler, disable cron first. `POST /internal/tick` triggers a run and `GET` reads `last_run`. Both require `x-internal-token` matching `INTERNAL_TICK_TOKEN` or return 401.

  私有调用方可凭状态令牌读取最近一轮，状态令牌未配置或不匹配返回 404。改用外部调度前先停用自带定时器。内部触发和查询均需内部令牌，否则返回 401。
- `WEBHOOK_URL` enables JSON POSTs. `sweep_sent` means broadcast. `sweep_confirmed` requires a matching Hub, treasury, token and paths, positive `paidOut` and zero `helperEth`. Other outcomes are `sweep_empty` (no valid collection), `sweep_failed` (reverted) and `sweep_unconfirmed` (pending after 24 hours). Save transaction hashes separately. Restarts can clear the last run and pending receipts.

  通知区分已广播、有效归集、成功但无有效归集、回滚和超过 24 小时仍待确认。核对事件来源、国库、代币、路径、正数实付和零补偿。最近一轮和待查回执保存在内存中，重启可能丢失通知，请独立留存交易哈希。
- Optional `STATE` KV stores arrival baselines. Each new channel and token starts with a baseline. Later `arrival` events report the aggregate increase in `received` since the previous poll. Verify individual deposits and finality separately. Webhooks and KV writes can run during rehearsal.

  可选的 `STATE` KV 为各通道和币种首次建基线，此后只报告两次轮询之间的累计增量。演练也可能更新 KV 和发送通知。多笔充值可能合并，逐笔入账和最终确认需另行核对。
