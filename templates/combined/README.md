# Stapleport Collect · 合并部署 · Combined

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep/tree/main/templates/combined)

默认使用一个 Worker。查询路由和签名管理在应用内隔离，共用同一个部署和权限边界。需要独立隔离查询服务时，请选拆分部署。

One Worker handles reads and scheduled sweeps. Routes are separated in code but share one deployment and its permissions. For separate Worker permissions use the split templates.

## 配置与启用

1. 选择自己的 Cloudflare 账号，使用新的 Worker 名称。把能签名的普通钱包公开地址填入 `ADMIN_ADDRESS`。请注意该地址可能出现在生成的仓库中。
2. 在 Cloudflare 的 Secret 中填入 `SWEEP_PRIVATE_KEY`，使用含 0x 前缀的独立执行钱包私钥。也可部署后在设置的「变量和机密」添加。不要使用管理钱包或国库私钥。请勿向 Collect、代码仓库、普通变量或日志提交私钥。
3. 在 [Collect 归集控制台](https://collect.stapleport.com/#/selfhosted/console) 填入 Worker HTTPS 地址，使用管理钱包签名查看执行地址。核对链及地址后给执行钱包转入少量原生币支付 Gas，并检查国库的归集授权。
4. 新实例默认暂停。核对国库、链、代币、完整通道标识和门槛，签名保存后每五分钟演练。需有达到门槛的余额。15 分钟内演练成功且 Gas 和授权检查通过后，另行签名启用实发。每次发交易前仍会预检。
5. 首次保存固定国库。更新同一 Worker 会保留状态。迁移前请先签名暂停旧实例并核对在途交易。关闭网页或清空地址不会停机。

## Setup

1. Use a fresh Worker name in your Cloudflare account. Set `ADMIN_ADDRESS` to the public address of an EOA you can sign with. This address may appear in the generated repository.
2. Set `SWEEP_PRIVATE_KEY` only as a Cloudflare Secret, during setup or later under Settings → Variables and Secrets. Use a separate executor key including 0x. Never use a manager or treasury key. Keep keys out of Collect, source files, plain variables and logs.
3. Enter the Worker HTTPS URL in the [Collect sweep console](https://collect.stapleport.com/#/selfhosted/console). Sign with the manager to inspect the executor. Verify the address and network before funding gas. Check the treasury’s collection permissions.
4. New instances start paused. Review the treasury, network, token, full channel IDs and threshold. Sign to schedule dry runs every five minutes. The balance must reach the threshold. Going live requires a separate signature after a successful dry run within 15 minutes and gas and authorization checks. Each transaction is checked again before submission.
5. The first rule pins the treasury. Redeploying the same Worker retains state. Pause the old instance and check pending transactions before switching. Closing Collect or clearing a URL leaves scheduled work running.

The signed management endpoint is `/api/v1/sweep-admin`. Public health at `/api/health` returns capabilities and operating flags only. Management requires a Collect frontend version that supports the sweep console. The default limits allow one transaction per run and up to 24 per day on a chain, with a gas price ceiling of 50 gwei and a network fee ceiling of 0.01 native coin per transaction.
