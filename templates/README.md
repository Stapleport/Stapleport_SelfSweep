# Stapleport Collect · Cloudflare

## 默认合并版 · Combined

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep/tree/main/templates/combined)

[部署说明 · Setup](combined/README.md)

部署一个 Worker，回填一个 HTTPS 地址。查询和执行共用部署权限。新实例默认暂停。签名确认国库、链和币种即可提前开启，演练可选。

Deploy one Worker and use its HTTPS URL for both services. Reads and execution share deployment permissions. New instances start paused. Confirm the treasury, networks and assets, then sign to enable sweeps before the first deposit. Dry runs are optional.

## 高级拆分版 · Advanced split deployment

| 服务 · Service | 部署 · Deploy |
| --- | --- |
| [只读查询 · Read only](read/README.md) | [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep/tree/main/templates/read) |
| [定时归集 · Executor](executor/README.md) | [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep/tree/main/templates/executor) |

分别部署两个 Worker，私钥只在执行端设为 Cloudflare Secret。不要使用国库或管理钱包私钥。

Deploy two Workers separately. Only the executor needs a Cloudflare Secret. Never use the treasury or manager key.

## Maintenance

Cloudflare copies only the selected subdirectory. Each template includes its own Wrangler configuration, lock file, registry and local dependencies. Keep the read handlers in combined and read synchronized. Keep the signing, scheduler and console protocol sources in combined and executor synchronized. The repository root deploys the standalone demo.
