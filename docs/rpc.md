# 直连 78756 测试网 RPC · Direct RPC

[SelfSweep](../README.md) · [可运行示例](../scripts/rpc-example.mjs) · [合约地址及 ABI](../registry.json) · [浏览器实现](../site/chain.js)

本页用公开 RPC 直接调用合约。分配通道、查询收款、核对归集都无需创建平台订单、申请 API Key 或部署 Worker。接入方自己保存用户与通道的对应关系、账本和处理进度。示例只读测试网原生 USDSP，**请勿向演示地址转账**。

**English quick start.** Run `pnpm install --frozen-lockfile` and `node scripts/rpc-example.mjs` from the repository root. The script calls testnet RPC directly, checks the finalized block hash and prints reusable `eth_call` requests. It never signs or broadcasts. Keep the user mapping and checkpoint locally. A change in `receivedWei` is an aggregate. For individual deposits, verify finalized transfers separately. Never fund the demo address.

## 1. 核对链和地址

使用 Node.js 24（最低 22.19.0）、pnpm、Bash、curl 和 jq。以下命令在仓库根目录的同一终端运行。先单独用 curl 检查网络。

```bash
RPC='https://rpc-test.stapleport.com'
selfsweep_rpc_read() {
  curl -q -fsS --max-time 15 -H 'Content-Type: application/json' --data-binary @- "$RPC" |
    jq -e 'if .error then error(.error.message) else .result end'
}
selfsweep_rpc_read <<'JSON' | jq -e '. == "0x133a4"'
{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}
JSON
selfsweep_rpc_read <<'JSON' | jq -e '{number,hash}'
{"jsonrpc":"2.0","id":2,"method":"eth_getBlockByNumber","params":["finalized",false]}
JSON
```

链号应为 `0x133a4`（78756）。需要 RPC 支持 `finalized` 和指定高度的历史状态。节点返回错误、区块缺失或哈希不符时停止入账，保留上次进度。`latest` 仅用于估算和交易前预检。

| 参数 / Input | 演示值 / Test vector |
| --- | --- |
| Hub / `registry.chains[78756].Imputations` | `0xC8E7104416d30Bd58782D373EC59B4D4066fc8f1` |
| 国库 / Treasury | `0x1111111111111111111111111111111111111111` |
| 通道标识 / Channel ID | `demo-000001` |
| `path` / bytes32 | `0x54f189051460854b0fe46924577c6a48852cb1ff28fbad685b07fbc294b9e125` |
| 收款地址 / Channel address | `0xF040A6C3bb968cCCFC8DfFA13FDFb01e1769166E` |
| 原生币 / Native token | `0x0000000000000000000000000000000000000000`，1 USDSP = 10¹⁸ wei |

以下请求可单独复查这组测试向量。`data` 依次为 `getwalletadd` 的 4 字节选择器、左补零至 32 字节的国库地址和 32 字节的 `path`。返回值最右侧 40 个十六进制字符是通道地址。

```bash
selfsweep_rpc_read <<'JSON'
{"jsonrpc":"2.0","id":3,"method":"eth_call","params":[{"to":"0xC8E7104416d30Bd58782D373EC59B4D4066fc8f1","data":"0xe79bd9dd000000000000000000000000111111111111111111111111111111111111111154f189051460854b0fe46924577c6a48852cb1ff28fbad685b07fbc294b9e125"},"finalized"]}
JSON
```

为每位用户分配长期收款地址时，给同一国库下的每位用户分配唯一、随机、稳定的通道标识。需要按订单隔离就每单分配新标识。先保存映射及基线，再展示地址。不要重用旧用户的通道。更换网络、Hub 或国库时重新派生并核对。

示例用 `keccak256(stringToHex(id))` 对原样 UTF-8 字节求哈希，限定 4 至 64 个 ASCII 字母、数字、下划线或连字符，区分大小写。[本仓工具包](../src/portable/collect-kit/index.js) 用 `toBytes(id)`，会把形如 `0x1234` 的值当成十六进制字节。示例拒绝这类标识。不要把邮箱、用户名等个人信息写进标识，公开哈希仍可能被猜中。

## 2. 运行示例，复查每个请求

```bash
pnpm install --frozen-lockfile
TREASURY='0x1111111111111111111111111111111111111111'
CHANNEL='demo-000001'
SNAP=$(node scripts/rpc-example.mjs "$TREASURY" "$CHANNEL")
jq '{checkpoint,balanceWei,paidTotalWei,deltaWei,treasuryView,history}' <<<"$SNAP"
for name in getwalletadd gettokensreceiveds treasuryView long_system_log getUserLogs systeminfo logicOfNormal logicOfLean
do
  printf '%s\n' "$name"
  jq -ec --arg key "$name" '.requests[$key]' <<<"$SNAP" | selfsweep_rpc_read
done
```

省略两个位置参数会使用同一演示通道。`.requests` 中每个对象都是完整的 JSON-RPC 请求，`params[1]` 为同一十六进制区块高度。curl 返回 ABI 编码，脚本用 viem 解码。脚本默认和 [`readSnapshot`](../site/chain-read.js) 在同一最终区块交叉核对地址、金额、国库配置、日志地址和总数，最后再读该高度的哈希。两种实现使用同一个 RPC，不能代替独立节点验证。

| 调用 / Contract call | 读取结果 / Decoded result |
| --- | --- |
| Hub · `getwalletadd(treasury, path)` | `checkpoint.address`，预期收款地址。派生地址无需发送部署交易 |
| Hub · `gettokensreceiveds(treasury, [{token, paths:[path]}])` | `result[0].accountinfos[0]` 内的 `path`、`token`、`account` 必须匹配，`balance` 为当前待归集额，`paid_total` 为累计转出额，`received` 为累计收款额 |
| Hub · `treasuryView(treasury)` | 从 0 计数，`[3]` 为仅事件模式，`[6]` 为授权归集地址，`[7]` 为免协议费标记，`[8]` 和 `[9]` 是国库计数器，不能据此统计用户入金笔数 |
| Hub · `long_system_log()` | `history.logAddress`，本区块的 LongSystemLog 地址 |
| LongSystemLog · `getUserLogs(Hub, treasury, offset, limit)` | `history.logs`、`totalCount`、`hasMore`，覆盖这个 Hub 与国库下的多条通道 |
| Hub · `systeminfo()` 和 `logicOf(selector)` | 费率及两个入口当前指向的逻辑合约，供预检复核 |

如需自行接入，以下 viem 代码可独立执行。Hub 的 ABI 取自 `registry.contracts.Imputations.abi`，日志 ABI 取自 [`logAbi`](../site/chain-read.js)。移植到其他项目时只需相应的 ABI、合约地址和 viem。

```bash
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { createPublicClient, http, keccak256, stringToHex, zeroAddress } from 'viem'
import registry from './registry.json' with { type: 'json' }
import { logAbi } from './site/chain-read.js'

const { meta, Imputations: hub } = registry.chains[78756]
const client = createPublicClient({ transport: http(meta.rpc) })
assert.equal(await client.getChainId(), 78756)
const block = await client.getBlock({ blockTag: 'finalized' })
const blockNumber = block.number
const treasury = '0x1111111111111111111111111111111111111111'
const path = keccak256(stringToHex('demo-000001'))
const read = (functionName, args, address = hub, abi = registry.contracts.Imputations.abi) =>
  client.readContract({ address, abi, functionName, args, blockNumber })
const address = await read('getwalletadd', [treasury, path])
const tasks = [{ token: zeroAddress, paths: [path] }]
const [group] = await read('gettokensreceiveds', [treasury, tasks])
const [row] = group.accountinfos
assert.deepEqual([row.account, row.token, row.path], [address, zeroAddress, path])
assert.equal(row.balance + row.paid_total, row.received)
assert.equal(group.total_received, row.received)
const settings = await read('treasuryView', [treasury])
const logAddress = await read('long_system_log', [])
const page = await read('getUserLogs', [hub, treasury, 0n, 50n], logAddress, logAbi)
assert.equal((await client.getBlock({ blockNumber })).hash, block.hash)
console.log({ blockNumber, blockHash: block.hash, row, eventSwitch: settings[3], logAddress, page })
JS
```

## 3. 重读、去重和逐笔核账

所有 `Wei` 金额均为十进制整数字符串，内部用 `BigInt`。用 `parseUnits(text, 18)` 和 `formatUnits(wei, 18)` 转换显示值，避免浮点舍入。批量读取时 `total_received` 是同一分组内所查通道的合计。只查一条路径时才等于该行的 `received`。

```bash
SAVED=$(jq -ec .checkpoint <<<"$SNAP")
NEXT=$(node scripts/rpc-example.mjs "$TREASURY" "$CHANNEL" --previous "$SAVED")
jq '{fromPreviousWei:.deltaWei,checkpoint}' <<<"$NEXT"
```

首次读取 `deltaWei` 为 `null`。保存 `checkpoint` 时应先确定通道归属，已有历史金额需要单独处理。传入 `--previous` 后，脚本核对链、合约、国库、通道、地址、币种和旧区块哈希，重读旧累计值，再计算 `deltaWei = 新 receivedWei − 旧 receivedWei`。相同快照重读返回 `"0"`。旧状态不可读、区块倒退、哈希改变或累计值减少时，脚本报错退出。

- **按金额对账**。`received = balance + paid_total`。两次读取间先收到 2 和 3 USDSP、再归集 5 USDSP，余额可能仍为零，累计差额仍为 5 USDSP。一次差额可能包含多笔，无法据此还原付款人、笔数和交易哈希。
- **按笔入账**。若只接受原生币直接转账，自行从上次已处理高度的下一块扫描至 `finalized`。用 `eth_getBlockByNumber(height, true)` 取完整交易，筛选 `to` 等于已登记地址且 `value > 0` 的交易。用 `eth_getTransactionReceipt(hash)` 验证 `status = 0x1`、交易哈希、区块号、区块哈希和交易索引。按 `(chainId, transactionHash)` 去重，入账金额取 `value`。内部合约转账不在这套筛选范围内，需要单独的执行追踪和去重规则，缺少证据时进入人工核对。
- **持久化**。接入方在同一数据库事务内校验旧进度、写入账本、更新高度与哈希，并对重复任务设置唯一约束。若逐笔入账，累计差额只用于对账，避免重复记账。部分付款、多付、迟到款及未匹配款按自己的业务规则处理。示例不保存进度，也不提供常驻监听器。

## 4. 按固定区块翻查归集记录

`getUserLogs` 的第一个参数是 Hub，调用目标是 `long_system_log()` 返回的合约。`offset=0` 从最新记录开始，`limit=50`。当 `hasMore` 为真时，保持区块高度和哈希不变，`offset` 每次加 50。示例返回原始页，不能按筛选后的可见条数推进偏移。

```bash
HEIGHT=$(jq -er .checkpoint.blockNumber <<<"$SNAP")
HASH=$(jq -er .checkpoint.blockHash <<<"$SNAP")
PAGE=$(node scripts/rpc-example.mjs "$TREASURY" "$CHANNEL" --at "$HEIGHT" --offset 50)
jq -e --arg hash "$HASH" 'select(.checkpoint.blockHash == $hash) | .history' <<<"$PAGE"
```

普通模式下筛选 `user == treasury`、`kind == "Collect_token"` 的记录，核对 `addresses` 中名为 `token` 的 `target` 为零地址，取 `uints` 中名为 `amount` 的正整数金额。记录的 `timestamp` 为区块时间戳，单位秒。`paths8` 的 `amount` 左补零到 64 个十六进制字符，从高位按每 8 个字符切开，去掉尾部填充。每段仅对应 `path` 末 8 个十六进制字符，存在碰撞。保存日志合约和记录 `id`，不要用短指纹认定单笔付款。

普通归集记录可能合并多条通道。精简归集查交易回执中的 `LeanCollect` 事件。两种记录都描述归集，无法替代逐笔入金索引。通道激活后原生币可能直接转入国库，不能只观察余额。自行测试转账时使用自己控制的测试国库和通道，根据实际目标估算 Gas。

## 5. 构造两种归集 calldata 并预检

```bash
jq '{calldata,treasuryView,systeminfo,balanceWei}' <<<"$SNAP"
```

`.calldata.normal` 和 `.calldata.lean` 分别给出 `to`、`value`、`data`、`selector` 和 `logic`。脚本仅编码两个入口并查询路由。空通道也能生成编码，**这不代表交易可执行**。以下 viem 片段沿用第 2 节的变量，可粘到同一个 JS 块内。

```js
const { encodeFunctionData } = await import('viem')
const abi = registry.contracts.Imputations.abi
const normal = encodeFunctionData({
  abi, functionName: 'imputationall', args: [{ treasury, tokentasks: tasks }],
})
const lean = encodeFunctionData({
  abi, functionName: 'collectLean', args: [treasury, zeroAddress, [path], 0n, 0n, 0n],
})
console.log({ normal, lean })
```

| 入口 / Method | 预检和证据 / Checks |
| --- | --- |
| 普通 `imputationall` · `0x08f9d24c` | 需要可读取普通存储日志且 `event_switch=false`。按 `fee_exempt` 和 `systeminfo` 估算协议费，事后核对普通日志 |
| 精简 `collectLean` · `0xd8af2e8f` | 本例 `gasAdvance`、`minOut`、`deadline` 都为 0，零垫付、零协议费，签名人自付网络 Gas。核对 `LeanCollect` 事件 |

签名前按 [`prepareSweep`](../site/chain.js) 的顺序复查。固定的历史快照只用于核账。

1. 用钱包的 `eth_chainId`、`eth_accounts` 核对 78756 和签名账号。重新取 `latest` 高度，在该高度读通道、国库设置和 `logicOf(data.slice(0,10))`。入口逻辑为零地址、出现未经核实的路由变更、余额为零时停止。`collect_auth` 非零时使用国库或授权账号。零地址表示此项未限制触发人，仍须通过模拟。
2. 普通模式若免协议费则费用为零，否则对 `owner_fee`、`helper_fee`、`affiliate_fee` 分别计算 `balance * rate / 10n ** 18n` 后向下取整再求和。费用达到余额时停止。协议费用和签名人承担的网络费分开估算。
3. 获取 `eth_gasPrice`，检查 `eth_getBalance(account, "pending")`。页面的价格上限是 50 gwei。构造 `{from: account, to: Hub, value: "0x0", data, gasPrice}`，通过 `eth_estimateGas` 估算，取 `gas = (estimate * 12n + 9n) / 10n`。签名人余额应覆盖 `gas * gasPrice`。JSON-RPC 数量使用最短十六进制字符串。
4. 对带 `gas` 的同一对象执行 `eth_call([tx, "latest"])`，期望返回 `0x`。预检失败或参数变化时重新核对。模拟通过后链上状态仍可能发生变化。

## 6. 用户钱包签名后核实回执

只在自己控制的测试通道上操作。钱包连接和预检使用 [`site/chain.js`](../site/chain.js) 的 `prepareSweep({ treasury, order, account, mode, provider })`。展示并核对国库、路径、金额、费率、网络费上限和入口。用户明确确认后才调用 `sendSweep(plan, { provider, onHash })`，由同一个钱包发起 `eth_sendTransaction`。直接集成时只把交易字段和 `chainId: "0x133a4"` 交给钱包，移除 `selector` 和 `logic`。交易目标是 Hub，附带金额为零。私钥留在用户钱包。

拿到哈希立即持久化哈希和原交易计划。会话内可用 `checkSweep(plan)`，重启后可用 [`confirmSweep(plan, hash)`](../site/chain-confirm.js) 复核，注意恢复计划中的整数类型。超时、回执未出现或结果不明时继续查原哈希，避免重复签名。

1. 轮询 `eth_getTransactionReceipt(hash)`，等 `finalized` 高度覆盖回执区块。读取该高度的完整区块，核对区块哈希、`transactionIndex` 对应交易的哈希、链号、签名人、目标 Hub、零附带金额、完整 `input` 以及回执 `status = 0x1`。实际网络费为 `gasUsed × effectiveGasPrice`，旧式回执缺少后者时使用交易的 `gasPrice`。
2. **精简模式**只解码本次回执中由 Hub 发出的事件，要求唯一匹配的 `LeanCollect`，国库、原生币和完整的单个 `path` 一致，`swept = paidOut > 0` 且 `helperEth = 0`。
3. **普通模式**对比交易区块和前一区块的 `paid_total` 与日志。当前实现保守地要求交易索引为 0、累计转出增量等于前一区块余额、日志地址稳定、记录总数增加，且只有一条新增的 `Collect_token` 同时匹配区块时间、原生币金额和单个路径短指纹。以归集前的费率算出净额，并核对国库实际记录。
4. `review: true`、`empty: true`、回执缺失或复核失败时，不能认定已完成正额归集。保存证据并复查国库流水。归集成功也不表示产生了一笔新的用户充值。
