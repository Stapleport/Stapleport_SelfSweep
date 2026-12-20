# 两笔同价订单，刷新了三次，应该生成几个收款地址？

[English](./CREATE2.md) · [实验源码](./addresses.mjs) · [分笔到账实验](./README.md)

两个买家各下了一单 10 USDT。其中一个扫完二维码又刷新了页面。我们需要两个地址。刷新时要找回第一张二维码上的地址，否则钱到了旧地址，订单却在等新地址。

## 跑四次只读调用

在仓库根目录使用 Node.js 24 或更新版本。脚本读取 BNB Smart Chain 主网（56）上的 Stapleport Collect 合约。无需账号、钱包或私钥，不创建订单，不发送交易。**演示参数公开，切勿转账。**

```sh
cd examples/bsc-usdt
npm ci --ignore-scripts
node addresses.mjs
node --test addresses.test.mjs shop.test.mjs
```

默认使用公共 HTTPS RPC，也可以用 `RPC_URL` 指定支持 finalized 区块的可信 BSC 节点。安装依赖后，最后一行测试可离线运行。实测区块 139735219 的三个比较结果均为 true。你运行时区块高度会变化。

| 调用 | 国库 | 通道字符串 | 与第一次比较 |
| --- | --- | --- | --- |
| 首次打开订单 | A | demo-invoice-1001 | 作为基准 |
| 刷新同一订单 | A | demo-invoice-1001 | 地址相同 |
| 第二个买家下单 | A | demo-invoice-1002 | 地址不同 |
| 另一家商户 | B | demo-invoice-1001 | 地址不同 |

**这三个结果只验证地址关系，不能作为付款凭证。** 两单金额相同，不影响地址计算。

## 地址为什么可以提前算出来

[EIP-1014](https://eips.ethereum.org/EIPS/eip-1014) 规定 CREATE2 地址取决于部署者、盐和初始化代码哈希。这套部署将通道原文按 UTF-8 编码后计算 Keccak-256 得到 path，再对紧密拼接的国库地址和 path 求哈希得到盐。代理目标、国库和 path 也写在初始化代码里。只拿订单号去算会漏掉这些输入。

接入时可直接用[固定部署与 ABI](./collect.json)查询。实验先核对链和合约版本，在同一个已最终确认的高度读取四次，最后复查区块哈希。用 viem 读取的核心代码如下。

```js
const path = keccak256(stringToBytes(channel))
const wallet = await client.readContract({
  address: hub, abi, functionName: 'getwalletadd',
  args: [treasury, path], blockNumber
})
```

预测地址只需要读节点。首次归集可能部署通道钱包，复用已部署的钱包有机会节省这部分 Gas。长期收款码适合复用，商城订单需要区分每笔付款，应当一单一通道。独立执行钱包可以支付归集 Gas，国库私钥可离线保存。

## 二维码展示前，订单系统要先落库

1. 用内部订单号做唯一键，在事务里为新订单分配随机且唯一的通道。并发刷新或请求超时，取回已有记录。示例里可预测的通道名只用于演示。
2. 固定链、合约、国库、通道、path、收款地址、代币合约、精度、正整数最小单位金额和截止时间。这里的 BSC USDT 使用固定合约和 18 位精度。展示二维码前保存核实过的累计到账基线和区块哈希。若重新推导的地址不一致，暂停核查。
3. 按同一通道和币种读 `gettokensreceiveds`。买家先付 6，归集转走 6，再付 4。余额可能只有 4，累计到账增量却是 10。运行 `npm run demo` 可用 SQLite 重放。核实主链历史、最终性、付款时限和足额增量。迟付、超付或证据不足转人工，国库净收另行对账。
4. 在同一事务内更新支付状态并写入带唯一订单键的发货任务。消费端重试也要按该键去重。测试单不能触发真实交付。

国库私钥离线仍需防范前端二维码被替换。要保护配置和展示链路，监控升级权限和待归集余额，并限制执行钱包的 Gas 预算。

## 根据业务选接入方式

分配通道前，先比较[一单一地址和复用地址](https://collect.stapleport.com/developers/guides/order-addresses/)的对账方式，再估算[首次和后续归集费用](https://collect.stapleport.com/developers/guides/sweep-costs/)。

- [直连合约](https://collect.stapleport.com/developers/)适合自己管理订单和归集策略。只读查询不会安排归集。仓库里的范围扫描 Worker 无法自行发现任意随机通道。
- [托管订单 API](https://collect.stapleport.com/developers/managed-api/) 和[中文 OpenAPI](https://collect.stapleport.com/openapi.zh.json)提供托管建单和符合条件的归集。保存返回的订单绑定与基线，重试时复用。
- 已有商城可先试[测试网流程](https://collect.stapleport.com/quickstart/)，再按各插件支持的网络和资产选 [SDK 或插件](https://collect.stapleport.com/developers/guides/integrations/)。
