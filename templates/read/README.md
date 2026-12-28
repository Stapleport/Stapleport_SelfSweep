# Stapleport Collect · 只读查询 · Read only

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep/tree/main/templates/read)

本模板仅提供查询。无需管理地址，切勿添加私钥。没有定时任务或签名服务。管理自动归集请打开执行端 Worker 的生产域名。选择拆分版，将此 Worker 的 HTTPS 地址填入查询端。仅查账时可留空执行端。

Read-only Worker without a scheduler or signer. No manager address is required. Never add a private key. Open the executor Worker’s production URL to manage automatic sweeps. Select Split and paste the HTTPS URL under reads. Leave the executor blank for reads only.

Public endpoints include `GET /api/health`, `GET /api/chains`, `POST /api/contract/call` and `POST /api/rpc`. Only supported read calls on configured networks are accepted.
