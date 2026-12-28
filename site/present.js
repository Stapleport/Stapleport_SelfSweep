import { formatEther, formatUnits, zeroAddress, encodeFunctionData } from 'viem'
import { hubAbi } from './chain-read.js'
import { testnet, markets } from './networks.js'

export const el = id => document.getElementById(id)
const translations = Array.from(document.querySelectorAll('[data-en]'), node => [node, node.textContent])
const requested = new URLSearchParams(location.search).get('lang')
let english = requested ? requested === 'en' : !navigator.language.toLowerCase().startsWith('zh')
export const tr = (zh, en) => english ? en : zh
export const short = s => s.slice(0, 6) + '…' + s.slice(-4)
let market = testnet
let viaWorker = false
const units = value => formatUnits(value, market.decimals)
const amount = value => units(value) + ' ' + market.asset
const gas = value => formatEther(value) + ' ' + market.gas
export const sample = '0x1111111111111111111111111111111111111111'
const date = block => new Date(Number(block) * 1000).toISOString().replace('T', ' ').slice(0, 19)
const messages = {
  'invalid-address': ['请填写非零的 EVM 公开地址，检查长度及大小写校验。', 'Check the nonzero EVM address and its checksum.'],
  'invalid-order': ['通道编号首尾不能有空格，请勿填写密钥、助记词或个人信息。', 'Use a channel ID without spaces, keys or personal details.'],
  'no-wallet': ['请在带有 EVM 钱包的浏览器中打开。只读查询无需连接钱包。', 'Open this page in a browser with an EVM wallet. You can read without one.'],
  'no-account': ['请先在钱包中选择执行账户。', 'Select a signing account in your wallet.'],
  'chain-mismatch': ['钱包或 RPC 的链不匹配。请核对所选链 ID。', 'Check that both wallet and RPC are on the selected chain.'],
  'account-changed': ['签名账户已变化，请重新连接并预览。', 'Account changed. Reconnect and preview again.'],
  'switch-rejected': ['已取消切换网络。', 'Network switch cancelled.'],
  'user-rejected': ['已取消钱包请求。', 'Wallet request cancelled.'],
  'wallet-failed': ['钱包请求未成功，请先在钱包中核对交易状态。', 'Wallet request failed. Check your wallet activity before retrying.'],
  'no-permission': ['该国库限制了归集权限，请使用国库或已授权执行钱包。', 'This treasury requires the authorized signer or the treasury itself.'],
  'unverified-logic': ['暂无法核实归集合约实现，已停止签名。', 'Could not verify the contract implementation. Signing stopped.'],
  'event-mode': ['此国库只发事件，不存合约流水。如需演示存储，请换用默认设置的测试国库。', 'This treasury uses events only. Use a test treasury with default settings for stored records.'],
  'empty-balance': ['通道当前没有待归集金额。', 'There is no available balance to sweep.'],
  'gas-price-high': ['当前 Gas 单价超过页面上限，请稍后再试。', 'Gas price exceeds the app cap. Try later.'],
  'insufficient-funds': ['执行钱包需要少量所选链的原生币支付 Gas。', 'The signer needs the selected chain’s native currency for gas.'],
  'simulation-failed': ['交易模拟未通过，未请求签名。请核对权限、余额和网络。', 'Simulation failed. Check authorization, balance and network. No signature requested.'],
  'stale-plan': ['余额、费用或合约状态有变化，请刷新后重新预览。', 'Balance, fees or contract state changed. Refresh and preview again.'],
  'invalid-fee': ['费用异常，请核对合约设置。', 'Check the contract fee settings.'],
  'receipt-pending': ['等待最终确认。请保留交易哈希，稍后重新核对，无需重复签名。', 'Awaiting finality. Keep the hash and recheck the receipt without signing again.'],
  'receipt-unverified': ['交易信息无法核实，请保留哈希并核对钱包与合约记录。', 'Transaction details could not be verified. Keep the hash and check the wallet and contract records.'],
  reverted: ['链上交易已回滚，网络仍可能收取 Gas。', 'Transaction reverted. Network gas may still be charged.'],
  'rpc-failed': ['暂未能核实链上数据，请刷新或切换读取方式。', 'Could not verify data from the RPC. Refresh or change the read route.'],
  'invalid-amount': ['请填写大于零的金额，检查小数位和数值范围。', 'Enter a positive amount within the asset precision and range.'],
  'channel-used': ['这个地址已有收款记录，请为新订单生成新编号。', 'This address already received funds. Generate a fresh order ID.'],
  'invoice-mismatch': ['网络、资产或订单不一致，请核对原订单。', 'Check the original order, network and asset.'],
  'invalid-snapshot': ['数据不完整，请重新查询。', 'Incomplete channel data. Read again.'],
  'stale-snapshot': ['区块或累计金额与上次读取冲突，已保留上次结果。', 'Block or totals conflict with the last reading. Previous results retained.'],
  'random-unavailable': ['请使用支持安全随机数的 HTTPS 浏览器。', 'Use an HTTPS browser with secure random IDs.'],
  'invalid-gas': ['Gas 预估超出允许范围，已停止签名。', 'Gas estimate outside the allowed range. Signing stopped.'],
  'faucet-unavailable': ['水龙头暂不可用，可查看水龙头页面的当前规则。', 'Faucet unavailable. Check the current limits on the faucet page.'],
  'faucet-balance': ['该地址已有足够的测试币，超过水龙头领取门槛。', 'The address already meets the faucet balance threshold.'],
  'faucet-rejected': ['水龙头拒绝了请求，请检查收款地址和额度。', 'Faucet declined. Check the recipient and availability.'],
  'faucet-unknown': ['领取结果尚未确认。请先刷新余额、核对记录，避免重复领取。', 'Faucet result unknown. Check the balances and activity before requesting again.'],
  'faucet-busy': ['该地址已有一笔领取请求。', 'A request is pending for that address.'],
  busy: ['当前通道已有交易请求，请先完成该笔。', 'A request for this channel is already in progress.'],
}

export function errorText(code) {
  return tr(...(messages[code] || messages['rpc-failed']))
}

export function setLanguage(toggle = false) {
  if (toggle) english = !english
  document.documentElement.lang = tr('zh-Hans', 'en')
  document.title = tr('收款与归集', 'Receive and sweep') + ' · SelfSweep'
  for (const [node, zh] of translations) node.textContent = tr(zh, node.dataset.en)
  el('language').textContent = tr('EN', '中文')
  el('guideOpen').setAttribute('aria-label', tr('使用指南', 'Guide'))
  el('copyAddress').setAttribute('aria-label', tr('复制收款地址', 'Copy payment address'))
  el('copySigner').setAttribute('aria-label', tr('复制执行地址', 'Copy signer address'))
  el('refreshSigner').setAttribute('aria-label', tr('刷新 Gas 余额', 'Refresh gas balance'))
  el('refreshSigner').title = el('refreshSigner').getAttribute('aria-label')
  el('copyHash').setAttribute('aria-label', tr('复制交易哈希', 'Copy transaction hash'))
  if (toggle) {
    const url = new URL(location.href)
    url.searchParams.set('lang', tr('zh', 'en'))
    history.replaceState(null, '', url)
  }
}

export function node(tag, value, cls) {
  const result = document.createElement(tag)
  if (value != null) result.textContent = String(value)
  if (cls) result.className = cls
  return result
}

export function definitions(id, values) {
  el(id).replaceChildren(...values.flatMap(([name, value]) => value == null ? [] : [node('dt', name), node('dd', value)]))
}

export function describeMarket(network) {
  return [
    [tr('网络', 'Network'), network.name + ' · ' + network.chainId],
    [tr('收款资产', 'Asset'), network.asset + ' · ' + network.decimals + ' decimals'],
    [tr('代币合约', 'Token'), network.token === zeroAddress ? tr('原生币', 'Native') : network.token],
    [tr('网络费', 'Gas currency'), network.gas], ['Hub', network.hub],
  ]
}

export function renderSettings(network, worker, billing, invoice) {
  market = network
  viaWorker = worker
  const test = market.testnet
  const asset = market.asset
  const label = market.name + ' · ' + market.chainId
  document.body.dataset.live = String(!test)
  el('market').replaceChildren(...markets.map(m => {
    const name = m.testnet ? tr('SP 测试链', 'SP Testnet') : m.chainId === 78753 ? tr('SP 正式链', 'SP Mainnet') : m.chainId === 56 ? 'BSC' : m.name
    const option = node('option', name + ' · ' + m.asset)
    option.value = String(m.chainId)
    option.selected = market === m
    return option
  }))
  el('route').value = viaWorker ? 'worker' : 'direct'
  el('market').setAttribute('aria-label', tr('网络和资产', 'Network and asset'))
  el('route').setAttribute('aria-label', tr('读取方式', 'RPC connection'))
  el('chainBadge').textContent = label.toUpperCase() + (test ? '' : ' · MAINNET')
  el('asset').textContent = asset
  el('live').hidden = test
  el('live').textContent = label + ' · ' + asset + tr(' 为真实资产，网络费以 ', ' uses real funds. Gas is paid in ') + market.gas +
    tr(' 结算。转账前核对链和代币。', '. Check the chain and token before payment.') +
    ([1, 42161, 8453].includes(market.chainId) ? tr(' 最终确认可能需要十几分钟。', ' Finality can take several minutes.') : '')
  el('tagline').textContent = billing
    ? tr('每笔订单使用独立地址。核对应收和实收，再归集到国库。', 'Give each order its own address. Verify payment and sweep to your treasury.')
    : tr('每位用户一个固定地址，归集到国库后直接查合约流水。', 'Give each user a fixed address. Sweep to your treasury and read on-chain records.')
  for (const link of document.querySelectorAll('[data-faucet]')) link.hidden = !test
  el('testGuide').hidden = !test
  el('liveGuide').hidden = test
  el('footerNote').textContent = test ? tr('测试链 · 请勿转入真实资产', 'Testnet · Never send real assets') : tr('正式网 · 真实资产与网络费', 'Mainnet · Real funds and network fees')
  el('fixedMode').setAttribute('aria-pressed', String(!billing))
  el('invoiceMode').setAttribute('aria-pressed', String(billing))
  el('setupTitle').textContent = billing ? tr('设置订单', 'Set up an order') : tr('设置收款通道', 'Set up a channel')
  el('orderLabel').textContent = billing ? tr('订单编号', 'Order ID') : tr('通道编号', 'Channel ID')
  el('random').textContent = billing ? tr('新订单', 'New order') : tr('随机生成', 'Randomize')
  el('orderNote').textContent = billing
    ? tr('演示仅在本页保留。请复制编号，之后可在固定地址模式查询。', 'This demo stays in the open page. Save the ID for lookup in Fixed address.')
    : tr('区分大小写。同一用户再次收款时，复用原编号。', 'Case-sensitive. Save the same ID for repeat payments.')
  el('priceLabel').textContent = tr('应收金额', 'Amount due') + ' · ' + asset
  el('deriveText').textContent = billing ? (invoice ? tr('核对付款', 'Check payment') : tr('生成订单地址', 'Create order')) : tr('查询收款地址', 'Get payment address')
  el('illustration').textContent = billing ? tr('一单一地址，按金额核对到账', 'One address per order') : tr('一人一地址，统一归集到国库', 'One address per user, one treasury')
  el('startText').textContent = billing ? tr('填写国库和应收金额，生成独立收款地址。', 'Enter your treasury and the amount due to start.') : tr('填写国库地址和通道编号，查询时无需连接钱包。', 'Enter a treasury and channel ID. Reading needs no wallet.')
  el('order').readOnly = billing
  el('due').readOnly = !!invoice
  el('price').hidden = !billing
  el('copyId').hidden = !billing
  el('bill').hidden = !invoice
  if (invoice) {
    const labels = { waiting: tr('待付款', 'Awaiting payment'), partial: tr('部分付款', 'Partially paid'),
      paid: tr('已付清', 'Paid in full'), overpaid: tr('超额付款，请核对', 'Overpaid · Review') }
    el('bill').dataset.state = invoice.status
    el('billState').textContent = labels[invoice.status]
    el('billProgress').textContent = tr('实收 / 应收 ', 'Received / due ') + units(invoice.received) + ' / ' + amount(invoice.expected)
  }
}

export function renderSigner({ account, chain, snapshot, funds, loading }) {
  const aligned = account && chain === market.chainId
  const same = account && account.toLowerCase() === el('treasury').value.trim().toLowerCase()
  const restricted = snapshot && snapshot.collectAuth !== zeroAddress
  const blocked = restricted && account && !same && snapshot.collectAuth !== account
  el('signerAddress').textContent = account || tr('未连接执行钱包', 'No signer connected')
  el('signerAddress').dataset.empty = String(!account)
  el('copySigner').hidden = !account
  el('signerMeta').hidden = !account
  el('signerAction').hidden = Boolean(aligned)
  el('signerActionText').textContent = !account ? tr('连接执行钱包', 'Connect signer')
    : tr('切换到 ', 'Switch to ') + market.chainId
  el('refreshSigner').hidden = !aligned
  el('signerRole').hidden = !account || (!same && !snapshot)
  el('signerRole').dataset.warn = String(Boolean(same || blocked))
  el('signerRole').textContent = same ? tr('与国库同址', 'Same as treasury')
    : blocked ? tr('此钱包未获授权', 'Signer not authorized')
      : restricted ? tr('已获授权', 'Authorized signer') : tr('独立执行地址', 'Separate signer')
  const name = markets.find(item => item.chainId === chain)?.name
  el('signerChain').textContent = !account ? '' : (name || tr('钱包网络', 'Wallet chain')) + ' · ' + chain
  el('signerFunds').textContent = !account ? '' : !aligned ? tr('钱包网络不匹配', 'Network mismatch')
    : loading ? tr('正在查询余额…', 'Reading balance…')
      : funds == null ? tr('Gas 余额暂不可用', 'Gas balance unavailable')
        : tr('Gas 余额 ', 'Gas balance ') + gas(funds)
  el('signerNote').textContent = same
    ? tr('当前由国库钱包签名和支付 Gas。建议在钱包中切换到独立执行账户，私钥始终留在钱包。', 'This treasury wallet signs and pays gas. Use a separate signer to keep the treasury offline.')
    : tr('使用连接的钱包签名和支付 Gas，私钥留在钱包。切换执行地址请在钱包中切换账户。', 'Your wallet signs and pays gas. Keep the key in your wallet and switch accounts there to change signers.')
}

function renderSnippet(snap) {
  el('snippet').hidden = !snap
  if (!snap) return
  const { treasury, path, blockNumber } = snap
  const url = viaWorker ? location.origin + '/api/v1/channel' : market.rpc
  const payload = viaWorker ? { chainId: market.chainId, treasury, path } : {
    jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{
      to: market.hub, data: encodeFunctionData({ abi: hubAbi, functionName: 'gettokensreceiveds',
        args: [treasury, [{ token: market.token, paths: [path] }]] }),
    }, '0x' + blockNumber.toString(16)],
  }
  el('snippetTitle').textContent = viaWorker ? 'POST /api/v1/channel' : 'eth_call · gettokensreceiveds'
  el('command').textContent = "curl -fsS '" + url + "' -H 'Content-Type: application/json' --data '" + JSON.stringify(payload) + "'"
}

export function renderChannel(snap, records) {
  renderSnippet(snap)
  const current = snap || records
  el('idle').hidden = Boolean(snap)
  el('result').hidden = !snap
  el('auth').textContent = !snap ? '' : snap.collectAuth === zeroAddress
    ? tr('允许第三方触发', 'Open to third-party signers')
    : tr('指定执行人', 'Authorized signer') + ' ' + short(snap.collectAuth)
  definitions('network', [
    ...describeMarket(market),
    [tr('读取方式', 'Read route'), viaWorker ? location.origin + market.readRpc : tr('直连 RPC', 'Direct RPC')],
    ['RPC', market.rpc], ['LongSystemLog', current?.logAddress],
    [tr('国库', 'Treasury'), current?.treasury],
    [tr('通道路径', 'Channel path'), snap?.path],
    [tr('触发权限', 'Permission'), snap?.collectAuth === zeroAddress ? tr('开放', 'Open') : snap?.collectAuth],
    [tr('普通归集记录', 'Standard records'), snap && (snap.eventSwitch ? tr('仅事件', 'Events only') : 'LongSystemLog')],
    ['Finalized', current && '#' + current.blockNumber + ' · ' + date(current.timestamp) + ' UTC'],
    [tr('区块哈希', 'Block hash'), current?.blockHash],
  ])
  if (!snap) return
  const example = snap.treasury === sample
  el('address').textContent = snap.address
  el('copyAddress').hidden = example
  el('payLink').hidden = !market.testnet || example
  for (const key of ['balance', 'paid', 'received']) el(key).textContent = units(snap[key])
  el('height').textContent = 'Finalized #' + snap.blockNumber
  el('payText').textContent = example
    ? tr('示例只供查看。请换成自己的国库地址再测试。', 'Read-only example. Use your own treasury to test payments.')
    : !market.testnet ? market.name + ' · ' + market.asset + tr('，仅转入已核对的资产。', ' only. Check the asset before transfer.')
      : snap.paid > 0n
        ? tr('激活后，原生币再次转入可能直接入库。', 'Further native payments may forward immediately.')
        : tr('用水龙头模拟付款，到账后刷新查看。', 'Simulate a payment with the faucet, then refresh.')
}

export function renderRecords(info, offset) {
  const target = el('records')
  target.replaceChildren()
  el('pages').hidden = true
  el('recordsText').textContent = tr('通过 getUserLogs 读取已最终确认的归集。一条归集流水可能合并多笔转入。', 'Read finalized sweeps via getUserLogs. One sweep can include multiple deposits.')
  if (!info) return
  el('recordsText').textContent = short(info.treasury) + ' · Finalized #' + info.blockNumber + ' · ' +
    market.asset + tr(' · 通道指纹仅辅助核对，一条流水可包含多笔转入。', ' · Fingerprints are hints. One record can include several payments.')
  if (info.logError) {
    target.append(node('div', tr('合约流水暂时读取失败，请重试。', 'Could not load the contract records. Try again.'), 'empty'))
    return
  }
  if (!info.logs.length) {
    target.append(node('div', tr('本页暂无该资产的归集流水。精简归集请查看交易回执。', 'No records for this asset on this page. Check the receipt for Lean sweeps.'), 'empty'))
  } else {
    const table = node('table')
    const head = table.createTHead().insertRow()
    for (const title of ['ID', tr('时间', 'Time') + ' · UTC', tr('通道指纹', 'Fingerprint'), tr('归集毛额', 'Gross') + ' · ' + market.asset]) head.append(node('th', title))
    const body = table.createTBody()
    for (const row of info.logs) {
      const cells = body.insertRow()
      cells.append(node('td', '#' + row.id), node('td', date(row.timestamp)), node('td', row.paths.join(' · ') || '—', 'mono'), node('td', units(row.amount)))
    }
    target.append(table)
  }
  el('pages').hidden = !info.hasMore && offset === 0n
  el('page').textContent = tr('国库全部记录 ', 'All treasury records ') + info.logTotal + ' · ' + tr('第 ', 'Page ') + (offset / 50n + 1n) + tr(' 页', '')
}

export function renderReview(plan) {
  el('signNote').textContent = (market.testnet ? tr('测试链。', 'Testnet. ') : tr('正式网，使用真实资产。', 'Mainnet. Real funds and fees. ')) +
    tr('交易附带金额为 0，请在钱包核对链、Hub、方法和 Gas。', 'Transaction value is zero. Verify the chain, Hub, method and gas in your wallet.')
  if (market.chainId === 8453) el('signNote').textContent += tr(' Base 的 L1 数据费和可能的运营费另计。', ' On Base, L1 data and any operator fees are additional.')
  definitions('review', [
    ...describeMarket(market),
    [tr('方式', 'Method'), plan.mode === 'normal' ? 'imputationall · LongSystemLog' : 'collectLean · LeanCollect'],
    [tr('执行钱包', 'Signer'), plan.account], [tr('收款通道', 'Channel'), plan.address],
    [tr('目标国库', 'Treasury'), plan.treasury], [tr('归集毛额', 'Gross'), amount(plan.balance)],
    [tr('预计扣费', 'Est. deductions'), amount(plan.fee)], [tr('预计入库', 'Est. net'), amount(plan.net)],
    [tr('Gas 上限', 'Gas limit'), plan.gas], [tr('预估执行费上限', 'Execution gas budget'), gas(plan.gasCost)],
  ])
}

export function renderTransaction(tx) {
  el('transaction').hidden = !tx
  if (!tx) return
  const { hash, outcome: result, issue } = tx
  el('hash').textContent = hash
  el('checkTx').hidden = Boolean(result) || !issue || issue === 'reverted'
  el('txAmount').textContent = ''
  el('txState').textContent = issue ? errorText(issue) : tr('已提交，等待链上最终确认…', 'Submitted. Waiting for finality…')
  if (!result) return
  el('txState').textContent = result.review ? tr('交易成功且已最终确认，请人工核对国库记录和实际入库金额。', 'Finalized successfully. Check the treasury records to verify the payout.')
    : result.empty ? tr('已最终确认，本次没有归集到余额。', 'Finalized with no funds swept.')
      : tr('已最终确认，入库 ', 'Finalized · Net ') + amount(result.paidOut)
  el('txAmount').textContent = '#' + result.blockNumber + tr(' · 执行费 ', ' · Execution gas ') + gas(result.gasCost) +
    (market.chainId === 8453 ? (result.l1Fee == null ? tr(' · 另有 L1 费用', ' · L1 fees extra') : ' · L1 ' + gas(result.l1Fee)) : '') +
    (result.logId == null ? '' : ' · ' + tr('合约流水', 'Record') + ' #' + result.logId)
}
