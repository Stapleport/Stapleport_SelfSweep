# Test native USDSP transfers on Stapleport 78756

Verify **two deposits to one address and one outgoing transfer** using your own test wallets. The [read-only checker](../scripts/check-native.mjs) runs with Node.js 22.19+ alone. You can copy that single file. No Collect integration, API key, wallet connection or package installation is required.

| Network | Stapleport Testnet |
| --- | --- |
| Chain ID | `78756` / `0x133a4` |
| Public JSON-RPC | [https://rpc-test.stapleport.com](https://rpc-test.stapleport.com) |
| Native asset and gas | Test USDSP, 18 decimals |
| Test funds | [Open the testnet faucet](https://faucet.stapleport.com/app/?chainId=78756). Repeat requests are possible subject to the faucet’s current limits and eligibility rules. |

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

## 中文验收说明

### 1. 只用自有地址完成测试

在钱包中按上表添加 78756 测试网，核对 `eth_chainId` 返回 `0x133a4`。测试用原生 USDSP 也用于支付网络费，1 USDSP = 10¹⁸ wei。测试地址、钱包、账本和 RPC 配置均与生产环境分开。测试币只用于联调。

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
