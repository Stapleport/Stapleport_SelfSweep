# 同域只读网关 · Read-only gateway

[SelfSweep](../README.md) · [直连 RPC](./rpc.md) · [私有执行器](./executor.md) · [连接执行器](./control.md) · [网关源码](../site/gateway.js)

独立版可直连所选网络的 RPC，也可用同源 Worker 统一查询。商户后端也可直接调用。网关只读公开数据，支持归集模拟，无需 API Key、钱包连接或签名。它不保存订单、不定时扫描、不代付 Gas，也不广播交易。

**以下示例均为只读查询。请勿向演示地址转账。** 本文接口只用客户端计算的通道路径，接入方负责保存原始编号、通道映射、历史快照和入账进度。在「SP 代归集」下点击当前通道的「登记」才会向官方服务发送原始通道编号，详见[登记范围](./control.md#managed)。

| 调用路径 / Endpoint | 用途 / Purpose |
| --- | --- |
| `GET /api/v1/network` | 查看默认网络、可选网络和各自的读取入口 / Network discovery |
| `POST /api/v1/channel` | 按国库和通道路径读取已最终确认的快照 / Finalized channel snapshot |
| `POST /api/v1/logs` | 分页读取国库普通归集流水 / Treasury collection records |
| `POST /rpc`、`POST /rpc/<chainId>` | 转发限定的 JSON-RPC 读取与模拟请求 / Restricted JSON-RPC |

## 1. 启动和选链 · Network discovery

在仓库根目录使用 Node.js 24（最低 22.19.0）和 pnpm 运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm run dev
```

在另一个终端设置 `BASE`。本地端口以 Wrangler 输出为准，远程使用时换成自己站点的 HTTPS 地址，末尾不加斜杠。以下命令使用 Bash、curl 和 jq。

```bash
set -o pipefail
BASE='http://127.0.0.1:8787'
curl -q -fsS --max-time 30 "$BASE/api/v1/network" |
  jq '{ok,chainId,channel,logs,assets:[.assets[]|{chainId,asset,decimals,gas,readRpc}]}'
```

成功时 `ok` 为 `true`，顶层网络字段描述默认测试链 `78756`。`channel` 和 `logs` 给出两条业务接口路径。`networks[]` 保留六条链的默认资产，`assets[]` 列出所有可选组合。每项含 `chainId`、`name`、`testnet`、`asset`、`decimals`、`gas`、`token`、`hub`、`logAddress`、`rpc`、`readRpc`。其中 `rpc` 是公开的浏览器直连地址，`readRpc` 是同域路径。该接口返回[配置](../site/networks.js)，上游能否读取需通过实际查询确认。

| 链号 / Chain ID | 网络 | 查询资产 | 精度 | Gas 币种 | 同域 RPC |
| ---: | --- | --- | ---: | --- | --- |
| 78756 | Stapleport Testnet | USDSP | 18 | USDSP | `/rpc` |
| 78756 | Stapleport Testnet | TUSDT | 18 | USDSP | `/rpc/78756/tusdt` |
| 78753 | Stapleport | USDSP | 18 | USDSP | `/rpc/78753` |
| 56 | BNB Smart Chain | USDT | 18 | BNB | `/rpc/56` |
| 1 | Ethereum | USDT | 6 | ETH | `/rpc/1` |
| 8453 | Base | USDC | 6 | ETH | `/rpc/8453` |
| 42161 | Arbitrum One | USDC | 6 | ETH | `/rpc/42161` |

按链号和资产共同选择 `assets[]` 中的条目。原生币的 `token` 为零地址。SP 测试链 TUSDT 的合约是 `0x7B14492FBb6Aa8ADE9BDFf6fdFe8BeF5a4a1291d`。切换网络时一并核对 `hub`、`token` 和 `decimals`。例如同为 USDT，链 56 和链 1 的最小单位不同。

## 2. 通道快照 · POST /api/v1/channel

所有 POST 使用 `Content-Type: application/json`，请求体用 UTF-8 编码，不带 URL 查询参数。浏览器请求须与站点同源，后端可直接请求且省略 `Origin`。业务接口只接收下表中的字段，单次请求体最多 1,024 字节。

| JSON 字段 | 类型及约束 |
| --- | --- |
| `treasury` | 必填，非零 EVM 国库地址。填写通道所属国库的公开地址。 |
| `path` | 仅通道接口必填，`0x` 加 64 位十六进制数。完整编号在客户端转为 32 字节哈希。 |
| `chainId` | 两个接口均可省略，默认 78756。指定时用上表中的 JSON 整数，如 `56`。字符串 `"56"` 无效。 |
| `asset` | 两个接口均可选。省略时用该链的默认资产。测试代币传 `"chainId":78756,"asset":"TUSDT"`。资产代码区分大小写，未开放的组合返回 `400 unsupported-asset`。 |
| `offset` | 仅流水接口可选，默认 0。使用非负的 JavaScript 安全整数。 |

下面用 `demo-000001` 对应的路径读取测试链。示例请求省略 `chainId`，响应只选取核对所需字段。

```bash
TREASURY='0x1111111111111111111111111111111111111111'
CHANNEL_PATH='0x54f189051460854b0fe46924577c6a48852cb1ff28fbad685b07fbc294b9e125'
jq -nc --arg treasury "$TREASURY" --arg path "$CHANNEL_PATH" '{treasury:$treasury,path:$path}' |
  curl -q -fsS --max-time 45 -H 'Content-Type: application/json' --data-binary @- "$BASE/api/v1/channel" |
  jq '{ok,chainId,asset,decimals,address,blockNumber,blockHash,balance,paid,received,logError}'
```

一次成功读取的结果如下。实际区块和金额会随链上状态变化。

```json
{
  "ok": true,
  "chainId": 78756,
  "asset": "USDSP",
  "decimals": 18,
  "address": "0xF040A6C3bb968cCCFC8DfFA13FDFb01e1769166E",
  "blockNumber": "2160",
  "blockHash": "0x93b34378ab127e30798ac2a38b87f900f116b8ff2aece17a749bf35696aaa98f",
  "balance": "0",
  "paid": "0",
  "received": "0",
  "logError": null
}
```

完整响应将网络信息和以下快照字段放在同一层。

- `treasury`、`path`、`address` 分别是国库地址、通道路径和通道地址。核对三者及链号后，将 `address` 作为通道地址或订单地址展示给付款人。
- `blockNumber`、`blockHash`、`timestamp` 标识查询区块。[读取逻辑](../site/chain-read.js)先取 `finalized` 区块，固定高度读取，再核对该高度的哈希。每次请求独立取块。
- `balance` 是待归集余额，`paid` 是累计转出，`received` 是累计收到，满足 `received = balance + paid`。金额是最小单位的十进制字符串，区块号和时间戳也用十进制字符串。计算金额时使用 `BigInt`。
- `eventSwitch` 为真表示仅事件模式。`collectAuth` 非零时，仅国库及指定执行地址可归集。`feeExempt` 是国库的协议费豁免标记。发交易仍需签名账号持有该链 Gas 币。
- `logAddress`、`logs`、`logTotal`、`hasMore`、`logError` 描述国库流水的第一页。它可能涉及同一国库下的其他通道。流水读取异常时，通道快照仍可能成功，须检查 `logError`。

### 浏览器示例 · Same-origin fetch

在使用 viem 的前端模块中，按[仓内工具包](../src/portable/collect-kit/index.js)的规则计算路径。订单名区分大小写。示例使用普通文本，避免用 `0x1234` 这样的十六进制编号，`toBytes` 会按字节解析它。公开哈希仍可能被猜中，通道编号宜使用稳定的随机标识，避免个人信息。

```js
import { keccak256, toBytes } from 'viem'

const treasury = '0x1111111111111111111111111111111111111111'
const path = keccak256(toBytes('demo-000001'))
const chainId = 78756
const response = await fetch('/api/v1/channel', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ treasury, path, chainId })
})
const data = await response.json()
if (!response.ok || !data.ok) throw new Error(data.error ?? 'request-failed')
if (data.chainId !== chainId || data.treasury.toLowerCase() !== treasury.toLowerCase() ||
    data.path !== path || BigInt(data.received) !== BigInt(data.balance) + BigInt(data.paid)) {
  throw new Error('snapshot-mismatch')
}
if (data.logError) console.warn(data.logError)
console.log(data.address, data.received, data.blockNumber, data.blockHash)
```

首次读取保存基线。后续比较同一网络、Hub、国库、路径及资产的 `received`。两次快照之间可能有多笔收款，差额只能反映合计。逐笔入账需另行核验已确认的转账并防止重复记账，详见[直连 RPC 示例](./rpc.md)。

## 3. 国库流水 · POST /api/v1/logs

网页可单独查询国库流水，无需通道编号或订单地址。沿用前面的 `BASE` 和 `TREASURY`。以下请求显式选择测试链和第 0 条起始记录。

```bash
jq -nc --arg treasury "$TREASURY" '{treasury:$treasury,chainId:78756,offset:0}' |
  curl -q -fsS --max-time 45 -H 'Content-Type: application/json' --data-binary @- "$BASE/api/v1/logs" |
  jq '{ok,chainId,offset,logs,logTotal,hasMore,logError}'
```

演示国库在上述区块读到的结果如下。

```json
{"ok":true,"chainId":78756,"offset":0,"logs":[],"logTotal":"0","hasMore":false,"logError":null}
```

- 调用 `getUserLogs(Hub, treasury, offset, 50)`，再筛选该资产且金额大于零的 `Collect_token` 记录。`logTotal` 和 `hasMore` 反映筛选前的分页。即使 `logs` 为空，只要 `hasMore` 为真，仍以 `offset + 50` 读取下一页。跨页时记录区块并按日志 ID 去重。
- 每项含 `id`、`timestamp`、`kind`、`token`、`amount`、`paths`。`paths` 是 8 位十六进制短指纹，可能碰撞，不能用作完整路径或逐笔入账凭证。
- 普通归集在国库关闭仅事件模式时可写入合约流水。`collectLean` 使用 `LeanCollect` 事件，需另查交易回执。流水为空不能据此断定没有收款或归集。

## 4. 限定的 JSON-RPC · POST /rpc 或 POST /rpc/<chainId>

默认 `/rpc` 和 `/rpc/78756` 查询测试链原生币。TUSDT 使用 `/rpc/78756/tusdt`。按 `assets[].readRpc` 选择对应路径。常规应用优先用上面的两个业务接口，无需自行拼接 ABI 数据。

```bash
curl -q -fsS --max-time 15 -H 'Content-Type: application/json' \
  --data-binary '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' "$BASE/rpc"
```

```json
{"jsonrpc":"2.0","id":1,"result":"0x133a4"}
```

`0x133a4` 对应 78756。请求使用 JSON-RPC 2.0，包含 `jsonrpc`、`id`、`method`，按方法提供 `params` 数组。批量请求每批 1 至 8 项，ID 必须唯一。请求体最多 16 KiB，使用未压缩的 `application/json`。上游单次请求超时 9 秒，响应最多 4 MiB。

| 允许的方法 | 参数限制摘要 |
| --- | --- |
| `eth_chainId`、`eth_gasPrice` | 空参数 |
| `eth_getBlockByNumber` | `finalized`、`latest` 或十六进制高度，另加是否返回完整交易的布尔值。完整交易只允许指定高度。 |
| `eth_getTransactionReceipt` | 单个 32 字节交易哈希 |
| `eth_getBalance` | 非零地址及 `pending` |
| `eth_call`、`eth_estimateGas` | 只允许预设 Hub 或日志合约的限定调用。`eth_estimateGas` 仅用于指定资产的单通道归集模拟。 |

[调用限制](../site/read-rpc.js)还检查合约、函数、资产和参数，不能自选上游地址。模拟仅支持普通归集和零补偿精简归集。带补偿的报价和模拟由[私有执行器预览](./control.md)提供。只读路由不会触发签名或交易广播。JSON-RPC 调用即使返回 HTTP 200，也要逐项检查 `error`，按 `id` 对应结果。

## 5. 失败处理 · Errors

业务接口失败时返回 `{"ok":false,"error":"错误代码"}`。例如把 `chainId` 写成字符串会返回 HTTP 400 和 `unsupported-network`。进入 JSON-RPC 处理后的错误使用 `error.code` 和 `error.message`。查看原始响应时，把示例中的 `curl -q -fsS` 改成 `curl -q -sS -i`，去掉响应端的 `| jq ...`。

| HTTP | 常见返回或原因 | 处理 |
| --- | --- | --- |
| 200 | 通道响应中 `logError: "logs-unavailable"` | 通道快照可用，流水暂缺。另调 `/api/v1/logs` 重试，保留原有流水进度。 |
| 400 | `invalid-json`、`invalid-address`、`invalid-path`、`invalid-offset`、`unsupported-network` | 核对 JSON、非零国库地址、路径长度和整数范围。 |
| 400 | `no-query-parameters`、`expected-treasury-and-path`、`expected-treasury-and-offset` | 去掉 URL 查询串和额外字段。原始编号、币种、RPC 地址都不要传入业务接口。 |
| 403 | `origin-mismatch` 或 RPC 方法被拒绝 | 用同源页面或后端调用，核对允许的方法。 |
| 404 / 405 | `not-found`、`method-not-allowed` | 核对网关部署、路径、RPC 链号与 HTTP 方法。 |
| 413 / 415 | `body-too-large`、`expected-json` 或 RPC 内容格式错误 | 检查体积、编码和请求头。 |
| 502 / 504 | `upstream-unavailable`、`logs-unavailable`，或 RPC 上游失败、超时 | 暂停推进入账进度，稍后重试。持续失败时直连同链 RPC 检查最终区块和合约。 |

客户端遇到连接失败、非 JSON 响应或区块校验异常时，也应保留最后一次核对成功的快照。不要把请求失败当作零余额。

## 6. 部署边界 · Deployment

- **公开站与同域只读网关**使用根目录 [`wrangler.jsonc`](../wrangler.jsonc)。`pnpm run dev` 本地运行，`pnpm run deploy` 发布网页和只读接口。默认没有执行器绑定。仅托管 `pnpm run build` 生成的 `dist/` 时，网页可直连 RPC，静态文件本身不提供这些接口。
- **钱包直付和钱包归集**是两笔独立交易。付款钱包签名转入通道，归集钱包调用 Hub。各自需要原生币付 Gas，例如链 56 的 BNB。切换到同源 Worker 后，签名和广播仍由钱包完成。[钱包直付](./rpc.md#钱包直付--wallet-payment)的 ERC-20 转账预检通过钱包执行。
- **自托管归集**由[私有执行器](./executor.md)用独立的 Gas 钱包签名，支持普通归集、精简归集和显式限额的精简补偿。定时任务可独立运行。需要网页触发时，另部署 [`wrangler.connected.jsonc`](../wrangler.connected.jsonc)，通过 Service Binding 接入[三个受令牌保护的操作](./control.md)。这些操作有独立的来源限制和授权，原有只读路由保持不变。请勿把执行私钥放到网页或网关。

## 7. 自有节点与限流 · Bring your own RPC

默认部署使用公开节点。节点可能限制共享出口或历史状态查询，例如 Arbitrum 的公共入口可能对 Worker 返回 429。可以先切换至「直连 RPC」复查。自部署时可在自己的 Cloudflare Worker 中按链设置 `RPC_URL_<chainId>`，例如 `RPC_URL_42161`。值填完整的 HTTPS RPC 地址。若包含服务商密钥，只在自己的 Worker 设置中用 Secret 保存。请勿写入前端、仓库或请求正文。

配置后，选「同域 Worker」，该链的 `/rpc/<chainId>`、通道与流水查询会使用指定节点。接口返回的 `rpc` 仍是公开的直连地址。钱包签名和广播继续使用钱包的网络。节点需支持 JSON-RPC 批量请求、`finalized` 和该高度的历史合约状态。若节点配置错误，网关会报错，保留现有记账进度再排查。公开网关的查询会消耗节点配额，部署者应按需限制请求频率与访问范围。

For an optional server-side node, set `RPC_URL_<chainId>` on your own Worker to a full HTTPS endpoint. Use a Worker secret for a provider URL containing a key. Only same-origin reads and simulations use it. Public metadata and the direct browser route keep the public RPC. Protect the endpoint's quota and verify support for finalized historical reads.
