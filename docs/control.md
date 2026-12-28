# 连接自己的执行器 · Executor control

[SelfSweep](../README.md) · [私有部署](./executor.md) · [只读网关](./gateway.md) · [控制接口](../src/control.js)

仅在需要网页或后端触发单通道归集时启用。默认 [`wrangler.jsonc`](../wrangler.jsonc) 没有执行器绑定。独立定时归集、浏览器钱包签名、只读查询均可跳过本页。

```text
浏览器或商户后端
  → HTTPS  POST /api/v1/executor/{status,preview,submit}
  → 你自己的 connected Worker
  → SELF_SWEEP  Service Binding
  → 私有 Worker  /internal/executor/{status,preview,submit}
  → SWEEP_ENGINE  MerchantSigner
```

## 1. 部署与授权 · Setup

1. 先按[私有部署](./executor.md)配置独立执行账号的公开地址并部署私有 Worker，保持 `DRY_RUN="true"`。仅用网页触发时保留 `SCHEDULED="false"`。以下命令在仓库根目录执行，使用网页下载的 `wrangler.sweep.local.jsonc`。
2. 在受信任的本地终端生成专用令牌，用密码管理器临时保管。格式为 `ssx_` 加 32 个随机字节的无填充 Base64URL 编码，共 47 个字符。将结果粘贴到第二条命令的交互提示中。只在**私有 Worker** 设置 `EXECUTOR_TOKEN`。
3. 核对 [`wrangler.connected.jsonc`](../wrangler.connected.jsonc) 的 `services[0].service` 等于私有 Worker 的 `name`，默认 `collect-sweep-private`。保留绑定名 `SELF_SWEEP`，在同一账号部署 connected Worker。

```sh
node -p "'ssx_' + require('node:crypto').randomBytes(32).toString('base64url')"
pnpm exec wrangler secret put EXECUTOR_TOKEN --config wrangler.sweep.local.jsonc
pnpm exec wrangler deploy --config wrangler.connected.jsonc
```

控制令牌可触发该执行器策略允许的实发，权限覆盖配置中的通道。**只有独立 Gas 钱包的私钥可作为 `SWEEP_PRIVATE_KEY` 存入私有 Worker。** 网页和 connected Worker 均不需要任何私钥。令牌随请求经过页面和网关，仅在自己信任的页面上使用，避免将令牌写入网址、源码、日志、截图或普通配置。对公网代理使用短期专用令牌，结束后在私有 Worker 轮换或移除 `EXECUTOR_TOKEN`。令牌没有内置过期时间，断开网页连接只会清除页面中的令牌。

## 2. 连接网址与跨域 · Origin and CORS

- 在当前通道选择私有执行器。页面由自己的 connected Worker 提供时选同源连接。使用自定义地址时，填写该 Worker 的根网址，例如 `https://sweep.example.com`，不要加 `/api/v1/executor`、查询串或片段。输入控制令牌后先查询状态，核对执行地址、链、授权、模式和演练状态。
- 默认 `CONSOLE_ORIGIN=""` 时浏览器只允许同源。若控制台另放在 `https://console.example.com`，在 connected Worker 的 `vars.CONSOLE_ORIGIN` 填这个精确来源，重新部署。只可配置一个额外来源，包含非默认端口，不带路径、尾斜杠或通配符。仅 `localhost` 和 `127.0.0.1` 可用 HTTP 本地调试。
- 跨域预检 `OPTIONS` 允许 `POST` 及 `Authorization`、`Content-Type`，成功返回 204。后端可省略 `Origin`，所有业务请求仍须带令牌。该设置仅作用于三个控制接口，只读 POST 仍要求同源。网关不开放私有健康检查、内部调度或任意签名接口。
- 自建前端须提供 [`/executor-transport.js`](../site/executor-transport.js) 并允许同源 Web Worker，参考 [CSP 配置](../site/_headers)。客户端拒绝重定向，不携带 Cookie，状态和预览超时 30 秒，提交超时 60 秒。

## 3. 三个动作 · HTTP API

统一使用 `POST`、`Authorization: Bearer <控制令牌>` 和 `Content-Type: application/json`。请求体是最多 2 KiB 的未压缩 UTF-8 JSON 对象，无额外字段或 URL 参数。响应最多 16 KiB。金额、Gas、nonce 和链上时间 `deadline` 用十进制字符串，金额以各资产最小单位计。

| 路径 | 请求 | 返回与检查 |
| --- | --- | --- |
| `/api/v1/executor/status` | 下列七项必填 | 核对 `account`、`dryRun`、`scheduled`、`mode`、`gasMode`、`gasBalance`、`gasReserveX`、`threshold`、`maxAdvanceWei`、`maxShareBps`。`registered` 表示通道在私有配置内，`authorized` 表示链上允许该账号归集。若有 `pendingTx`，先核对该笔交易和 `pendingStatus`。 |
| `/api/v1/executor/preview` | 相同七项，策略须与实际配置一致 | 仅模拟。单个通道须独立达到门槛，授权、余额、nonce、费用和合约模拟都要通过。返回计划及 `planId`、`validUntil`、`deadline`。 |
| `/api/v1/executor/submit` | 原七项加上预览返回的上述三项 | 仅实发模式可用。服务重新核验计划和限制，通过才会请求签名与广播。成功返回 `{"ok":true,"hash":"0x…"}`，随后须核对最终回执及国库实收。 |

以下是测试链状态查询的请求体示例。替换为自己配置的国库和路径。`chainId` 为整数，`hub`、`token` 取所选网络的[公开配置](./gateway.md)，原生币用零地址。`path` 在本地用完整、区分大小写的通道编号生成，这里对应 `demo-000001`。

```json
{
  "chainId": 78756,
  "hub": "0xC8E7104416d30Bd58782D373EC59B4D4066fc8f1",
  "token": "0x0000000000000000000000000000000000000000",
  "treasury": "0x1111111111111111111111111111111111111111",
  "path": "0x54f189051460854b0fe46924577c6a48852cb1ff28fbad685b07fbc294b9e125",
  "mode": "lean",
  "gasMode": "manual"
}
```

预览时先核对 `address`、`balance`、`paid`、`logic` 和执行账号。`fee` 在普通模式表示预计协议费，精简零补偿时为零，精简补偿时为按报价扣除的收款资产。`net` 是预计入库，`minPayout` 是按当前余额和最大扣款算出的保守值。网络费预算另算，单位为 wei，计算式是 `gas × gasPrice + extraWei`。补偿额 `gasAdvance` 只按预估执行 Gas 计算。换币时另核对 `router`、`pair`、`maxTokenIn` 和 `minOut`，详见[补偿限制](./executor.md#compensation)。

### 前端示例 · Browser integration

以下模块复用仓内的[请求客户端](../site/executor-client.js)和[计划校验](../site/executor-plan.js)，供前端打包使用。`inspect` 只查询和预览，输入令牌从运行时取得。示例仅定义提交函数，必须在使用者审核并明确确认后单独调用。

```js
import { createReader } from './site/chain-read.js'
import { testnet as network } from './site/networks.js'
import { executorRequest } from './site/executor-client.js'
import { executorBody, readExecutorStatus, readExecutorPlan } from './site/executor-plan.js'

export async function inspect({ base, accessToken, treasury, order, expectedAccount }) {
  const session = createReader(network)
  const snapshot = await session.readSnapshot({ treasury, order })
  const request = (action, body) => executorRequest({ base, token: accessToken, action, body })
  const target = { network, snapshot }
  const initial = executorBody({ ...target, mode: 'lean', gasMode: 'manual' })
  const status = readExecutorStatus(await request('status', initial), target)
  if (status.account.toLowerCase() !== expectedAccount.toLowerCase() ||
      !status.registered || !status.authorized || status.pendingTx) {
    throw new Error('check-executor')
  }
  const body = executorBody({ ...target, mode: status.mode, gasMode: status.gasMode })
  const plan = await readExecutorPlan(await request('preview', body), { session, snapshot, status })
  let used = false
  return {
    plan,
    submitAfterReview(approvedPlanId) {
      const { planId, validUntil, deadline } = plan
      if (used || plan.dryRun || approvedPlanId !== planId ||
          validUntil <= Math.floor(Date.now() / 1000)) throw new Error('check-plan')
      used = true
      return request('submit', { ...body, planId, validUntil, deadline: String(deadline) })
    }
  }
}
```

`validUntil` 是整数 Unix 秒，计划有效期最多 90 秒。`deadline` 是换币截止时间，无换币时为 `"0"`。提交时原样回传 `planId`、`validUntil` 和 `deadline`，不上传整份预览、签名数据或自选收款人。控制台提交不等定时批次的延迟，仍受同链待核交易、UTC 日次数和最小间隔限制。状态查询和预览不发起新交易，但可能查验旧回执并发送通知。

## 4. 失败与待核交易 · Recovery

- **400 / 405 / 413 / 415** 核对路径、字段、请求方法、体积和编码。
- **401 / 403** 检查令牌、`control_disabled`、`origin-mismatch` 或 `preflight-denied`。**404 / 503** 先核对是否部署了 connected 版本及其绑定。
- **409** 按 `error` 处理。`dry_run` 只允许观察。`policy_mismatch`、`channel_unlisted` 或 `auth_denied` 需要核对私有配置和授权。`preview_expired`、`stale_plan`、`quote_expired` 需要刷新快照，重新预览并确认。
- 遇到 `pending_tx`、`executor_busy`、`nonce_mismatch` 或提交后出现超时、断线、`submission_unknown`、`executor-unknown`，**不要自动重发**。先查状态中的在途哈希、同链执行账号 nonce、回执和国库实收。预览或状态查询遇到 502 则先核对绑定和 RPC。

<a id="managed"></a>
## 5. SP 代归集单独登记 · Managed collection

**先登记，再转入。** 选择 [SP 代归集](../site/managed.js)不会自动提交。核对当前通道，点击「登记」直接提交。页面和服务端自动核验网络与地址。确认已列入服务后，再把通道或订单二维码交给付款方，或用钱包直付。水龙头给国库领币不产生通道收款。避免多个执行方同时处理同一通道。

登记要求 `collectAuth` 为零地址，通道编号为 4 至 40 个英文字母、数字、下划线或连字符，不能是 `0x` 开头的十六进制串。网页通过官方 `GET /v1/chains?project=imputations` 核对已启用的网络、Hub 和资产，随后向官方 `POST /v1/orders` 提交 `kind="channel"`、`chain_id`、`treasury`、`channel` **原始编号**和 `token` 资产地址。此流程不需要控制令牌、钱包连接或私钥。

SP 测试链的代币在界面上显示为 `TUSDT`，官方清单的名称也可以是 `Test_usdt`。两者都必须匹配链号 `78756`、代币地址 `0x7B14492FBb6Aa8ADE9BDFf6fdFe8BeF5a4a1291d` 和 18 位精度。通道用合约地址登记。

创建或复用登记后核对 `listed`。`pending` 且 `listed=false` 表示尚未列入服务。服务跟进后续新增收款，可能从收款中扣除补偿。登记结果不能证明已归集，仍须核对链上回执。遇到结果不明，先查询已有记录再决定下一步。
