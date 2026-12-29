# Stapleport Collect · 合并部署 · Combined

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep/tree/main/templates/combined)

默认使用一个 Worker。查询路由和签名管理在应用内隔离，共用同一个部署和权限边界。需要独立隔离查询服务时，请选拆分部署。

One Worker handles reads and scheduled sweeps. Routes are separated in code but share one deployment and its permissions. For separate Worker permissions use the split templates.

## 配置与启用

1. **只填管理钱包公开地址。** 在自己的 Cloudflare 账号下使用新的 Worker 名称。一键部署只需配置 `ADMIN_ADDRESS`。打开自己能签名的普通钱包（EOA），点「复制地址」，粘贴完整的公开地址（`0x` 后接 40 位十六进制数）。该地址可能出现在生成的仓库中。**切勿填写私钥或助记词。** Worker 用该地址验证每项管理操作的单独签名，不建立登录会话。
2. **打开独立控制台。** 直接访问合并版 Worker 的 HTTPS 生产域名（根路径 `/`），无需回到官网。任何人都可免签查看和刷新执行地址、国库、归集规则、通道数量、Gas 余额、归集权限、运行结果和交易回执。部署脚本自动访问 `/api/health` 唤醒签名服务。新实例首次初始化时，Worker 随机生成独立执行钱包，将私钥保存在你自己 Cloudflare 账号下的签名 Durable Object 私有存储中，用于定时归集。若唤醒延迟，首次连接或定时任务会完成初始化。重新部署同一实例会沿用原钱包。
3. **使用真实资产前先备份。** 仅体验 SP 测试链 78756 时可跳过备份，直接在控制台为执行钱包领取测试 Gas。首次导出时，设置独立的备份密码并用管理钱包签名创建加密的 V3 Keystore 备份。浏览器在本地用密码派生备份加密密钥，只将派生密钥发给你的 Worker 用于生成备份。备份密码仅保护文件，请限制 Cloudflare 存储和部署权限。密码不会发送给 Worker，丢失后无法找回。下载备份文件，与密码分开保管。离线恢复时，用支持 V3 Keystore 的钱包导入文件并输入原密码。Worker 保留原始加密文件，管理员可再次签名下载同一份文件。备份完成后，核对链和执行地址，给执行钱包转入少量原生币支付 Gas，并检查国库的归集授权。
4. 新实例默认暂停。确认国库（默认管理地址，官网也可带入收款单国库）、链与币种后签名开启，零余额也可开启。执行前仍检查门槛、Gas、归集授权与交易模拟。高级设置可调整门槛、频率和费用限制，添加手工通道或选择仅演练。
   - 一个实例可设 12 组链和币种。默认每 5 分钟轮查一组有通道的配置，按余额最高的至多 10 个通道合计判断门槛（默认 0.01 个所选币种）。每轮最多发一笔，每链默认每天最多 24 笔。
   - 授权独立控制台所在的浏览器后，可登记通道，在 SP 测试链（78756）发 1 USDSP 测试款。独立控制台不会同步官网新单。演示前缀、插件订单和外部系统订单需手工添加。每组最多自动登记 200 个，另可手填 200 个。暂停会停止登记和扫描。关闭自动登记后，既有通道仍在对应范围内参与归集。
5. 首次保存固定国库。更新同一 Worker 会保留状态。迁移前请先签名暂停旧实例并核对在途交易。关闭网页或清空地址不会停机。

### 可选 · 在官网接入

如需自动登记官网自托管收款页的匹配新单，打开 [Collect 归集控制台](https://collect.stapleport.com/#/selfhosted/console)，填入合并版 Worker 的生产域名，检查并应用后，在官网授权该浏览器。没有内置控制台的旧版也可从这个入口管理归集。

每个实例同一时间只能授权一个网站来源和一个浏览器登记新单。即使使用同一个浏览器，官网和 Worker 也是两个来源。切换来源或浏览器时，须选择替换原授权并用管理钱包签名。原授权随即失效。

### 高级选项 · 自备执行钱包

如需改用自备执行钱包，**切换前先备份原钱包**。部署后在 Cloudflare 的「设置 → 变量和机密」中手动添加 `SWEEP_PRIVATE_KEY`，类型选 Secret。Worker 优先使用此 Secret。值为执行钱包私钥（`0x` 后接 64 位十六进制数）。控制台不能导出手动配置的私钥或其备份。请自行备份，仅留少量 Gas。严禁使用管理钱包或国库私钥。请勿向 Collect、代码仓库、普通变量或日志提交私钥。

## Setup

1. **Enter only the manager’s public address.** Choose a fresh Worker name in your Cloudflare account. One-click deployment requires only `ADMIN_ADDRESS`. Open a wallet you can sign with (EOA), select **Copy address** and paste the full public address (`0x` plus 40 hex digits). It may appear in the generated repository. **Never enter a private key or seed phrase.** The Worker uses this address to verify a separate signature for each admin action. It creates no login session.
2. **Open the built-in console.** Visit the combined Worker’s production HTTPS URL at `/`. You can complete setup there without visiting Collect. Anyone can view and refresh the executor and treasury addresses, sweep rules, channel counts, gas balances, permissions, results and transaction receipts without signing. The deployment script calls `/api/health` to wake the signing service. On first initialization, the Worker randomly generates a dedicated executor wallet and keeps its private key in the signing Durable Object’s private storage in your Cloudflare account for scheduled sweeps. If activation is delayed, the first connection or scheduled run completes initialization. Redeploying the same instance retains the wallet.
3. **Back up before using real funds.** For a trial on SP testnet 78756 only, you can skip the backup and claim test gas for the executor in the console. On first export, choose a separate backup password and sign with the manager wallet to create an encrypted V3 Keystore backup. Your browser derives the backup encryption key locally and sends that key to your Worker to encrypt the file. The password protects only the file. Restrict Cloudflare storage and deployment access. The password never reaches the Worker and cannot be recovered. Download the backup file and store it separately from the password. To recover offline, import the file into a wallet that supports V3 Keystore and enter the original password. The Worker keeps the original encrypted file. The manager can sign again to download the same file. After backing up, verify the network and executor address, transfer a small amount of native coin to the executor for gas and check the treasury’s collection permissions.
4. New instances start paused. Review the treasury (defaults to the manager address or the treasury from a payment request on Collect), networks and assets. Sign to enable sweeps even with zero funds. Each transaction still requires sufficient funds and gas, permission and successful simulation. Advanced settings include thresholds, frequency, fees, manual channels and optional dry runs.
   - Set up to 12 network and asset pairs. By default, the executor checks one populated pair every five minutes in rotation. The threshold defaults to 0.01 units of the selected asset across up to 10 channels with the highest balances.
   - Once authorized, your browser can register channels in the built-in console and send a 1 USDSP test payment on SP testnet (78756). The console does not sync new orders from the Collect site. Add demo, plugin and external orders manually. Each pair supports 200 registered and 200 manual channels. Pausing stops registration and scanning. Turning off new registrations keeps existing channels in scope.
5. The first rule pins the treasury. Redeploying the same Worker retains state. Pause the old instance and check pending transactions before switching. Closing the console or clearing a URL leaves scheduled work running.

### Optional · Connect on Collect

To register matching new orders automatically on Collect’s self-hosted payment pages, open the [Collect sweep console](https://collect.stapleport.com/#/selfhosted/console). Enter the combined Worker’s production domain, select **Check and apply**, then authorize your browser on Collect. This entry point also supports older deployments without a built-in console.

Each instance allows one browser on one origin to register new orders at a time. Collect and your Worker are separate origins even in the same browser. To switch origins or browsers, explicitly confirm the replacement and sign with the manager wallet. This revokes the previous authorization.

### Advanced option · Bring your own executor wallet

**Back up the original wallet before switching** to a dedicated executor wallet of your own. After deployment, manually add `SWEEP_PRIVATE_KEY` as a Secret under Cloudflare Settings → Variables and Secrets. The Worker gives this Secret priority over the generated wallet. Enter the executor private key (`0x` plus 64 hex digits). The console cannot export a manually supplied key or a backup of it. Keep your own backup and only a small gas balance. Never use a manager or treasury key. Keep private keys out of Collect, repositories, plain variables and logs.

## 接口与默认限制 · API and default limits

当 `/api/health` 返回 `executor.publicReport: true` 时，独立控制台和官网通过 `GET /api/v2/sweep-status/:chainId` 免签读取国库、归集设置和限额、通道数量、执行状态、最近结果与回执、Gas 余额和归集权限。首次设置前按请求的链查询，保存后按已配置的链查询。结果最多缓存 15 秒。

`GET /api/v2/sweep-public` 仍提供执行地址、运行模式和各链 Gas 余额与归集权限的概览。连接旧版 v2 时，控制台会尝试免签读取概览。若缺少接口，请更新原 Worker，或主动选择签名管理。普通刷新不会自动请求签名。

查看手工通道原文、其他浏览器的登记公钥等敏感信息，创建或下载加密备份，修改设置、启停归集或变更浏览器授权，都要用管理钱包逐项签名授权 `/api/v2/sweep-admin`。公开接口不返回备份或私钥。浏览器的独立密钥只能通过 `/api/v2/sweep-channel` 追加匹配的通道。`/api/health` 只公开服务能力及运行标志。默认每轮最多发一笔，每链每天最多 24 笔，Gas 价格上限为 50 gwei，单笔网络费上限为 0.01 个原生币。

When `/api/health` reports `executor.publicReport: true`, the built-in console and Collect use `GET /api/v2/sweep-status/:chainId` without a signature. The report includes the treasury, sweep settings and limits, channel counts, executor status, recent results and receipts, gas balances and sweep permissions. It covers the requested network before setup and the saved networks afterward. Results may be cached for up to 15 seconds.

`GET /api/v2/sweep-public` still provides an overview of the executor address, operating mode, gas balances and sweep permissions by network. For older v2 deployments, the console tries this overview without signing. If an endpoint is missing, update the existing Worker or choose to sign for legacy management. Refreshing never triggers a signature request.

Sign each `/api/v2/sweep-admin` request with the manager wallet to view sensitive details such as manual channel IDs or another browser’s registration public key, create or download an encrypted backup, change settings, start or pause sweeps, or change browser authorization. Public endpoints never return backups or private keys. A separate browser key can only append a matching channel via `/api/v2/sweep-channel`. Public health at `/api/health` returns capabilities and operating flags only. The default limits allow one transaction per run and up to 24 per day on a chain, with a gas price ceiling of 50 gwei and a network fee ceiling of 0.01 native coin per transaction.
