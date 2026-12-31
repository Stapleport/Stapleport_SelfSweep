# Collect 自托管 / Self-hosted Collect

在 [Collect 配置生成器](https://collect.stapleport.com/#/selfhosted/config) 中选定链、最终收款地址、独立执行钱包和通道范围。默认每五分钟演练一次，仅检查原生币。收 ERC-20 时在 MIN_SWEEP 中用代币合约地址设置门槛。保存生成的 JSON 到仓库根目录的 wrangler.sweep.local.jsonc。此脚本读取标准 JSON，请勿加入注释。不要把私钥写进配置。

Use the [Collect generator](https://collect.stapleport.com/#/selfhosted/config) to choose networks, a treasury, a separate executor wallet and channels. Dry runs check native funds every five minutes by default. Add ERC-20 contract addresses to MIN_SWEEP to check tokens. Save the generated JSON as wrangler.sweep.local.jsonc in the repository root. Use plain JSON without comments. Keep signing keys out of the file.

若线上生成器尚未更新，可直接复制本包的 wrangler.sweep.jsonc 为 wrangler.sweep.local.jsonc。填写 TREASURY、EXECUTOR_ADDRESS 和 CHAIN_IDS，将示例 CHANNEL_ORDERS 换成真实通道标识。按前缀扫描时清空 CHANNEL_ORDERS，再设置 CHANNEL_SECRET、CHANNEL_FROM 和 CHANNEL_TO。保留 DRY_RUN 为 "true"。

If the hosted generator has not been updated, copy wrangler.sweep.jsonc to wrangler.sweep.local.jsonc. Set TREASURY, EXECUTOR_ADDRESS and CHAIN_IDS. Replace the example CHANNEL_ORDERS with your exact channel IDs. For a range, clear CHANNEL_ORDERS and set CHANNEL_SECRET, CHANNEL_FROM and CHANNEL_TO. Leave DRY_RUN at "true".

## 部署 / Deploy

Use Node.js 22.19+ and the repository's pnpm version. Check your Cloudflare account and the Worker names below before deploying. The command updates existing Workers with those names. Use one scheduler per channel.

先核对 Cloudflare 账号和下方 Worker 名称。命令会更新同名服务，同一批通道只运行一个调度器。先在仓库根目录安装依赖并登录。

```sh
pnpm install --frozen-lockfile
pnpm exec wrangler login
```

Choose **one** deployment command, then enter the public base URL(s) in [Collect](https://collect.stapleport.com/#/serverless/dev). Omit API paths. 选一条命令部署，回到「开发接入」填写公开服务的根地址，点击「检查并应用」。

| 方式 / Mode | 命令 / Command | 查询 / Reads | 执行 / Executor |
| --- | --- | --- | --- |
| 合并 / Combined | `node scripts/deploy-collect.mjs` | collect-service | 同一网址，自动填入 / Same URL, filled automatically |
| 拆分 / Split | `node scripts/deploy-collect.mjs --split` | collect-read | collect-service |

合并版一次请求检查查询和执行配置。拆分版的 collect-read 没有执行器绑定。两种模式都先部署无公网入口的 collect-sweep-private，再部署公开服务。切换回合并版时原 collect-read 仍保留，按需在 Cloudflare 管理。默认仓库部署按钮只部署演示站。

Combined mode checks both capabilities with one HTTP request. Split mode gives collect-read no executor binding. Both commands deploy collect-sweep-private without public routes first, followed by the public endpoint(s). Switching back to combined leaves any existing collect-read deployment in place. The repository's default Cloudflare button deploys the standalone demo only.

## 接口和实发 / Endpoints and live operation

- `GET /api/health` exposes the endpoint role and only the configured, scheduled and dryRun flags from the private service. This is a configuration check. Verify actual results in private logs and on-chain receipts.
- `GET /api/chains` lists the supported networks and hubs. `POST /api/contract/call` supports allowlisted Imputations reads. `POST /api/rpc` supports only the channel code check. Reads use the latest block. Check finality independently before fulfillment. Set optional RPC_URL_<id> overrides on the relevant Worker, never in a browser request.
- The combined and executor endpoints retain the [authenticated control API](control.md). The Collect form sends no credentials and only checks status. The private cron scans the configured channels even with the page closed. Saving or clearing URLs does not change cron, copy new orders or initiate a transfer.
- Check permissions, channel IDs, funds for gas and dry-run results. Follow the [private executor guide](executor.md) to configure the separate signer, explicitly set DRY_RUN to "false" and rerun the selected deployment command. Never use the treasury key.

页面只检查配置。新增订单需落在执行器已配置的扫描范围内，关闭网页不影响调度，恢复默认查询也不会暂停后台任务。发货前独立核对链上最终性。实发前核对权限、通道、Gas 和演练结果，按[私有执行器指南](executor.md)配置独立签名钱包，明确把 DRY_RUN 设为 "false" 并重新执行所选部署命令。勿使用国库私钥。
