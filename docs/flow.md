# From a payment address to a verified collection · 从收款到核账

[Order demo](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=order&lang=en) · [Fixed address demo](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=fixed&lang=en) · [源代码与部署](../README.md) · [中文流程](#中文流程)

## Choose the evidence your application needs

| Question | Read | Business identity |
| --- | --- | --- |
| Has this order been paid? | Use a fresh ID. Compare finalized `received` against the amount due in integer units. | One payment channel per order |
| How much did this account receive? | Reuse its ID. Compare `balance + paid_total` across finalized snapshots. | Account, chain, Hub, treasury, asset and full path |
| When did the treasury collect the money? | Use Standard with `event_switch=false` and read `LongSystemLog.getUserLogs` via `eth_call`. | Chain, Hub, log contract, treasury and record ID |
| Which transfers funded this address? | Check individual transfer receipts and canonical blocks. [Two deposits and one withdrawal](testnet.md) | For a direct native transfer use chain ID and transaction hash. Token transfers also need the token contract and log index. |

The last two questions have different answers. Two transfers before one sweep can create one collection record. A later native payment can go straight to the treasury after activation. Never credit the customer again when you sweep.

## Run a first payment

1. Select **Try example** to inspect a public test vector, then replace the example treasury with **your own public test address**. An EVM treasury can be independent of the signer. No per-channel private key needs to be generated, shared or backed up.
2. Use testnet `78756`, a fresh order ID and **1 USDSP** due. Save the ID and amount outside the page. Send 1 test USDSP to the displayed channel from the faucet, or use a test wallet. For split payments set 2 USDSP due, send 1 twice and refresh after each finalization.
3. Check the destination and credited amount. In the separate signer wallet obtain enough test USDSP for gas. The faucet is optional, rate limited and only available for the test network. Keep each transaction hash and check balances before repeating a request.
4. Look at **03 · Sweep with a wallet**. The signer address, connected network and native gas balance appear here, even with no funds to sweep. Change accounts inside your wallet. If you use the same account as the treasury, that wallet will sign the collection. You can keep the treasury offline by using an independent signer. For a storage-backed record choose **Standard**. The treasury must allow this caller and have event-only mode off. Verify the preview, the destination Hub and zero attached value. Approve only in your own wallet. After finality compare the gross collection, protocol fee and treasury proceeds. Re-read the same record to test deduplication.
5. Switch to a new ID for **Lean**. Check the transaction receipt for `LeanCollect`. Use the fixed-address tab with the original ID to look up a previous channel after a reload. To verify independent transfers to a wallet you control, use the [native transfer test](testnet.md).

## Developer quick start

The browser app can talk directly to an EVM node. It needs a network, a Hub deployment, an asset, your treasury address and an opaque channel ID. There is no required order API, checkout server or callback. To keep reads on one origin, deploy the [site and read-only gateway](../wrangler.jsonc) and use relative URLs. **Signing stays with the wallet.**

```text
Your ledger ── ID, expected amount, finalized checkpoint
      │
      ├── Your service or browser ── EVM RPC ──── Hub + LongSystemLog
      └── Your service or browser ── /rpc or /api/v1/* ── EVM RPC
Your permitted wallet ── sign and send to Hub ── collection to treasury
```

After installing dependencies, run this **read-only** example from the repository root. The sample treasury is for inspection only. The example prints the same address and amount fields the UI uses.

```sh
node --input-type=module <<'JS'
import { createReader } from './site/chain-read.js'
import { testnet } from './site/networks.js'

const treasury = '0x1111111111111111111111111111111111111111'
const input = { treasury, order: 'demo-000001' }
const direct = createReader(testnet)
const snapshot = await direct.readSnapshot(input)
if (snapshot.logError) throw new Error(snapshot.logError)
const { path, address, blockNumber, blockHash, received, balance, paid, logs } = snapshot
console.log({ path, address, blockNumber, blockHash, received, balance, paid, logs })
JS
```

The same channel via the gateway can be read using the following command. Replace the origin with your own deployment for self-hosting. No customer ID is included.

```bash
BASE='https://stapleport-selfsweep-lab.kflc.workers.dev'
curl -fsS "$BASE/api/v1/network"
curl -fsS "$BASE/api/v1/channel" -H 'Content-Type: application/json' \
  -d '{"chainId":78756,"treasury":"0x1111111111111111111111111111111111111111","path":"0x54f189051460854b0fe46924577c6a48852cb1ff28fbad685b07fbc294b9e125"}'
curl -fsS "$BASE/api/v1/logs" -H 'Content-Type: application/json' \
  -d '{"chainId":78756,"treasury":"0x1111111111111111111111111111111111111111","offset":0}'
```

Expect `0xF040A6C3bb968cCCFC8DfFA13FDFb01e1769166E` on chain `78756`. Check `ok`, `chainId`, `token`, `treasury`, `path`, `blockNumber` and `blockHash` before using amounts. The HTTP APIs return large integers as decimal strings. Convert them with `BigInt`. A missing log response or an RPC error must not be recorded as a zero payment.

| Operation | Function or request | Expected evidence |
| --- | --- | --- |
| Pin a read | `eth_chainId` and `eth_getBlockByNumber("finalized", false)` | Correct chain, height and hash, rechecked after reading |
| Derive an address | Hub `getwalletadd(treasury, path)` | Stable channel for the same inputs on the same deployment |
| Check funds | Hub `gettokensreceiveds(treasury, [{token, paths:[path]}])` | Matching address and path, `received = balance + paid_total` |
| Inspect permission and fees | `treasuryView`, `systeminfo`, `logicOf(selector)` | Allowed caller, storage setting, fee status and active implementation |
| Query records | Hub `long_system_log()`, then `getUserLogs(Hub, treasury, offset, 50)` on that contract | Gross amounts per collection, filtered by token. Page by 50 while `hasMore` is true |
| Simulate | `eth_gasPrice`, `eth_getBalance`, `eth_estimateGas` and `eth_call` | Funded signer and successful simulation of the exact data |
| Sign if approved | Wallet `eth_sendTransaction` | Transaction hash. The gateway has no signing or forwarding endpoint for this method |
| Confirm | `eth_getTransactionReceipt` and canonical block, then contract state or receipt event | Verify success, input, finality and matching amounts. Retain ambiguous results for review |

See [callable ABI examples](rpc.md), [gateway payloads and errors](gateway.md), [browser signing](../site/chain.js), [confirmation rules](../site/chain-confirm.js) and [private automation](executor.md). For provider behavior see [Ethereum JSON-RPC](https://ethereum.org/en/developers/docs/apis/json-rpc/) and [EIP-1193](https://eips.ethereum.org/EIPS/eip-1193).

## 中文流程

### 1. 先确定业务要回答什么

- **一单一地址**适合已有订单系统。为每单生成新的 `inv-…`，保存编号、完整路径、应收、币种、国库和链信息。初始累计额必须为零。建议先测试应收 2 个测试 USDSP，分两次各付 1 个，观察待付、部分支付、付清。超额收款单独处理。付款判定与发货记录保存在业务端，同一订单只触发一次发货。
- **固定地址与流水**适合给每个账号长期分配通道。使用不含个人信息的稳定随机编号，保留大小写。相同链、Hub、国库和编号可查回原地址。选「普通归集」，用前端钱包触发，随后用合约 `getUserLogs` 查询国库归集流水。该路径无需为查归集流水大范围扫描 `eth_getLogs`。
- **独立入金凭证**适合要求每笔原始交易可追溯的业务。用[单文件核验工具](testnet.md)检查已知测试链原生币转账。若还需要主动发现交易，由接入方保存扫块游标、补扫缺口、核实最终性及维护账本。提现由自己的钱包或出款系统完成。

### 2. 用 SP 测试币跑一次

1. 进入[订单页](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=order&lang=zh)或[固定地址页](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=fixed&lang=zh)，确认 `Stapleport Testnet · 78756`，原生币和 Gas 币均为测试 USDSP，18 位小数。点击「查看示例」时只能读取。切换到自己控制的测试国库公开地址，再查询实际收款地址。
2. 保存完整编号和收款地址。网页订单只存在于当前页面，重新加载后可在固定地址模式输入原编号复查。复制编号时不要改变大小写或截断。建议用 `acct-` 或 `inv-` 加随机 ID，避免以十六进制字符串充当编号。
3. 给通道转入 1 个测试 USDSP。确认弹窗中的链号和收款地址后，浏览器才会调用[测试水龙头](https://faucet.stapleport.com/app/?chainId=78756)。也可以让自己的钱包直接转账。等待最终确认，刷新查看累计收款。水龙头请求有额度限制，状态不明时先查回执与余额。
4. 在「03 钱包归集」连接独立执行钱包。即使通道余额为零，也能看到完整执行地址、钱包网络和原生币 Gas 余额。钱包内切换账户后重新核对。若显示「与国库同址」，当前签名人就是国库账户。可在钱包切到另一获准执行的账户，国库继续离线。按需为执行钱包单独领取测试币付 Gas。核对国库允许的归集账号、待归集额和普通合约流水开关。选择普通归集、预览、复核链号与 Hub、方法、执行人、国库、附带金额 0、扣费和预计净额，再在钱包签名。
5. 记录哈希，等待最终确认。检查通道待归集额、累计收款、累计转出、国库实收及流水 ID。若显示待确认或需人工复核，保存原哈希继续核对。另开新通道，用精简归集对比 Gas 和回执。

领测试币是可选操作。网页只在用户确认后调用 [faucet.js](../site/faucet.js) 中的 `GET /v1/assets`、`GET /v1/balance/<target>` 与 `POST /v1/claim/amount`，水龙头将收到目标地址。该外部服务不参与订单创建、正式链收款或归集签名。

### 3. 决定如何接入

| 选择 | 自己需要准备 | 网络请求与密钥 |
| --- | --- | --- |
| 直接 RPC | 业务数据库、RPC 和 [ABI](../registry.json) | 客户端或后端直接读链。钱包经自己的节点广播，商户保管密钥。无需平台订单服务 |
| 同域自托管 | 点击[部署到 Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/Stapleport/Stapleport_SelfSweep) | 网页与读取接口共用一个域名。`/rpc` 默认测试链，其他网络用 `/rpc/<chainId>`。可直接调上面的 `/api/v1/*`。公开 Worker 不保存密钥、不代签 |
| 自己定时归集 | [私有执行器](executor.md)、通道列表、阈值及单独的 Gas 账户 | 单独部署，先用公开地址演练。正式执行才配置专用签名密钥。仅用零垫付精简归集。通知、KV 监控按需配置 |
| 第三方触发 | 约定网络、国库、通道、执行权限和费用 | 对方用自己的执行账户触发。国库无需交出私钥。若还需托管订单、回调或代付，另按服务接口接入 |

页面切换到「同域 Worker」时使用只读 JSON-RPC 路径。`/api/v1/channel` 和 `/api/v1/logs` 是向开发方提供的等价数据接口。浏览器和后端均可使用。跨站前端应接自己的同源部署。网关不接受任意上游地址，调用方不能靠传参换 RPC。自建时可在 [networks.js](../site/networks.js) 改公开节点并同步 [CSP](../site/_headers)。需要认证的节点凭据只能保存在自己的后端，避免发布到可下载的网页或网络清单。

### 4. 核账、费用与权限

**记账口径。** 同一网络、Hub、国库、完整 `path`、资产下，`received = balance + paid_total`。保存带块高和块哈希的已确认快照。读到旧块、哈希冲突、数值回退或上游异常时停止推进游标。业务端用数据库唯一约束和事务同时保存入账与游标。不要把归集额再计入用户充值。

| 入口 | 链上证据 | 费用与边界 |
| --- | --- | --- |
| 普通 `imputationall` | `event_switch=false` 时读取 `LongSystemLog`。`Collect_token` 记录归集毛额，`paths8` 只是路径的短指纹 | 依 `fee_exempt` 和 `systeminfo` 核对扣费。仅事件模式没有此类存储记录，演示页会停下并提示 |
| 精简 `collectLean` | 回执中核对由 Hub 发出的 `LeanCollect`、国库、资产、完整路径、毛额和净额 | 本项目使用 `gasAdvance=minOut=deadline=0`，无垫付和协议费。省去普通流水存储，仍支付网络费 |

按 `链号 + Hub + 日志合约 + 国库 + 记录 ID` 去重归集记录。短指纹仅供辅助核对，可能冲突。流水接口在取回每页 50 条之后筛选资产，空页也要检查 `hasMore`。跨页有新记录插入时，重叠读取并去重。需要一致快照时按[直连示例](rpc.md)固定区块再分页。每笔原生币直接转账按链号与交易哈希去重，ERC-20 还需核实代币合约及日志序号。

**为何没有私钥输入框。** 第 01 区的国库地址决定归集目的地，第 02 区的通道地址给付款方使用，第 03 区的执行地址来自用户连接的钱包。网页向钱包请求签名，用户自行确认，私钥由钱包保管。若希望无人值守，仅在独立私有执行器中用 Secret 配置专用执行密钥。不要把任何密钥粘贴到演示页、编号、仓库或公开 Worker 中。

**Gas 与执行钱包。** 无需为每个收款地址准备私钥或 Gas。手动执行钱包平时可零余额，用前补入所选链的原生币。自动执行时需保持足够的 Gas 储备，否则任务会跳过。第三方触发同样需要满足 `collect_auth` 等合约约束。部分服务可以另行安排归集后的费用补偿。这里的公开站和私有执行器都没有自动补币，合约补偿也不能替代交易发出前的 Gas。

只给专用执行钱包留少量 Gas，不存其他资产，不授予转账额度、国库管理权或其他业务权限。这样可以降低该钱包密钥泄露造成的资产风险。若存在额外角色、授权、自动充值或多链复用，风险会扩大。即便账户余额很小，泄露也可能影响归集节奏和可用性。国库只填公开地址，收款通道无需各自持有私钥。上线前仍须自行核对部署、合约权限、RPC 可信度、页面来源和钱包签名内容。

交易附带 `value=0` 仍会消耗原生币。[执行费](https://ethereum.org/en/developers/docs/gas/)按回执 `gasUsed × effectiveGasPrice` 核算。L2 可能另有费用，例如 [Base 的 L1 费用](https://docs.base.org/specifications/transactions/network-fees)。预览显示执行费预算，最终总额以目标网络和钱包的实际结算为准。

### 5. 可重复验收

| 环境 | 运行方式 | 验收点 |
| --- | --- | --- |
| 公网只读 | `pnpm run test:sp`、`pnpm run test:markets`、`node scripts/check-markets.mjs https://你的域名` | 核对链号、固定高度和哈希、通道地址、余额关系、两种归集入口和日志读取。公共节点可能限流或缺少历史状态 |
| SP 测试链本地分叉 | `pnpm run test:fork` | 两次转入 2 和 3，按哈希仍是两笔。普通归集为一条金额 5 的流水。另一通道精简归集 4，普通流水不增加。已激活原生币通道再收 1 可直接入库。独立钱包另测一次转出 |
| BSC 与 Base 本地分叉 | `pnpm run test:fork:bsc`、`pnpm run test:fork:base` | 分别模拟 18 位 USDT 和 6 位 USDC，测试两笔转入、普通与精简归集。已激活地址再收到 ERC-20 后仍需触发归集 |

分叉脚本使用临时本机 Anvil、固定区块与随机本地账户。公网只读，代币测试余额仅在本机模拟。若公共 RPC 不再提供对应高度的历史状态，可使用自有归档源，重新验证区块与哈希。公网测试与正式链需要本人自行确认领币、付款和签名。

页面支持的正式链与资产见[网络表](gateway.md)。手动选择正式链并确认后，页面会清空当前演示输入。钱包还需核对网络。正式链动用真实本金和 Gas，请先做小额验证。
