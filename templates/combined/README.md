# Stapleport Collect · 合并部署 · Combined

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep/tree/main/templates/combined)

默认使用一个 Worker。查询路由和签名管理在应用内隔离，共用同一个部署和权限边界。需要独立隔离查询服务时，请选拆分部署。

One Worker handles reads and scheduled sweeps. Routes are separated in code but share one deployment and its permissions. For separate Worker permissions use the split templates.

## 配置与启用

1. 选择自己的 Cloudflare 账号，使用新的 Worker 名称。把能签名的普通钱包公开地址填入 `ADMIN_ADDRESS`。请注意该地址可能出现在生成的仓库中。
2. 在 Cloudflare 的 Secret 中填入 `SWEEP_PRIVATE_KEY`，使用含 0x 前缀的独立执行钱包私钥。也可部署后在设置的「变量和机密」添加。不要使用管理钱包或国库私钥。请勿向 Collect、代码仓库、普通变量或日志提交私钥。
3. 在 [Collect 归集控制台](https://collect.stapleport.com/#/selfhosted/console) 填入 Worker HTTPS 地址，使用管理钱包签名查看执行地址。核对链及地址后给执行钱包转入少量原生币支付 Gas，并检查国库的归集授权。
4. 新实例默认暂停。确认国库（默认管理地址或收款单国库）、链与币种后签名开启，零余额也可开启。执行前仍检查门槛、Gas、归集授权与交易模拟。高级设置可调整门槛、频率和费用限制，添加手工通道或选择仅演练。
   - 一个实例可设 12 组链和币种。默认每 5 分钟轮查一组有通道的配置，按余额最高的至多 10 个通道合计判断门槛（默认 0.01 个所选币种）。每轮最多发一笔，每链默认每天最多 24 笔。
   - 默认授权当前浏览器为自托管收款页的匹配新单登记通道哈希。演示前缀、插件订单和外部系统订单需手工添加。每组最多自动登记 200 个，另可手填 200 个。暂停会停止登记和扫描。关闭自动登记后，既有通道仍在对应范围内参与归集。
5. 首次保存固定国库。更新同一 Worker 会保留状态。迁移前请先签名暂停旧实例并核对在途交易。关闭网页或清空地址不会停机。

## Setup

1. Use a fresh Worker name in your Cloudflare account. Set `ADMIN_ADDRESS` to the public address of an EOA you can sign with. This address may appear in the generated repository.
2. Set `SWEEP_PRIVATE_KEY` only as a Cloudflare Secret, during setup or later under Settings → Variables and Secrets. Use a separate executor key including 0x. Never use a manager or treasury key. Keep keys out of Collect, source files, plain variables and logs.
3. Enter the Worker HTTPS URL in the [Collect sweep console](https://collect.stapleport.com/#/selfhosted/console). Sign with the manager to inspect the executor. Verify the address and network before funding gas. Check the treasury’s collection permissions.
4. New instances start paused. Review the treasury (manager or payment request by default), networks and assets. Sign to enable sweeps even with zero funds. Each transaction still requires sufficient funds and gas, permission and successful simulation. Advanced settings include thresholds, frequency, fees, manual channels and optional dry runs.
   - Set up to 12 network and asset pairs. By default, the executor checks one populated pair every five minutes in rotation. The threshold defaults to 0.01 units of the selected asset across up to 10 channels with the highest balances.
   - By default one authorized browser registers channel hashes for matching orders on Collect’s self-hosted payment pages. Add demo, plugin and external orders manually. Each pair supports 200 registered and 200 manual channels. Pausing stops registration and scanning. Turning off new registrations keeps existing channels in scope.
5. The first rule pins the treasury. Redeploying the same Worker retains state. Pause the old instance and check pending transactions before switching. Closing Collect or clearing a URL leaves scheduled work running.

Manager signatures authorize `/api/v2/sweep-admin`. A separate browser key can only append a matching channel via `/api/v2/sweep-channel`. Public health at `/api/health` returns capabilities and operating flags only. Management requires a Collect frontend version that supports the sweep console. The default limits allow one transaction per run and up to 24 per day on a chain, with a gas price ceiling of 50 gwei and a network fee ceiling of 0.01 native coin per transaction.
