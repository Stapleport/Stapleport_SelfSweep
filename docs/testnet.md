# Stapleport Testnet 78756 · USDSP 与 TUSDT

[SelfSweep](../README.md) · [通道测试](#channel) · [补偿实测](#swap) · [Two native deposits and one withdrawal](#native)

| Network | Stapleport Testnet |
| --- | --- |
| Chain ID | `78756` / `0x133a4` |
| Public JSON-RPC | [https://rpc-test.stapleport.com](https://rpc-test.stapleport.com) |
| Native asset and gas | Test USDSP, 18 decimals |
| ERC-20 | TUSDT, 18 decimals, `0x7B14492FBb6Aa8ADE9BDFf6fdFe8BeF5a4a1291d` |
| Test funds | [Testnet faucet](https://faucet.stapleport.com/app/?chainId=78756) · Subject to eligibility and availability |

<a id="channel"></a>
## 测试通道收款 · Test a payment channel

Open a [TUSDT order](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=order&asset=TUSDT&lang=en) or select USDSP. Enter your own test treasury. Keep the channel ID. The faucet sends the simulated payment to the channel or order address. The treasury receives the proceeds after collection. Request 1 USDSP separately for the signer’s gas. For the managed service, click **Register** on the current channel **before** paying it.

1. 打开 [TUSDT 订单](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=order&asset=TUSDT&lang=zh)、[USDSP 订单](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=order&lang=zh)或[固定地址页](https://stapleport-selfsweep-lab.kflc.workers.dev/?mode=fixed&lang=zh)。确认 78756、资产和合约。在第 01 区填写「国库地址」，保存完整编号，点「查询通道地址」或「生成订单地址」。**不要向「查看示例」的地址转账。** 计划使用 [SP 代归集](control.md#managed)时，先在当前通道点击「登记」，登记成功后再测试付款。
2. 在第 02 区点「模拟付款 1 USDSP」或「模拟付款 1,000 TUSDT」。订单应收可设为同一金额。在水龙头确认框核对**本次转入的通道地址或订单地址**与**归集后入账的国库地址**，再点「确认模拟付款」。保留交易哈希，等最终确认后刷新，核对所选资产的 `received` 和 `balance`。页面还会[核对 TUSDT 回执](../site/test-payment.js)，该次交易中通道净增须为 1,000 TUSDT。若结果不明，先查原哈希和余额。
3. 在「03 归集方式」选钱包手动归集或自托管执行器。执行账号单独领取 **1 测试 USDSP** 支付 Gas。给通道转入 TUSDT 不会给执行账号补足启动资金。仅预览时，私有执行器保留 `DRY_RUN="true"`，使用独立执行账号的公开地址。
4. 预览普通归集时，核对国库已关闭仅事件模式、执行权限、预计协议费和净额。若自行确认并完成交易，等最终确认后核对 `Collect_token`、累计转出及国库实收。换新通道试精简归集，查 `LeanCollect` 回执。比较三种签名路径见[接入流程](flow.md#paths)。

[网页领币逻辑](../site/faucet.js)先查询资产和余额。领取 1 USDSP 使用 `POST /v1/claim/amount`。TUSDT 通道使用 `POST https://faucet.stapleport.com/v1/claim`，只发送下面三个字段。`target` 填第 02 区的通道地址或订单地址，`asset` 填代币合约地址，发放量取水龙头配置。以下仅展示请求体。

```json
{
  "chainId": 78756,
  "asset": "0x7B14492FBb6Aa8ADE9BDFf6fdFe8BeF5a4a1291d",
  "target": "<78756 通道地址或订单地址>"
}
```

网页会核对 TUSDT 默认发放额度，额度与 1,000 不符时暂停申请。水龙头受余额、频率和当日额度限制。也可从测试钱包手工转入小额代币。使用网关时，`/api/v1/channel` 和 `/api/v1/logs` 的 `asset` 字段填符号 `"TUSDT"`，见[只读示例](rpc.md#tusdt)。

<a id="swap"></a>
## 自托管补偿实测 · Local swap example

**网页演练。** 在自己的 TUSDT 通道选「自托管执行器 → 配置执行器 → 精简归集 · 从收款中补偿原生币」。示例可填 0.01 USDSP 和 100 基点。下载配置后按[私有部署](executor.md)保留 `DRY_RUN="true"` 和 `SCHEDULED="false"`，再[连接已有执行器](control.md)。预览时核对卖出 TUSDT 数量、净收、最低入库、执行账号收到的 USDSP 以及网络费预算。演练不签名，不能用预览证明到账。

**本机复测。** [本地分叉脚本](../scripts/test-swap-sp-fork.mjs)使用 78756 第 2160 块的状态，校验区块哈希后启动临时 Anvil。脚本在本地从直连池买入 TUSDT，将一半转给新通道，再用独立执行账号触发带补偿的 `collectLean`。公网节点只接收读取请求。无需水龙头、私钥或部署 Worker。

Use Node.js 24 (minimum 22.19.0), pnpm and Anvil on `PATH` or set `ANVIL_BIN`. The upstream RPC must serve the pinned historical state. All transactions stay on the temporary local fork.

```sh
pnpm install --frozen-lockfile
pnpm run test:fork:swap:sp
```

下面是一轮本地 `latest` 预检与回执，Gas 单价固定为 1,000 wei。脚本设置单次补偿预估上限 0.01 USDSP、预估扣款占比上限 100 基点。每轮估气和成交量可能变化。

| 核对项 | 本轮结果 |
| --- | ---: |
| 通道归集毛额 `swept` | 0.076697793533024276 TUSDT |
| 卖给池子的代币 `swept − paidOut` | 0.000000000574132362 TUSDT |
| 国库实收 `paidOut` | 0.076697792958891914 TUSDT |
| 估气 / 实耗 | 544,320 / 439,050 Gas |
| 执行账号收到 `helperEth` | 544,320,000 wei |
| 实际网络费 | 439,050,000 wei |
| 执行账号余额净增 | 105,270,000 wei |

补偿按估气计算，执行账号预先支付网络费。本例净增 `544320000 − 439050000 = 105270000` wei，其他交易也可能净支出。20% Gas 余量用于交易限额，不计入补偿。脚本核对 Hub 的 `LeanCollect`、代币 `Transfer`、交易对 `Swap`、通道累计额及双方余额。换币失败或交易回滚仍可能消耗 Gas。查看[补偿限制](executor.md#compensation)和[技术细节](rpc.md#compensation)。

<a id="native"></a>
## Two native deposits and one outgoing transfer

Use **a separate wallet you control** as the deposit address for this test. A payment channel has no wallet key for arbitrary withdrawals. The [read-only checker](../scripts/check-native.mjs) runs with Node.js 22.19+ alone. It checks known direct USDSP transfers. For TUSDT, verify ERC-20 logs instead.

1. Fund a sender wallet on the testnet. From that wallet send two separate native transfers to the same test address you control. Save both hashes. A faucet request may use a contract, so use the two wallet transfer hashes for this check.
2. From the receiving wallet send a small positive amount to another test address of your choice. Leave enough USDSP for gas. Save the destination and transfer hash.
3. From the repository root run these commands in Bash. Use public addresses and transaction hashes only.

```bash
read -r -p 'Deposit address  ' RECIPIENT
read -r -p 'First deposit hash  ' IN_1
read -r -p 'Second deposit hash  ' IN_2
node scripts/check-native.mjs "$RECIPIENT" "$IN_1" "$IN_2"
node scripts/check-native.mjs "$RECIPIENT" "$IN_1" "$IN_2" "$IN_1"
read -r -p 'Outgoing destination  ' DESTINATION
read -r -p 'Outgoing transfer hash  ' OUT
node scripts/check-native.mjs "$DESTINATION" "$OUT"
```

Expect two `finalized` rows with distinct `idempotencyKey` values. The second run should return the same two keys and total, with `duplicatesSkipped = 1`. For the outgoing transfer verify `from` equals the deposit address, `to` equals the chosen destination and `amountWei` equals the amount sent. Blocks are produced on demand. Recheck pending hashes when the RPC’s `finalized` block reaches the transaction height. This checker reads known top-level transfers only. It never signs, sends funds, scans history or updates a ledger.

## 原生币逐笔核验说明

### 1. 只用自有钱包完成测试

本节收款地址须为自己可以签名转出的测试钱包。不要拿归集通道做任意提现测试。在钱包中按上表添加 78756 测试网，核对 `eth_chainId` 返回 `0x133a4`。测试用原生 USDSP 也用于支付网络费，1 USDSP = 10¹⁸ wei。测试地址、钱包、账本和 RPC 配置均与生产环境分开。测试币只用于联调。

- **准备测试币**。用付款钱包的公开地址到[水龙头](https://faucet.stapleport.com/app/?chainId=78756)申请。符合条件时可以重复申请，每次可领额度、余额门槛和频率以页面当前规则为准。若上次申请结果不明，先核对余额和交易记录。
- **两笔入金**。把同一收款地址固定分配给一个测试账号，保存映射。用付款钱包主动发起两笔独立的原生币转账，保留各自哈希、金额和预期付款地址。水龙头可能通过合约发放，其请求哈希未必对应直接向收款地址转账的交易。
- **一笔转出**。从上述收款钱包自行发起一笔正额转账，目标任选另一个可核对的测试地址，预留网络费。转出时传给脚本的第一个参数是这笔交易的**实际目标地址**，再核对输出的 `from` 与原收款地址一致。脚本不会代签或代发交易。

在仓库根目录按上方命令输入公开信息，或使用 `node scripts/check-native.mjs <recipient> <hash> [hash...]`。复制单文件后相应调整路径。没有默认地址或哈希，缺少参数不会联网。输入地址按 20 字节十六进制格式校验，比较时忽略大小写，请在钱包中核对完整地址。

### 2. 从 RPC 证据判断每笔状态

测试网按需出块，空闲时区块高度可能保持不变。不要依靠固定等待秒数或额外等若干空块判断成功。脚本每次读取一个 `finalized` 高度，按下表逐笔核对。若刚刚出块，原命令稍后重跑即可。

| RPC 方法 | 校验内容 |
| --- | --- |
| `eth_chainId` | RPC 所在链必须为 78756 |
| `eth_getBlockByNumber("finalized", false)` | 保留本批次的最终确认高度和区块哈希 |
| `eth_getTransactionByHash(hash)` | 哈希和链号正确，`to` 为预期地址，`from` 与收款地址不同，`value` 大于零 |
| `eth_getTransactionReceipt(hash)` | 交易哈希、双方地址、区块号与哈希、交易索引均与交易一致，成功状态为 `0x1` |
| `eth_getBlockByNumber(height, false)` | 交易高度不高于本批次最终确认高度。按交易高度重取规范区块，核对区块哈希和索引对应的交易哈希。若正好在最终确认高度，还要与本批次起始哈希一致 |

| `results[].status` | 解释与处理 |
| --- | --- |
| `finalized` | 已核实成功的直接转账。核对 `from`、`to`、`amountWei` 和预期业务记录 |
| `pending` | 查不到交易、暂缺回执或尚未最终确认。核对网络和哈希后继续查询，不能凭等待时长推定成功或失败 |
| `failed` | 规范区块中的回执已最终确认，执行状态为 `0x0`。未计入金额 |
| `mismatch` | 链号、地址、正额条件、回执或规范区块证据不符。查看 `reason` 后复核 |

命令退出码 `0` 表示本次所有唯一哈希都已核实，`2` 表示至少一笔待确认、失败或不匹配。参数错误、RPC 链号错误、请求失败或缺少可用最终区块时退出码为 `1`，不要据此推进账本进度。

### 3. 重复核对同一地址

例如两笔分别转入 0.02 和 0.03 USDSP，两笔都最终确认后，`finalizedTotalWei` 为 `"50000000000000000"`，`finalizedTotalUSDSP` 为 `"0.05"`。再传入一次第一笔哈希，结果仍是两条，`duplicatesSkipped` 为 1。转出后用原地址、原两笔哈希复查，历史入金金额仍相同。这个合计只覆盖输入批次中核实成功的唯一交易，当前钱包余额还会受到转出、网络费和其他交易影响。

每笔成功结果包含 `blockNumber`、`blockHash`、`transactionIndex`、`amountWei`、`amountUSDSP` 和稳定的 `idempotencyKey`。键格式为 `78756:<小写交易哈希>`。金额按十进制字符串返回，计算使用整数 wei。若接入自己的账本，在同一数据库事务内按唯一键去重并保存核对结果。跨次运行不会共享状态，重复查询不应产生重复记账。

本例只验证已知哈希的顶层原生币转账，金额取交易 `value`。不跟踪合约内部转账、代币事件、资金后续流向或历史未提供的交易。对收款合约，转入金额也不能证明最终留存余额。若需要发现所有入金，另行实现从已保存高度开始的扫块和补查。

无需联网即可运行[模拟测试](../test/check-native.test.mjs)。

```bash
node --test test/check-native.test.mjs
```
