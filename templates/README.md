# Stapleport Collect · Cloudflare

## 默认合并版 · Combined

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep/tree/main/templates/combined)

[部署说明 · Setup](combined/README.md)

部署一个 Worker，打开它的 HTTPS 生产域名即可进入独立归集控制台。查询和执行共用部署权限。

Deploy one Worker and open its production HTTPS URL for the built-in sweep console. Reads and execution share deployment permissions.

## 高级拆分版 · Advanced split deployment

| 服务 · Service | 部署 · Deploy |
| --- | --- |
| [只读查询 · Read only](read/README.md) | [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep/tree/main/templates/read) |
| [定时归集 · Executor](executor/README.md) | [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep/tree/main/templates/executor) |

分别部署两个 Worker。只在执行端配置管理地址和执行钱包。打开执行端的 HTTPS 生产域名进入独立归集控制台。

Deploy two Workers separately. Configure the manager address and executor wallet on the executor only. Open the executor’s production HTTPS URL for the built-in sweep console.

## 首次设置 · First setup

1. 合并版或执行端一键部署时，只需在 `ADMIN_ADDRESS` 填入自己能签名的普通钱包公开地址（`0x` 后接 40 位十六进制数）。在钱包中点「复制地址」，切勿填写私钥或助记词。Worker 用这个地址逐项验签，不建立登录会话。
2. 新实例默认暂停。部署脚本自动访问 `/api/health` 唤醒签名服务。新实例首次初始化时，Worker 随机生成独立执行钱包，将私钥保存在你自己 Cloudflare 账号下的签名 Durable Object 私有存储中，用于定时归集。若唤醒延迟，首次连接或定时任务会完成初始化。重新部署同一实例会沿用原钱包。打开合并版或执行端的根路径 `/` 即可进入独立控制台。任何人都可免签查看和刷新执行地址、国库、归集规则、通道数量、Gas 余额、归集权限、运行结果和交易回执。
3. 仅体验 SP 测试链 78756 时可跳过备份。使用真实资产前请先备份。首次导出时，设置独立的备份密码并用管理钱包签名创建加密的 V3 Keystore 备份。浏览器用密码派生加密密钥并发给你的 Worker 生成备份。密码不会发送，也无法找回。密码仅保护备份文件，请限制 Cloudflare 存储和部署权限。下载备份文件，与密码分开保管，离线恢复时两者都需要。Worker 保留原始加密文件，管理员可再次签名下载。备份后再给执行钱包充少量 Gas，确认国库、链和币种后签名开启归集。

如需改用自备执行钱包，先备份原钱包。部署后可手动在 Cloudflare Secret 中设置 `SWEEP_PRIVATE_KEY`（`0x` 后接 64 位十六进制数），Worker 优先使用此 Secret。只用单独备份、仅存少量 Gas 的执行钱包，严禁使用管理或国库私钥。控制台不能导出手动配置的私钥或其备份。

1. For the combined Worker or executor, only `ADMIN_ADDRESS` is required at deployment. Use **Copy address** in a wallet you can sign with (EOA). Paste the public address (`0x` plus 40 hex digits). Never paste a private key or seed phrase. The Worker verifies a separate signature for each admin action and creates no login session.
2. New instances start paused. The deployment script calls `/api/health` to wake the signing service. On first initialization, the Worker randomly generates a dedicated executor wallet and keeps its private key in the signing Durable Object’s private storage in your Cloudflare account for scheduled sweeps. If activation is delayed, the first connection or scheduled run completes initialization. Redeploying the same instance retains the wallet. Open `/` on the combined Worker or executor. Anyone can view and refresh the executor and treasury addresses, sweep rules, channel counts, gas balances, permissions, results and transaction receipts without signing. You can finish setup without visiting Collect.
3. Backup is optional only for a trial on SP testnet 78756. Back up before using real funds. On first export, choose a separate backup password and sign with the manager wallet to create an encrypted V3 Keystore backup. Your browser derives the backup encryption key locally and sends that key to your Worker to encrypt the file. The password protects only the file. Restrict Cloudflare storage and deployment access. The password never reaches the Worker and cannot be recovered. Download the backup file. Store it separately from the password. You need both for offline recovery. The Worker retains the original encrypted file, which the manager can download again with a fresh signature. Back up first, then fund the executor with a little gas. Review the treasury, networks and assets before signing to enable sweeps.

Back up the original wallet before switching. After deployment, advanced users can manually set `SWEEP_PRIVATE_KEY` (`0x` plus 64 hex digits) as a Cloudflare Secret. The Worker gives this Secret priority over the generated wallet. Use a dedicated executor wallet with your own backup and only a small gas balance. Never use a manager or treasury key. The console cannot export a manually supplied key or a backup of it.

## 公开信息与管理权限 · Public information and admin access

新版独立控制台和官网通过 `GET /api/v2/sweep-status/:chainId` 免签读取归集设置和运行结果。首次设置前按请求的链查询，保存后按已配置的链查询。结果最多缓存 15 秒。旧版 v2 会尝试读取 `GET /api/v2/sweep-public` 概览。若缺少接口，请更新原 Worker，或主动选择签名管理。普通刷新不会自动请求签名。

查看手工通道原文、其他浏览器的登记公钥等敏感信息，创建或下载加密备份，修改设置、启停归集或变更浏览器授权，都需要管理钱包逐项签名。公开接口不返回备份或私钥。

The new built-in console and Collect read sweep settings and results from `GET /api/v2/sweep-status/:chainId` without a signature. The report covers the requested network before setup and the saved networks afterward. Results may be cached for up to 15 seconds. For older v2 deployments, the console tries the `GET /api/v2/sweep-public` overview. If an endpoint is missing, update the existing Worker or choose to sign for legacy management. Refreshing never triggers a signature request.

Sign with the manager wallet each time you view sensitive details such as manual channel IDs or another browser’s registration public key, create or download an encrypted backup, change settings, start or pause sweeps, or change browser authorization. Public endpoints never return backups or private keys.

## 新单登记 · New order registration

每个实例只能授权一个网站来源下的一个浏览器登记新单。授权独立控制台后，可在该浏览器登记通道，在 SP 测试链（78756）发 1 USDSP 测试款。官网新单不会同步到独立控制台。

要自动登记官网自托管收款页的匹配新单，可在 [Collect 归集控制台](https://collect.stapleport.com/#/selfhosted/console) 连接服务并授权浏览器。该入口也可管理旧版服务。更换来源或浏览器须确认替换原授权，并用管理钱包签名。

Each instance authorizes one browser on one origin to register new orders. Authorize your browser in the built-in console to register channels and send a 1 USDSP test payment on SP testnet (78756). New orders on the Collect site do not sync to the built-in console.

To register matching new orders from Collect’s self-hosted payment pages automatically, connect your service and authorize your browser in the [Collect sweep console](https://collect.stapleport.com/#/selfhosted/console). This entry point also supports older deployments. To switch origins or browsers, confirm the replacement and sign with the manager wallet.

## 维护 · Maintenance

三个模板各自携带 `src/portable/collect-kit/receipts.js`。在完整仓库按[维护说明](../README.md#source-and-packaging--源码与打包)同步并检查副本，独立部署无需访问父目录。

Each template carries its own `src/portable/collect-kit/receipts.js`. Run the merchant Kit sync and check in the full checkout. A deployed template reads only its local copy.

Cloudflare 仅复制选中的模板子目录。合并版与执行端均包含控制台源码，由 `Stapleport_Web_newui/scripts/sync-worker-console.mjs` 同步。Wrangler 在部署时通过自定义构建生成页面，以静态资源形式随 Worker 发布。

Cloudflare copies only the selected subdirectory. Each template includes its own Wrangler configuration, lock file, registry and local dependencies. Keep the read handlers in combined and read synchronized. Keep the signing, scheduler and console protocol sources in combined and executor synchronized. The repository root deploys the standalone demo.

Use `Stapleport_Web_newui/scripts/sync-worker-console.mjs` to sync console sources into the combined and executor templates. A Wrangler custom build produces the console files for deployment with each Worker as static assets.
