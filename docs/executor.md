# 自托管执行器 · Private executor

[SelfSweep](../README.md) · [模板](../wrangler.sweep.jsonc) · [连接已有执行器](./control.md) · [只读网关](./gateway.md)

私有 Worker 按你的策略将通道收款归集到指定国库。国库可手填公开地址，也可使用已连接的钱包。执行账号使用独立钱包，须先有目标链的原生币支付 Gas。演练只需执行账号公开地址，实发才需要独立的执行私钥。**切勿将国库私钥交给执行器，也不要在网页或网关配置任何钱包私钥。**

在 [SP 测试链](./testnet.md#channel)，水龙头向国库发放 1 USDSP 或 1,000 TUSDT。由付款钱包签名或扫码转入通道后，才有相应收款可供归集。执行钱包可另领 1 USDSP 付 Gas。网页默认用钱包签名普通归集，使用私有执行器时可选择[同源或自定义网关](./control.md)。

Use a separate, prefunded gas wallet. Rehearsals need only public addresses. Store its signing key in your private Worker only. Browser wallet signing and [SP managed collection](./control.md#managed) are separate options.

## 1. 选择策略 · Settlement

| `SWEEP_MODE` | `GAS_MODE` | 归集、费用与核对方式 |
| --- | --- | --- |
| `normal` | `manual` | **普通归集**用 `imputationall`，执行账号自付 Gas。国库须关闭仅事件模式。协议费按链上费率和豁免计算，核对 `Collect_token` 合约流水、通道累计转出和国库实收。Standard collection stores treasury records. |
| `lean` | `manual` | **精简零补偿**是仓库模板默认值。`collectLean(treasury, token, paths, 0, 0, 0)` 协议费为零，执行账号自付 Gas，收款全额入库。核对 `LeanCollect` 事件。Lean collection pays the treasury in full. |
| `lean` | `auto` | **精简带补偿**从本次收款中扣除一小部分，为执行账号补偿原生币，余款入库。核对 `LeanCollect` 的 `swept`、`paidOut` 和 `helperEth`。Opt in to capped reimbursement from proceeds. |

两种精简归集都不写普通合约流水。`normal + auto` 无效。`GAS_MODE` 管补偿，`SCHEDULED` 管定时发起，`DRY_RUN` 管是否允许签名广播。

<a id="compensation"></a>
### 补偿限制 · Reimbursement limits

必须明确选择补偿并设置正数限额。例如在模拟配置的 `vars` 中使用以下字段。网页填写原生币数量，下载文件中的金额用 wei，示例 `1000000000000000` 表示 0.001 个原生币。请按自己的预算调整。

```json
{
  "SWEEP_MODE": "lean",
  "GAS_MODE": "auto",
  "MAX_GAS_ADVANCE_WEI": "1000000000000000",
  "MAX_ADVANCE_BPS": "100",
  "DRY_RUN": "true"
}
```

- 补偿目标 `gasAdvance` 按预估执行 Gas 乘以单价计算，实际费用可能更高或更低。合约执行后才有补偿，**执行账号零余额无法起步**。Base 的 L1 和 operator 费用计入签名前的网络费预算，不计入补偿目标。
- SP 原生 USDSP 直接拆分。ERC-20 由合约通过 Hub 的 V2 直连池兑换原生币，预检核对路由、交易对、深度、报价、最少换出和截止时间。缺少合适的池、估气失败或超限时停止，不能依赖自动改走其他策略。
- `MAX_GAS_ADVANCE_WEI` 限制预检的原生币补偿额，默认 `0`。`MAX_ADVANCE_BPS` 限制预估扣款占收款的比例，填 1 至 150 个基点，默认 100 即 1%。ERC-20 成交价可能变化，较低的报价比例不会改写合约上限。审阅时按合约最多扣 1.5% 核对 `maxTokenIn` 和 `minPayout`，同时查看预计入库 `net`。

Reimbursement uses an execution gas estimate. The signer pays upfront. SP native proceeds split directly, while ERC-20 proceeds require a supported swap. A lower quote limit does not reduce the contract’s 1.5% swap ceiling. Check the minimum payout.

## 2. 无私钥演练 · Rehearsal

在仓库根目录使用 Node.js 24（最低 22.19.0）和 pnpm。先用模拟 RPC 跑一次测试。Use a clean checkout and start with a mock RPC.

```sh
pnpm install --frozen-lockfile
node --test --test-name-pattern='public executor dry run' test/lean-sweep.test.mjs
```

**测试代币换原生币**可从 [TUSDT 演示](https://stapleport-selfsweep-lab.kflc.workers.dev/?asset=TUSDT&mode=fixed&lang=zh) 生成配置。手写时将 `MIN_SWEEP` 设为 JSON 字符串 `{"0x7B14492FBb6Aa8ADE9BDFf6fdFe8BeF5a4a1291d":"0.01"}`。选 `SWEEP_MODE=lean`、`GAS_MODE=auto`，设置正值的 `MAX_GAS_ADVANCE_WEI` 和 `MAX_ADVANCE_BPS`。页面里填的原生币金额会自动转成 wei。保持模拟模式，先看自己的报价、比例和费用预算。

**使用网页配置**时，在测试链 `78756` 查询自己的国库和通道，在私有执行器配置中填写独立执行账号公开地址，选定归集与费用策略。把下载的 `wrangler.sweep.local.jsonc` 放到仓库根目录。该文件包含通道编号，请保留在本地。核对 `vars`，尤其是通道、金额门槛和费用上限。下载配置默认 `DRY_RUN="true"`、`SCHEDULED="false"`。

**手工配置**时可从模板复制。模板默认 `78756`、`demo-000001`、原生币门槛 `0.01`、`DRY_RUN="true"`、`SCHEDULED="true"`。替换 `TREASURY`、`EXECUTOR_ADDRESS` 和 `CHANNEL_ORDERS`。仅测试本地定时扫描时，也可将[本地变量样例](./sweep.vars.example)复制为 `.dev.vars`，填入两项公开地址后运行 `pnpm run dev:sweep`。该脚本读取仓库模板。

```sh
cp -n wrangler.sweep.jsonc wrangler.sweep.local.jsonc
```

下列命令统一使用本地 JSONC 文件。首次演练使用干净的工作目录，避免其他本地变量覆盖配置。不要配置私钥、通知地址或可选 KV。要演练定时批次，暂将文件中的 `SCHEDULED` 设为 `"true"`，保持 `DRY_RUN="true"`。

```sh
pnpm exec wrangler dev --config wrangler.sweep.local.jsonc --test-scheduled
```

另开终端，按 Wrangler 输出调整端口。先查看 `/health`，确认 `dryRun` 和 `scheduled` 均为 `true`，再调用本地调度入口。`configured` 只检查是否填写了国库和通道。

```sh
curl -fsS http://127.0.0.1:8787/health
curl -fsS 'http://127.0.0.1:8787/__scheduled?cron=*/5+*+*+*+*'
```

`/__scheduled` 仅供本地测试，响应表示已触发。查看 Worker 日志中的链、资产、通道数、Gas 预算与补偿。余额不足时不会进入归集预检。需要按通道核对具体金额时可通过[控制接口](./control.md)查看模拟计划。

Place the downloaded configuration in the repository root. Keep `DRY_RUN="true"`. For a local cron rehearsal, enable `SCHEDULED` and check `/health` before triggering the schedule. The download starts with scheduling off, while the repository template starts with it on.

## 3. 资金与频率限制 · Limits

| 配置 | 默认与行为 |
| --- | --- |
| `CHAIN_IDS` | 逗号分隔，逐链核对 [registry.json](../registry.json)。可用 `RPC_URL_<id>` 和 `IMPUTATIONS_<id>` 指定节点和 Hub。含访问凭据的 RPC 地址用私有 Secret。 |
| `CHANNEL_ORDERS` | 完整通道编号，逗号分隔，区分大小写并去重。使用号段时先清空此项，再填 `CHANNEL_SECRET`、`CHANNEL_FROM`、`CHANNEL_TO`。前缀后接六位编号，含首尾，最多 200 个。 |
| `MIN_SWEEP` | 按资产单位填写 JSON，如 `{"native":"0.01"}`。ERC-20 用合约地址作键。全局无有效项则回落到原生币 0.01，`MIN_SWEEP_<id>` 整表替换，无有效项时跳过该链。 |
| `MAX_GAS_PRICE_WEI`、`MAX_FEE_WEI` | 预检的 Gas 单价上限默认 `50000000000` wei，单笔网络费预算上限默认 `10000000000000000` wei。Gas 限额按估算加 20%，Base 另含 L1 和 operator 预算。 |
| `WALLET_GAS_RESERVE_X`、`GAS_BUFFER_X10` | 执行账号默认需预留单笔预算的 3 倍。原生币预计入库须覆盖预算的 1.2 倍。ERC-20 单独设置资产门槛，不与原生币 wei 直接比较。 |
| `DAILY_LIMIT`、`MIN_INTERVAL_MINUTES` | 同一执行器每链默认每 UTC 日最多预登记 24 笔，最小间隔 5 分钟。控制台提交与定时批次共用。广播结果不明仍占用额度，跨日仍检查间隔。 |
| `DELAY_MINUTES` | 默认 0。仅批次扫描从首次观察到同一批达标时计时，到期后在后续轮询处理。通道排序或成员、门槛、执行账号或演练状态变化可能重新计时。控制台单通道触发无需等待该延迟。 |
| `MAX_TX_PER_TICK`、`TICK_LOCK_SECONDS` | 默认每链每轮尝试一组，按资产轮转。55 秒锁只管当前运行实例。持久化的同链在途检查仍然生效。 |

批次扫描按同一资产选余额最大的最多 10 条非空路径，再检查合计是否达标。例如两条路径各有 0.006 和 0.004 个原生币，合计达到 0.01。控制台单笔只检查一条路径。策略、补偿上限、Gas 单价、单笔预算、次数、间隔和延迟均可按链号后缀覆盖，如 `MAX_FEE_WEI_8453`。

私有 Worker 在 Durable Object 内按链和资产保存计时、轮转和失败冷却。确认一笔只清除对应资产的等待。预检失败后，同一批次跳过后续 6 次有效扫描。限频、当日达到上限、交易待核或执行器忙等情况不触发该冷却。关闭定时扫描后仍会检查已提交的交易。`/internal/tick` 是独立的授权触发入口。

Each scheduled batch includes up to ten funded paths for one asset. Interactive previews use a single path. Both routes share per-chain UTC limits, minimum spacing and pending transaction checks. The batch delay applies only to polling.

## 4. 部署与升级 · Deploy and upgrade

1. 确认已停止旧调度并核对在途回执。升级时同步更新链表与代码，保留 [`src/private.js`](../src/private.js) 入口、`SWEEP_ENGINE` 自绑定和 `MerchantSigner` 的 SQLite Durable Object 迁移。私有 Worker 默认关闭公开域名和预览地址，不添加公网路由。
2. 在 `wrangler.sweep.local.jsonc` 里选好运行方式。仅网页触发用 `SCHEDULED="false"`，自动扫描用 `"true"`，默认 cron 每五分钟一次。保留 `DRY_RUN="true"` 部署观察。需要控制台时再按[网关与令牌配置](./control.md)部署可选的 connected Worker。

```sh
pnpm exec wrangler deploy --config wrangler.sweep.local.jsonc
```

3. 仅在准备实发时运行下方命令，将独立 Gas 钱包的私钥交互写入私有 Worker Secret。建议保留 `EXECUTOR_ADDRESS`，实发时会与签名地址核对。演练使用公开地址，不验证私钥是否匹配。

```sh
pnpm exec wrangler secret put SWEEP_PRIVATE_KEY --config wrangler.sweep.local.jsonc
```

4. 核对模拟计划和限额后，在**同一文件**中显式设置 `DRY_RUN="false"`，重新运行第一条部署命令。启用调度后，达标批次可自动发起。暂停新广播时恢复 `"true"` 并重新部署，已提交交易仍可上链。`SCHEDULED="false"` 只暂停定时发起，仍会复核在途回执，也仍可由授权调用方触发。

`pnpm run deploy:sweep` 使用仓库模板，不读取下载文件。`pnpm run deploy` 部署默认公开站。升级期间不要重建或更换有待核记录的私有实例。旧内存记录无法由新实例自动还原。

Deploy with the same `--config` file you edited. Start in observation mode. For live execution, add `SWEEP_PRIVATE_KEY` to the private Worker, explicitly set `DRY_RUN="false"` and redeploy. To pause new broadcasts, restore `"true"` and redeploy. Keep only one scheduler for the same channels.

## 5. 回执与排查 · Receipts and troubleshooting

[WorkerKit](../src/portable/worker-kit/merchant-dispatch.js) 在同一条链串行处理。签名前复查区块、模拟、费用、余额和 nonce。签名后先将本地计算的交易哈希及元数据持久化，再尝试一次广播。结果不明时不自动重发。通过[控制接口](./control.md)查看 `pendingTx`、`pendingStatus`。保留原链与 Hub 配置，核对最终区块、回执、通道和国库实际入账。

| 结果或通知 | 处理 |
| --- | --- |
| `not_configured`、`policy_invalid`、`invalid_limits` | 核对两个不同的非零地址、策略、正数限额和布尔字符串。 |
| `below_threshold`、`delayed`、`daily_limit`、`interval` | 检查达标资产、批次和等待时间。`dry_run` 表示演练预检通过，未签名广播。 |
| `implementation_unverified`、`auth_denied`、`event_mode` | 检查链号、Hub 入口和国库设置。`collect_auth` 非零时，独立执行账号须与指定地址相同。普通归集需可读取合约流水。 |
| `gas_reserve`、`fee_cap`、`unprofitable` | 核对执行账号原生币余额、单笔费用预算和预计入库。`share_cap` 或 `advance_cap` 说明补偿超过配置限制。 |
| `sweep_sent`、`sweep_confirmed` | 前者只表示广播。后者要求最终确认并通过相应模式的归集核验。 |
| `submission_unknown`、`pending_tx`、`nonce_mismatch` | 先核对同链执行账号的交易记录，禁止盲目重试。 |
| `sweep_review`、`sweep_empty`、`sweep_failed`、`sweep_unconfirmed` | 分别表示需人工核实、未核实有效归集、回滚、超过 24 小时仍未确认。记录仍保留，同链新交易会受阻。先查回执和国库实收，只有核验成功才自动清除待核记录。 |

可选 `WEBHOOK_URL` 接收 JSON 通知。另绑 `STATE` KV 后，批次轮询按链 ID、Hub 和国库分别保存每条路径及资产的基线。地址大小写不影响归属。首次读取只记基线，`arrival` 报告后续累计收款增量，可能合并多笔到账并包含原始通道编号。切回之前的配置时沿用该配置的基线。若同一范围的累计收款倒退，整批保留原基线，需核对节点和链上记录。演练也可更新 KV 和发送通知。独立保存交易哈希和业务账目。

升级时会保留旧键 `baseline:<chainId>`。旧记录无法确定 Hub 和国库归属，系统不会自动迁移。新键 `baseline:v2:<chainId>:<hub>:<treasury>` 首次读取时已有的收款需单独核对。

私有调用方可用 `GET /status` 加 `x-status-token` 匹配 `STATUS_TOKEN` 查询内存中的最近一轮，未授权返回 404。`/internal/tick` 用 `x-internal-token` 匹配 `INTERNAL_TICK_TOKEN`，`GET` 查最近一轮，`POST` 主动触发整轮，未授权返回 401。两者均不通过 connected 网关公开。

The private Worker saves the hash before one broadcast attempt. A pending or uncertain result blocks further submissions on that chain. Check finalized receipts and treasury proceeds before retrying. Webhooks may run during rehearsal.

With `STATE` KV, the monitor keeps a baseline per chain, Hub, treasury, asset and path. Address case does not affect the key. Each scope starts with a silent read. Later `arrival` notifications report increases since the last reading for that scope, including when you switch back. If a total decreases, the whole batch retains its previous baselines. Verify the RPC and chain records before retrying.

Upgrades leave the old `baseline:<chainId>` records untouched because they lack Hub and treasury identities. Reconcile any receipts already present when the monitor first reads the new scope.
