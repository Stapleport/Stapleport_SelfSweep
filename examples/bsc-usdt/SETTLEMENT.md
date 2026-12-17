# Reconciling a BSC USDT checkout

Run `node examples/bsc-usdt/settlement.mjs` from the repository root with Node 22 or later. This offline example contains normalized values from one project-funded mainnet order. It sends no requests and needs no keys. It illustrates merchant accounting for a managed Collect sweep, separate from deploying SelfSweep.

| Measured event | Seconds from payment |
| --- | ---: |
| Payment block | 0 |
| Sweep block | 3 |
| Receipt recorded by the service | 8 |
| Delivery link sent by the store | 31 |

These are observations from an older fulfillment flow. The last row measures the send operation, not receipt by the buyer. Do not use these timings as a service guarantee.

The buyer transferred 1 USDT. The treasury received 0.989749614066254363 USDT and the other transfer accounted for 0.010250385933745637 USDT. Counting the intermediate transfer again would double the apparent turnover. Record the payer's BNB transaction cost separately from the sweep transaction cost. The script rejects an unexplained difference of even one base unit.

The example assumes a complete set of classified transfers for a single payment. For live orders independently verify chain, token, destination, channel and confirmation policy. Do not use this accounting check alone to grant access.

[English walkthrough](https://collect.stapleport.com/developers/guides/bsc-settlement/en/) · [WooCommerce installation and checksum](https://collect.stapleport.com/developers/guides/woocommerce/en/) · [Paymenter, FOSSBilling, EPay V1 and Node.js](https://collect.stapleport.com/developers/guides/integrations/en/)

## 中文复算

在仓库根目录用 Node 22 或更新版本执行上面的命令。输入来自一笔项目自付的 BSC 主网订单，已去掉钱包和订单标识。脚本只做离线计算，不联网、不签名。示例对应 Collect 托管归集，部署 SelfSweep 无需运行此例。

从付款区块算起，3 秒后归集，8 秒后系统记录确认，31 秒后商店发送下载链接。这是旧流程的一次记录，不能推断买家何时读到消息或下一单的耗时。脚本将付款金额、商户净收和差额分别核对，防止把中间转账重复记为收入。两笔交易各自的 BNB 网络费单独列账。实际开通权限还需核对链、代币、收款地址、通道及确认策略。

[完整案例](https://collect.stapleport.com/developers/guides/bsc-settlement/) · [WooCommerce 安装与校验](https://collect.stapleport.com/developers/guides/woocommerce/) · [插件和 SDK](https://collect.stapleport.com/developers/guides/integrations/)
