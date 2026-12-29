# Stapleport Collect · BSC USDT merchant example

[简体中文](#中文指南) · [Developer guide](https://collect.stapleport.com/developers/en/) · [Recovery guide](https://collect.stapleport.com/developers/guides/recovery/en/)

For integration help, please email [agent@stapleport.com](mailto:agent@stapleport.com) first. See [other contact options](https://stapleport.com/contact/).

How do you reconcile a 10 USDT invoice when the customer pays 6, a sweep empties the address, and the customer pays the remaining 4? Run the example below. It uses the same order logic as the read-only BNB Smart Chain CLI.

**Never send funds to demo addresses or enter a private key or seed phrase.** This example cannot sign, broadcast, sweep funds or deliver goods.

## Try it offline

Use Node.js 24+ and npm in this directory. Installation needs the npm registry or a populated cache. Both commands after installation run offline with an in-memory SQLite database. Node may print an experimental SQLite warning.

```sh
npm ci --ignore-scripts
npm run demo
npm test
```

The simulation shows USDT. A sweep moves the first 6 from the balance into the cumulative amount swept. The order keeps credit for both payments.

| Step | Balance | Swept | Credited | Status | newlyConfirmed |
| --- | ---: | ---: | ---: | --- | --- |
| First payment | 6 | 0 | 6 | pending | false |
| Sweep | 0 | 6 | 6 | pending | false |
| Second payment | 4 | 6 | 10 | confirmed | true |
| Retry | 4 | 6 | 10 | confirmed | false |

## Optional read-only mainnet check

Set `RPC_URL` locally to a trusted HTTPS BSC endpoint supporting `finalized` and historical reads. Set `TREASURY` to a verified public merchant payout address. Only `preview` needs `OPERATOR`, an authorized caller's public address. Keep RPC URLs private. These commands contact the [official chain list](https://api.stapleport.com/v1/chains?project=imputations) and your RPC.

```sh
node shop.mjs create invoice-1 10 1800
node shop.mjs create invoice-1 10 1800
node shop.mjs check invoice-1
node shop.mjs preview invoice-1
```

- `create ID AMOUNT [TTL_SECONDS]` saves a random channel before reading the chain. It stores the derived invoice address (`wallet`), initial cumulative receipt and block hash together in `./orders.sqlite`. The default lifetime is 1,800 seconds from the initial block time. Retry with identical terms in the same directory. Changed terms fail. Keep the database private and backed up.
- Use `invoice-1234` for a new order. Ambiguous hex IDs such as `0x1234` are rejected on creation. Existing orders retain their original UTF-8 channel encoding. Ship [receipts.js](./receipts.js) with the example. The reader's `isPaid` checks the minimum amount only. The shop also checks timing and sends excess payments to review.
- `check` reads once. Repeat it to refresh. The CLI reports decimal strings in base units (1 USDT = 10¹⁸). It computes `delta = balance + paid_total - baseline`. Exact payment observed by expiry can be confirmed once by `create` or `check`. Partial payments stay pending until expiry. An unpaid expired invoice is `expired`. Excess, a total below baseline or a first full or partial payment observed after expiry requires `review`.
- `preview` verifies `logicOf(0xd8af2e8f)` and `collect_auth`, checks authorization and simulates a nonempty `collectLean(treasury, token, paths, 0, 0, 0)` via `eth_call` without recording confirmation. Zero `collect_auth` allows any caller. Otherwise the treasury or configured caller may trigger the sweep. Empty balances return `skipped-empty`. Both SP chains `78756` and `78753` are supported with zero-fee `collectLean`; local `31337` requires confirming `logicOf(0xd8af2e8f)` yourself. Protocol fee is zero: the balance goes to the treasury in full and the operator pays BNB gas separately. `node collect.mjs --preview` and `node shop.mjs preview ID` produce the same unsigned calldata, simulation and zero-fee preview. Estimates can change. Reconcile actual treasury proceeds separately.

## Before adapting this example

Review the [contract specification](https://collect.stapleport.com/docs/contract.md), [ABI](./collect.json) and [JavaScript reader](./collect.mjs). The standalone reader uses the latest height. The order CLI verifies BSC 56, the pinned hub and USDT, contract code, version, 18 decimals and finalized block hashes. A failed read, changed hash or inconsistent configuration stops the command. Hold the order for investigation. Never treat an error as zero received.

Protect the treasury configuration and invoice display. Check node freshness, time, finality and order expiry independently. Keep review decisions in durable storage. A conditional SQLite update can record confirmation once, but a crash can lose the output. Commit a durable delivery job with the order transition and deduplicate fulfillment by order ID. Use the [hosted orders API](https://collect.stapleport.com/quickstart/en/#api) if you need managed monitoring. This direct example creates no hosted orders.

## 中文指南

[开发指南](https://collect.stapleport.com/developers/) · [异常处理](https://collect.stapleport.com/developers/guides/recovery/)

接入遇到问题，请优先发邮件至 [agent@stapleport.com](mailto:agent@stapleport.com)。也可查看[其他联系方式](https://stapleport.com/contact/#zh)。

**请勿向演示地址付款，也不要输入私钥或助记词。** 示例不签名、不广播、不执行归集或发货。

使用 Node.js 24+ 和 npm，在本目录运行以下命令。安装需要访问 npm 或已有依赖缓存。演示和测试都使用内存 SQLite，可离线运行。Node 可能提示 SQLite 仍为实验功能。

```sh
npm ci --ignore-scripts
npm run demo
npm test
```

演示一笔 10 USDT 订单。先付 6，归集后余额归零，累计到账仍是 6。补付 4 后订单变为 `confirmed`，仅首次确认返回 `newlyConfirmed=true`。重复核对不会再确认一次。

### 可选的主网只读核对

在本地设置支持 `finalized` 和历史区块读取的可信 HTTPS BSC 节点 `RPC_URL`，以及商户已核实的公开收款国库地址 `TREASURY`。仅预览需要获准调用者的公开地址 `OPERATOR`。请勿公开节点网址。以下命令会请求官方链列表和指定节点。

```sh
node shop.mjs create invoice-1 10 1800
node shop.mjs create invoice-1 10 1800
node shop.mjs check invoice-1
node shop.mjs preview invoice-1
```

- `create` 依次接收订单号、USDT 金额和有效秒数，默认从初始区块时间起 1,800 秒。先保存随机通道，再把订单地址 `wallet`、累计到账基线和区块哈希一起写入当前目录的 `orders.sqlite`。在原目录按相同参数重试会复用原单，改动参数会报错。请保护并备份数据库。
- 新订单可用 `invoice-1234`，拒绝 `0x1234` 这类歧义编号。原单重试和查询沿用原通道的 UTF-8 编码。单独复制示例时请带上 [receipts.js](./receipts.js)。读取器的 `isPaid` 只判断是否达到应付金额，订单程序还会检查时限，超付转人工复核。
- `check` 每次核对一次。金额以最小单位的十进制字符串输出，1 USDT 等于 10¹⁸ 单位。按 `delta = balance + paid_total - baseline` 判断到账。截止前或截止时刚好足额，`create` 或 `check` 可记录一次确认。到期前少付为 `pending`，到期未付为 `expired`。超额、累计低于基线或逾期才观察到足额或部分付款均需 `review`。
- `preview` 核验 `logicOf(0xd8af2e8f)` 与 `collect_auth`，余额非零时用 `eth_call` 模拟 `collectLean(treasury, token, paths, 0, 0, 0)`，不记录确认。空余额返回 `skipped-empty`。`collect_auth` 为零时任何人可触发，否则仅限国库或指定地址。SP 链 `78756`、`78753` 已支持零费 `collectLean`；本地 `31337` 链需自行确认 `logicOf(0xd8af2e8f)`。协议费为零、链上垫付为零：当前余额全额入国库，实际执行者另付 BNB 网络费，预估可能变化，国库净入账须另行核对。`node collect.mjs --preview` 与 `node shop.mjs preview ID` 的模拟、未签名交易与零费预览口径一致。

### 用于生产前

先核对[合约规范](https://collect.stapleport.com/docs/contract.md)、[ABI](./collect.json) 和[读取示例](./collect.mjs)。独立读取器使用最新高度。订单程序检查 BSC 56、固定合约和 USDT 地址、合约代码、版本、18 位精度与已敲定区块哈希。读取失败、哈希变化或配置不一致时停止并人工复核，不能按零到账处理。

保护国库配置和订单展示，另行核对节点延迟、实际时间、最终性与有效期。持久化人工复核决定。SQLite 条件更新只记录一次确认，进程中断可能丢失输出。生产环境应在同一事务中更新订单并写入持久化发货队列，按订单号去重。此示例不创建托管订单，需要托管监控可参考[订单 API](https://collect.stapleport.com/quickstart/#api)。
