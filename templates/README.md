# Stapleport Collect · Cloudflare

## 默认合并版 · Combined

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep/tree/main/templates/combined)

[部署说明 · Setup](combined/README.md)

部署一个 Worker，回填一个 HTTPS 地址。查询和执行共用部署权限。

Deploy one Worker and use its HTTPS URL for both services. Reads and execution share deployment permissions.

## 高级拆分版 · Advanced split deployment

| 服务 · Service | 部署 · Deploy |
| --- | --- |
| [只读查询 · Read only](read/README.md) | [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep/tree/main/templates/read) |
| [定时归集 · Executor](executor/README.md) | [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep/tree/main/templates/executor) |

分别部署两个 Worker。只在执行端配置管理地址和执行钱包。

Deploy two Workers separately. Configure the manager address and executor wallet on the executor only.

## 首次设置 · First setup

1. 合并版或执行端一键部署时，只需在 `ADMIN_ADDRESS` 填入自己能签名的普通钱包公开地址（`0x` 后接 40 位十六进制数）。在钱包中点「复制地址」，切勿填写私钥或助记词。Worker 用这个地址逐项验签，不建立登录会话。
2. 新实例默认暂停。部署脚本自动访问 `/api/health` 唤醒签名服务。新实例首次初始化时，Worker 随机生成独立执行钱包，将私钥保存在你自己 Cloudflare 账号下的签名 Durable Object 私有存储中，用于定时归集。若唤醒延迟，首次连接或定时任务会完成初始化。重新部署同一实例会沿用原钱包。在 [Collect 归集控制台](https://collect.stapleport.com/#/selfhosted/console) 用管理钱包签名查看已生成的执行地址。
3. 首次导出时，设置独立的备份密码并用管理钱包签名创建加密的 V3 Keystore 备份。浏览器用密码派生加密密钥并发给你的 Worker 生成备份。密码不会发送，也无法找回。密码仅保护备份文件，请限制 Cloudflare 存储和部署权限。下载备份文件，与密码分开保管，离线恢复时两者都需要。Worker 保留原始加密文件，管理员可再次签名下载。备份后再给执行钱包充少量 Gas，确认国库、链和币种后签名开启归集。

如需改用自备执行钱包，先备份原钱包。部署后可手动在 Cloudflare Secret 中设置 `SWEEP_PRIVATE_KEY`（`0x` 后接 64 位十六进制数），Worker 优先使用此 Secret。只用单独备份、仅存少量 Gas 的执行钱包，严禁使用管理或国库私钥。控制台不能导出手动配置的私钥或其备份。

1. For the combined Worker or executor, only `ADMIN_ADDRESS` is required at deployment. Use **Copy address** in a wallet you can sign with (EOA). Paste the public address (`0x` plus 40 hex digits). Never paste a private key or seed phrase. The Worker verifies a separate signature for each admin action and creates no login session.
2. New instances start paused. The deployment script calls `/api/health` to wake the signing service. On first initialization, the Worker randomly generates a dedicated executor wallet and keeps its private key in the signing Durable Object’s private storage in your Cloudflare account for scheduled sweeps. If activation is delayed, the first connection or scheduled run completes initialization. Redeploying the same instance retains the wallet. In the [Collect sweep console](https://collect.stapleport.com/#/selfhosted/console), sign with the manager wallet to view the existing executor address.
3. On first export, choose a separate backup password and sign with the manager wallet to create an encrypted V3 Keystore backup. Your browser derives the backup encryption key locally and sends that key to your Worker to encrypt the file. The password protects only the file. Restrict Cloudflare storage and deployment access. The password never reaches the Worker and cannot be recovered. Download the backup file. Store it separately from the password. You need both for offline recovery. The Worker retains the original encrypted file, which the manager can download again with a fresh signature. Back up first, then fund the executor with a little gas. Review the treasury, networks and assets before signing to enable sweeps.

Back up the original wallet before switching. After deployment, advanced users can manually set `SWEEP_PRIVATE_KEY` (`0x` plus 64 hex digits) as a Cloudflare Secret. The Worker gives this Secret priority over the generated wallet. Use a dedicated executor wallet with your own backup and only a small gas balance. Never use a manager or treasury key. The console cannot export a manually supplied key or a backup of it.

## Maintenance

Cloudflare copies only the selected subdirectory. Each template includes its own Wrangler configuration, lock file, registry and local dependencies. Keep the read handlers in combined and read synchronized. Keep the signing, scheduler and console protocol sources in combined and executor synchronized. The repository root deploys the standalone demo.
