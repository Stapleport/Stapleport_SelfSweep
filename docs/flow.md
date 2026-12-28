# From a payment address to a verified collection · 从收款到核账

[Order demo](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=order&lang=en) · [Fixed address demo](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=fixed&lang=en) · [源代码与部署](../README.md) · [中文流程](#中文流程)

## Choose the evidence your application needs

| Question | Read | Business identity |
| --- | --- | --- |
| Has this order been paid? | Use a fresh ID. Compare finalized `received` against the amount due in integer units. | One payment channel per order |
| How much did this account receive? | Reuse its ID. Compare `balance + paid_total` across finalized snapshots. | Account, chain, Hub, treasury, asset and full path |
| When did the treasury collect the money? | Use Standard with `event_switch=false` and read `LongSystemLog.getUserLogs` via `eth_call`. | Chain, Hub, log contract, treasury and record ID |
| Which transfers funded this address? | Check individual transfer receipts and canonical blocks. [Two deposits and one withdrawal](testnet.md#native) | For a direct native transfer use chain ID and transaction hash. Token transfers also need the token contract and log index. |

The last two questions have different answers. Two transfers before one sweep can create one collection record. A later native payment can go straight to the treasury after activation. Never credit the customer again when you sweep.

## Run a first payment

1. On testnet `78756`, enter your treasury or use the connected test wallet. The [faucet](testnet.md#channel) funds the treasury with 1 USDSP or 1,000 TUSDT. The payer needs the selected asset and USDSP for gas. Never fund the sample address.
2. Choose a fixed ID or a new order. Save the exact ID, chain, Hub, treasury, asset and amount. For managed collection, register the channel and wait for acceptance **before payment**.
3. Scan the Collect QR code or sign a transfer to the payment address with your wallet. The code identifies the network and asset and includes the amount for orders. Wallet payments default to 0.01 for a fixed channel and the remaining balance for orders. For a split payment, set 0.02 USDSP due and pay 0.01 twice, waiting for finality between payments.
4. Save the payment hash. After wallet submission, the page polls for finality every four seconds. You can also update manually. If the outcome is unknown, check wallet activity and the original hash before retrying.
5. The default wallet-signed **Standard** sweep is a second transaction. Check the signer, Hub, treasury, token, zero attached value and fees. With `event_switch=false`, look up the stored gross amount by treasury and compare it with the net proceeds. For **Lean**, verify `LeanCollect` in the receipt.

| Choice | Who signs and pays upfront | Evidence and limits |
| --- | --- | --- |
| My executor | A dedicated gas wallet in your [private Worker](executor.md). Start with its public address in dry run. | Standard, Lean or Lean with capped reimbursement. For tokens, the Hub swaps a portion for native gas. [Worked example](testnet.md#swap) |
| Manual wallet | Your connected wallet, once per transaction | Standard or Lean with zero advance. Fund the signer with native currency first. |
| Stapleport service | The provider, subject to [separate registration](control.md#managed) and eligibility | Future receipts may qualify. The service may deduct costs. Registration does not guarantee a sweep. |

## Developer quick start

The browser reads an EVM RPC directly by default. To keep reads on one origin, deploy the [site and read-only gateway](../wrangler.jsonc). The public gateway cannot sign. A private executor can run independently on a schedule or accept authenticated requests through [your connected Worker](control.md).

```text
Your ledger ── ID, expected amount, finalized checkpoint
      │
      ├── Your service or browser ── EVM RPC ──── Hub + LongSystemLog
      └── Your service or browser ── /rpc or /api/v1/{channel,logs} ── EVM RPC
Choose one signer per channel ── wallet, private executor or registered service ── Hub ── treasury
```

After installing dependencies, run this **read-only** example from the repository root. The sample treasury is for inspection only. The example prints the same address and amount fields the UI uses.

```sh
node --input-type=module <<'JS'
import { createReader } from './site/chain-read.js'
import { testnet, testToken } from './site/networks.js'

const treasury = '0x1111111111111111111111111111111111111111'
const input = { treasury, order: 'demo-000001' }
const network = testnet // Use testToken for TUSDT on the same chain
const direct = createReader(network)
const snapshot = await direct.readSnapshot(input)
if (snapshot.logError) throw new Error(snapshot.logError)
const { path, address, blockNumber, blockHash, received, balance, paid, logs } = snapshot
console.log({ token: network.token, path, address, blockNumber, blockHash, received, balance, paid, logs })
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

For TUSDT on the same chain add `"asset":"TUSDT"` to both POST bodies or use `/rpc/78756/tusdt` for allowlisted JSON-RPC reads. The address is shared. Account for the assets separately. See the [token calls](rpc.md#tusdt).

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

- **一单一地址**适合已有订单系统。为每单生成新的 `inv-…`，保存编号、完整路径、应收、币种、国库和链信息。初始累计额必须为零。可设应收 0.02 测试 USDSP，分两次各付 0.01，观察待付、部分支付、付清。超额收款单独处理。付款判定与发货记录保存在业务端，同一订单只触发一次发货。
- **固定地址与流水**适合给每个账号长期分配通道。使用不含个人信息的稳定随机编号，保留大小写。相同链、Hub、国库和编号可查回原地址。选「普通归集」，用钱包或私有执行器触发，随后用合约 `getUserLogs` 查询国库归集流水。该路径无需为查归集流水大范围扫描 `eth_getLogs`。
- **独立入金凭证**适合要求每笔原始交易可追溯的业务。用[单文件核验工具](testnet.md#native)检查已知测试链原生币转账。若还需要主动发现交易，由接入方保存扫块游标、补扫缺口、核实最终性及维护账本。提现由自己的钱包或出款系统完成。

<a id="paths"></a>
### 2. 先确定谁签名，再测试付款

进入[订单页](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=order&lang=zh)或[固定地址页](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=fixed&lang=zh)。确认测试链 `78756`，手填国库地址或使用已连接的钱包。保存完整编号和通道或订单地址。示例地址只供查询。重载后可按原编号、国库和资产在固定通道模式复查。

默认由钱包签名普通归集。同一通道只选一个执行方。

| 选择 | 签名人及 Gas 来源 | 如何验证 |
| --- | --- | --- |
| 自托管执行器 | 私有 Worker 使用专用 Gas 账户。可定时扫描，也可从网页触发 | 用独立执行账号的公开地址配置普通、精简零补偿或精简带补偿。下载的配置默认只演练、关闭定时。按[私有部署](executor.md)和[同源或自定义地址连接说明](control.md)核对执行账号、权限和计划 |
| 钱包手动归集 | 连接的钱包逐笔签名并支付 Gas。可切换到获准归集的独立钱包，让国库保持离线 | 选普通归集或精简零补偿，预览后在钱包核对网络、Hub、调用方法、资产、执行人、国库、附带金额 0、扣费和净额 |
| SP 代归集 | SP 服务按条件触发并先付 Gas，可能从收款中扣除补偿 | **先登记，后付款**。选中服务不会提交。点击当前通道的「登记」即提交链、资产、国库与原始通道编号。首次登记时已有收款计入基线，服务检查后续新增收款。需 `collectAuth` 为零地址且官方支持对应网络、Hub 和资产。登记结果与最终归集回执分开核对，见[登记条件](control.md#managed) |

**领币。** [测试水龙头](testnet.md#channel)向国库发放 1 USDSP 或 1,000 TUSDT。领币不计入通道收款。若付款钱包和国库不同，需另备付款资产及 USDSP 网络费。独立执行钱包可另领 1 USDSP 付归集 Gas。

**付款。** 付款人可以扫 Collect 二维码，核对链、币种、通道地址以及订单金额后签名。也可在页面用钱包直付，固定通道默认 0.01，订单默认剩余应付，可以减小金额分次支付。保存付款哈希。钱包提交后页面每 4 秒轮询最终确认，也可手动更新。结果不明先查原哈希和钱包记录，避免重复付款。

**归集。** 核对应收和已确认累计额，再按所选路径预览或核对服务执行状态。归集有独立的交易哈希。完成后核对累计转出、国库实收及对应的流水或事件。普通归集流水可以仅按国库查询，无需通道编号。

### 3. 选择读取与控制接口

| 接入方式 | 请求与数据 | 部署边界 |
| --- | --- | --- |
| [直连 RPC](rpc.md) | 页面默认直连。业务端保存编号、应收和进度，以公开地址和 `path` 查询 | 无需平台订单服务。钱包签名并通过自己的节点广播交易 |
| [同域只读网关](gateway.md) | 浏览器同源或后端使用 `/api/v1/channel` 和 `/api/v1/logs`。`78756` 缺省资产为 USDSP，查代币加 `"asset":"TUSDT"` | [默认部署](../wrangler.jsonc)提供站点和受限读取。`/rpc` 读测试 USDSP，`/rpc/78756/tusdt` 读 TUSDT，其他网络用 `/rpc/<chainId>` |
| [私有控制接口](control.md) | 网页使用自己的 connected Worker 根网址和专用令牌，依次查询状态、预览、明确确认后提交 | 默认站没有执行器绑定。单独部署 connected Worker，通过 `SELF_SWEEP` 连接私有 Worker。仅定时扫描时可省略此层 |

网关不接受请求方指定的上游地址。自建时在 [networks.js](../site/networks.js) 修改公开节点并同步 [CSP](../site/_headers)。认证节点的凭据只留在自己的后端。

### 4. 核账、费用与权限

**记账口径。** 同一网络、Hub、国库、完整 `path`、资产下，`received = balance + paid_total`。保存带块高和块哈希的已确认快照。读到旧块、哈希冲突、数值回退或上游异常时停止推进游标。业务端用数据库唯一约束和事务同时保存入账与游标。不要把归集额再计入用户充值。

| 入口 | 链上证据 | 费用与边界 |
| --- | --- | --- |
| 普通 `imputationall` | `event_switch=false` 时，`LongSystemLog.getUserLogs` 返回的 `Collect_token` 记录归集毛额，`paths8` 是短指纹 | 按 `fee_exempt` 和 `systeminfo` 核对协议费，执行账号支付 Gas。仅事件模式或读取流水失败时，本页暂停普通归集 |
| 精简零补偿 `collectLean` | `LeanCollect` 中 `swept = paidOut`、`helperEth = 0`，不写普通流水 | `gasAdvance=minOut=deadline=0`。收款全额入库，执行账号支付 Gas |
| 精简带补偿 `collectLean` | 核对 `swept` 毛额、`paidOut` 实收、`helperEth` 原生币补偿，以及实际消耗的网络费。不写普通流水 | 自托管明确选择并限额。SP 原生币直接拆分，ERC-20 经 Hub 直连池卖出一部分换成原生币。执行账号先垫付 Gas |

**补偿按估气计算。** 自托管选择「精简归集 · 从收款中补偿原生币」时，同时设置单次原生币上限和预估扣款比例上限。1 至 150 基点约束预检报价，换币成交仍按合约最多扣 1.5% 核对最低入库额。没有合适的池、报价失效或超限时停止。普通归集不支持此选项。

例如[本地 TUSDT 分叉](testnet.md#swap)的一次归集，通道有 0.076697793533024276 TUSDT，卖出 0.000000000574132362 TUSDT，国库实收 0.076697792958891914 TUSDT。执行账号先付 Gas，在 1,000 wei 单价下按预估 544,320 Gas 收到 544,320,000 wei，实耗 439,050 Gas，余额净增 105,270,000 wei。实际费用也可能高于补偿。

按 `链号 + Hub + 日志合约 + 国库 + 记录 ID` 去重归集记录。短指纹仅供辅助核对，可能冲突。流水接口在取回每页 50 条之后筛选资产，空页也要检查 `hasMore`。跨页有新记录插入时，重叠读取并去重。需要一致快照时按[直连示例](rpc.md)固定区块再分页。每笔原生币直接转账按链号与交易哈希去重，ERC-20 还需核实代币合约及日志序号。

**地址与密钥。** 国库地址决定归集目的地，通道地址或订单地址给付款方使用，无需为每条通道生成私钥或准备 Gas。手动签名时私钥由钱包保管。自托管实发时只把独立执行账号私钥存入私有 Worker Secret。SP 代归集只需登记，无需交出私钥。不要把钱包私钥粘贴到网页、编号、仓库或公开 Worker。

**Gas 与权限。** 执行账号发交易前必须已有原生币，零余额无法靠事后补偿启动。只保留足够的 Gas 储备，避免给该账号其他资产、转账额度或国库管理权限。`collect_auth` 非零时，核对授权的归集人。独立执行账号泄露仍可能影响归集节奏和可用性。上线前自行核对部署、合约权限、RPC、页面来源与钱包签名内容。

交易附带 `value=0` 仍会消耗原生币。[执行费](https://ethereum.org/en/developers/docs/gas/)按回执 `gasUsed × effectiveGasPrice` 核算。L2 可能另有费用，例如 [Base 的 L1 费用](https://docs.base.org/specifications/transactions/network-fees)。预览显示执行费预算，最终总额以目标网络和钱包的实际结算为准。

### 5. 可重复验收

| 环境 | 运行方式 | 验收点 |
| --- | --- | --- |
| 公网只读 | `pnpm run test:sp`、`pnpm run test:markets`、`node scripts/check-markets.mjs https://你的域名` | 核对链号、固定高度和哈希、通道地址、余额关系、两种归集入口和日志读取。公共节点可能限流或缺少历史状态 |
| SP 测试链本地分叉 | `pnpm run test:fork` | 两次转入 2 和 3，按哈希仍是两笔。普通归集为一条金额 5 的流水。另一通道精简归集 4，普通流水不增加。已激活原生币通道再收 1 可直接入库。独立钱包另测一次转出 |
| SP 测试 TUSDT 本地分叉 | `pnpm run test:fork:swap:sp` | 本地购入 TUSDT、付款、带补偿归集，核对代币卖出、原生币补偿、国库实收与实际网络费 |
| BSC 与 Base 本地分叉 | `pnpm run test:fork:bsc`、`pnpm run test:fork:base` | 分别模拟 18 位 USDT 和 6 位 USDC，测试两笔转入、普通与精简归集。已激活地址再收到 ERC-20 后仍需触发归集 |

分叉脚本使用临时本机 Anvil、固定区块与随机本地账户。公网只读，交易只在本机执行。若公共 RPC 不再提供对应高度的历史状态，分叉会失败。网页领币、手动付款和钱包签名均需本人确认。实发定时任务和已登记的服务会按各自规则处理。

页面支持的正式链与资产见[网络表](gateway.md)。正式网需主动选择并确认。钱包直付前，页面会显示真实资产付款确认框。请在确认框和钱包中核对网络、付款账号、转入地址、国库、币种和金额。正式链会动用真实本金和 Gas。
