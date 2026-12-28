import { createConfirmation } from './chain-confirm.js'
import { createExecution } from './execution.js'
import { createWalletNav, observeWallet } from './wallet-nav.js'
import { connectWallet, createSession } from './chain.js'
import { testnet, testToken, marketForKey, marketKey } from './networks.js'
import { createInvoice, updateInvoice, newOrder } from './invoice.js'
import { claimTestUsdsp, claimTestTusdt } from './faucet.js'
import { checkTestPayment } from './test-payment.js'
import { renderSigner, renderSettings, describeMarket, definitions, node } from './present.js'
import { el, tr, short, sample, errorText, setLanguage, renderChannel, renderRecords, renderReview, renderTransaction } from './present.js'

const repo = el('repoLink').href
el('executorLink').href = repo + '/blob/main/docs/executor.md'
el('apiLink').href = repo + '/blob/main/docs/rpc.md'
el('gatewayLink').href = repo + '/blob/main/docs/gateway.md'
el('docsLink').href = repo + '/blob/main/docs/flow.md'
el('deployLink').href = 'https://deploy.workers.cloudflare.com/?url=' + repo
for (const a of document.querySelectorAll('[data-faucet]')) a.href = 'https://faucet.stapleport.com/app/?chainId=78756'
const radio = () => document.querySelector('input[name=mode]:checked').value
let account = null, chain = null, snapshot = null, records = null, offset = 0n
let balanceRequest = 0, signerGas = null, readingGas = false
let busy = false, status = null, preview = null, transaction = null, toastTimer
const testAsset = () => new URLSearchParams(location.search).get('asset') === 'TUSDT' ? testToken : testnet
let market = testAsset(), viaWorker = false, session = createSession(market)
const initialDue = () => market === testToken ? '1000' : '1'
let billing = new URLSearchParams(location.search).get('mode') === 'order', invoice = null
let proposed = null, faucet = null, claimResult = null
const pendingTx = () => transaction && !transaction.outcome && transaction.issue !== 'reverted'
const renderWalletNav = createWalletNav({
  connect: () => run(connect, 'wallet'),
  switchNetwork: () => run(switchNetwork, 'wallet'),
  copy,
})
const execution = createExecution({
  get: () => ({ network: market, session, snapshot, busy, pending: pendingTx() }),
  run, setPlan: plan => { preview = plan }, update: () => { show(null); updateControls() },
  claim: startClaim, copy, notify, refreshSigner,
})
const messages = {
  checking: () => tr('正在核对执行器、国库与授权…', 'Verifying the executor, treasury and permissions…'),
  registering: () => tr('正在向 Stapleport 登记通道…', 'Registering the channel with Stapleport…'),
  submitting: () => tr('正在请求执行器核对并签名，请勿重复提交。', 'Asking the executor to recheck and sign. Do not submit again.'),
  claimingToken: () => tr('正在请求水龙头模拟付款 1,000 TUSDT…', 'Requesting a test payment of 1,000 TUSDT…'),
  claiming: () => tr('正在给执行账号申请 1 个测试 USDSP…', 'Requesting 1 test USDSP for the signer…'),
  paying: () => tr('正在请求水龙头模拟付款 1 USDSP…', 'Requesting a test payment of 1 USDSP…'),
  reading: () => tr('正在读取已最终确认的区块…', 'Reading the finalized block…'),
  preview: () => tr('正在核对权限、余额与网络费用，模拟归集…', 'Checking permissions, balances and gas. Simulating sweep…'),
  wallet: () => tr('请在钱包中确认操作。', 'Confirm the request in your wallet.'),
  switched: () => tr('钱包已切换至 ', 'Wallet switched to ') + market.name + ' · ' + market.chainId,
  example: () => tr('这是只读示例，请勿向示例地址转账。测试时请使用自己的公开地址。', 'Read-only example. Do not pay this address. Use your own treasury for testing.'),
}
function show(code) {
  status = code
  const bar = el('notice')
  bar.hidden = !code
  bar.dataset.tone = messages[code] ? 'info' : 'warn'
  bar.textContent = code ? messages[code]?.() ?? errorText(code) : ''
}

function notify(message) {
  el('toast').textContent = message
  el('toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { el('toast').hidden = true }, 3200)
}

function showSigner() {
  renderSigner({ account, chain, snapshot, funds: signerGas, loading: readingGas })
  el('refreshSigner').disabled = busy || readingGas
  el('signerAction').disabled = busy
}

async function refreshSigner() {
  const request = ++balanceRequest
  signerGas = null
  readingGas = Boolean(execution.wallet() && account && chain === market.chainId)
  showSigner()
  if (!readingGas) return
  let funds = null
  try {
    funds = await session.signerBalance(account)
  } catch {}
  if (request !== balanceRequest) return
  signerGas = funds
  readingGas = false
  showSigner()
}

function updateControls() {
  showSigner()
  const wrongChain = account && chain !== market.chainId
  const normal = radio() === 'normal'
  const disabled = !snapshot || snapshot.treasury === sample || !snapshot.balance || (normal && (snapshot.eventSwitch || snapshot.logError))
  const pending = pendingTx()
  for (const id of ['treasury', 'order', 'example', 'derive', 'random', 'useAccount', 'logsOnly', 'language', 'checkTx', 'payLink', 'fundSigner', 'due', 'copyId']) el(id).disabled = busy
  for (const id of ['fixedMode', 'invoiceMode', 'market', 'route']) el(id).disabled = Boolean(busy || pending)
  if (invoice && invoice.treasury !== sample) {
    el('treasury').disabled = el('example').disabled = el('useAccount').disabled = true
  }
  el('fundSigner').hidden = !market.testnet || !account || wrongChain || account === sample
  if (invoice?.status === 'paid' || invoice?.status === 'overpaid') {
    el('payLink').hidden = true
    el('payText').textContent = tr('已达到应收金额，请勿重复付款。', 'Amount due reached. Do not pay again.')
  }
  document.querySelector('fieldset').disabled = busy
  el('refresh').disabled = busy || !snapshot
  el('preview').disabled = Boolean(busy || disabled || pending)
  el('older').disabled = busy || !records?.hasMore
  el('newer').disabled = busy || offset === 0n
  renderWalletNav({ account, chain, market, busy, pending })
  el('preview').querySelector('span').textContent = !disabled && !account ? tr('连接执行钱包', 'Connect signer')
    : !disabled && wrongChain ? tr('切换到 ', 'Switch to ') + market.chainId : tr('预览归集', 'Preview sweep')
  let hint = normal
    ? tr('可使用独立执行钱包支付 Gas。签名前会模拟交易，列出费用与预计入库金额。', 'A separate signer pays gas. Preview deductions and net proceeds before signing.')
    : tr('执行钱包自付 Gas，零垫付。归集结果以 LeanCollect 回执为准，不新增合约流水。', 'The signer pays gas with zero advance. Verify the LeanCollect receipt. No new stored record.')
  if (snapshot && !snapshot.balance) hint = tr('暂无可归集余额。给新通道转入对应资产后，等待最终确认并刷新。', 'No available balance. Fund a fresh channel, wait for finality and refresh.')
  if (snapshot?.eventSwitch && normal) hint = errorText('event-mode')
  if (snapshot?.logError && normal) hint = tr('暂时无法读取合约流水，刷新成功后再预览普通归集。', 'Contract records unavailable. Refresh before previewing a standard sweep.')
  if (snapshot?.treasury === sample) hint = messages.example()
  if (pending) hint = tr('已有交易在核对中。请先检查下方回执。', 'Check the pending receipt below before another sweep.')
  el('actionHint').textContent = hint
  execution.render()
}

function redraw() {
  renderSettings(market, viaWorker, billing, invoice)
  renderChannel(snapshot, records)
  el('claimResult').hidden = !claimResult?.signer
  el('paymentResult').hidden = !claimResult || Boolean(claimResult.signer)
  if (claimResult) {
    const { hash, target, state, asset, signer } = claimResult
    const caption = state === 'unknown' ? errorText('faucet-unknown')
      : state === 'confirmed' ? tr('已核实 1,000 TUSDT 到账。', '1,000 TUSDT received and finalized.')
      : asset === testToken.asset ? tr('已提交 1,000 TUSDT，刷新可核对到账。', '1,000 TUSDT submitted. Refresh to verify the transfer.')
      : tr('水龙头已提交 1 测试 USDSP，请等最终确认。', 'Faucet submitted 1 test USDSP. Wait for finality.')
    const role = signer ? tr('执行账号', 'Signer') : billing ? tr('订单地址', 'Order address') : tr('通道地址', 'Channel address')
    el(signer ? 'claimResult' : 'paymentResult').replaceChildren(node('span', role + ' ' + short(target) + ' · ' + caption), node('code', hash))
  }
  renderRecords(records, offset)
  renderTransaction(transaction)
  updateControls()
  show(status)
}

function invalidate() {
  execution.reset()
  snapshot = records = preview = invoice = claimResult = null
  if (!pendingTx()) transaction = null
  offset = 0n
  show(null)
  redraw()
}

async function run(action, message = null) {
  if (busy) return
  busy = true
  show(message)
  updateControls()
  try {
    await action()
    if (status === message) show(null)
  } catch (e) {
    show(e.code || 'rpc-failed')
    if (el('notice').getBoundingClientRect().top < 0) notify(el('notice').textContent)
  } finally {
    busy = false
    redraw()
  }
}

async function readChannel() {
  const treasury = el('treasury').value.trim()
  const order = el('order').value
  show('reading')
  if (!order || /[\s,]/u.test(order) || /^(?:0x[0-9a-f]*|[0-9a-f]{64})$/i.test(order)) {
    throw Object.assign(new Error(), { code: 'invalid-order' })
  }
  const next = await session.readSnapshot({ treasury, order })
  if (billing) invoice = invoice ? updateInvoice(invoice, next, market) : createInvoice(next, el('due').value, market)
  if (snapshot && (next.blockNumber < snapshot.blockNumber || (next.blockNumber === snapshot.blockNumber && next.blockHash !== snapshot.blockHash) || next.received < snapshot.received || next.paid < snapshot.paid)) {
    throw Object.assign(new Error(), { code: 'stale-snapshot' })
  }
  if (claimResult?.asset === testToken.asset && claimResult.target === next.address && claimResult.state !== 'confirmed') {
    claimResult.state = await checkTestPayment(session, next, claimResult)
  }
  snapshot = records = next
  offset = 0n
  show(snapshot.treasury === sample ? 'example' : null)
}

async function readPage(next) {
  const nextRecords = await session.readTreasuryLogs(el('treasury').value.trim(), { offset: next })
  if (nextRecords.logError && next !== 0n) throw Object.assign(new Error(), { code: 'rpc-failed' })
  records = nextRecords
  offset = next
}

async function connect() {
  cancelWalletRead()
  const connected = await connectWallet()
  const walletChain = Number(await globalThis.ethereum.request({ method: 'eth_chainId' }))
  walletChange(connected, walletChain)
}

async function switchNetwork() {
  const nextChain = await session.switchChain()
  walletChange(account, nextChain)
  show('switched')
}

function walletChange(nextAccount = account, nextChain = chain) {
  if (account === nextAccount && chain === nextChain) return
  account = nextAccount
  chain = nextAccount ? nextChain : null
  if (faucet?.signer === true && el('claim').open) el('claim').close()
  if (execution.wallet()) {
    if (el('confirm').open) el('confirm').close()
    preview = null
  }
  refreshSigner()
  updateControls()
}

async function previewSweep() {
  if (!snapshot || snapshot.treasury === sample) return
  if (!account) return connect()
  if (chain !== market.chainId) return switchNetwork()
  const { treasury, order } = snapshot
  const plan = await session.prepareSweep({ treasury, order, account, mode: radio() })
  if (plan.account !== account || chain !== market.chainId || plan.balance !== snapshot.balance || plan.address !== snapshot.address) {
    throw Object.assign(new Error(), { code: 'stale-plan' })
  }
  preview = plan
  renderReview(plan)
  el('confirm').showModal()
}

async function submit(plan, again = false) {
  let result
  try {
    function onHash(hash) {
      transaction = { hash, plan }
      show(null)
      renderTransaction(transaction)
      updateControls()
    }
    if (again) {
      transaction.issue = null
      renderTransaction(transaction)
    }
    if (plan.remote) {
      if (!again) onHash(await execution.submit(plan))
      result = await createConfirmation(session)(plan, transaction.hash)
    } else if (again) {
      result = await session.checkSweep(plan)
    } else {
      result = await session.sendSweep(plan, { onHash })
    }
  } catch (e) {
    if (!transaction || transaction.plan !== plan) throw e
    transaction.issue = e.code || 'rpc-failed'
    show(null)
    return
  }
  refreshSigner()
  transaction.outcome = result
  renderTransaction(transaction)
  show(null)
  if (snapshot?.address === plan.address) await readChannel()
}

async function copy(id) {
  const value = id === 'order' ? el(id).value : el(id).textContent
  if (!value) return
  try {
    await navigator.clipboard.writeText(value)
    notify(tr('已复制', 'Copied'))
  } catch {
    const range = document.createRange()
    range.selectNodeContents(el(id))
    getSelection().removeAllRanges()
    getSelection().addRange(range)
    notify(tr('请手动复制选中的内容', 'Copy the selected text manually'))
  }
}

function pickMode(useOrders) {
  if (billing === useOrders || busy || pendingTx()) return
  billing = useOrders
  const url = new URL(location.href)
  url.searchParams.set('mode', billing ? 'order' : 'fixed')
  history.replaceState(null, '', url)
  el('order').value = billing ? newOrder() : 'demo-000001'
  el('due').value = initialDue()
  invalidate()
}

function selectMarket(network) {
  if (!network || busy || pendingTx()) return
  market = network
  const url = new URL(location.href)
  if (market === testToken) url.searchParams.set('asset', 'TUSDT')
  else url.searchParams.delete('asset')
  history.replaceState(null, '', url)
  el('advance').value = ''
  el('operator').value = ''
  el('strategy').value = 'normal'
  session = createSession(market, { viaWorker })
  refreshSigner()
  el('treasury').value = ''
  el('order').value = billing ? newOrder() : market.testnet ? 'demo-000001' : 'ch-' + crypto.randomUUID()
  el('due').value = initialDue()
  invalidate()
}

function startClaim(signer) {
  if (busy || !market.testnet || (signer === true && chain !== market.chainId) || (!signer && (!snapshot || snapshot.treasury === sample))) return
  const target = signer === 'executor' ? execution.identity() : signer ? account : snapshot.address
  if (!target || target === sample) return
  const token = !signer && market === testToken
  const label = token ? '1,000 TUSDT' : '1 USDSP'
  faucet = { signer, target, token }
  const destination = billing ? tr('订单地址', 'order address') : tr('通道地址', 'channel address')
  el('claimTitle').textContent = signer ? tr('给执行账号备 Gas', 'Fund the signer for gas')
    : tr('模拟付款 ', 'Simulate a payment of ') + label
  el('claimConfirm').textContent = signer ? tr('确认领取 ', 'Request ') + label : tr('确认模拟付款', 'Simulate payment')
  definitions('claimReview', [
    [tr('网络', 'Network'), 'Stapleport Testnet · 78756'],
    [tr('金额', 'Amount'), signer ? label : null],
    [tr('代币合约', 'Token contract'), token ? testToken.token : null],
    [signer ? tr('执行账号', 'Signer') : tr('本次转入 · ' + destination, 'Pay ' + destination), target],
    [tr('归集后入账 · 国库', 'Sweep to treasury'), signer ? null : snapshot.treasury],
  ])
  el('claimNote').textContent = signer
    ? tr('水龙头将测试 USDSP 发给执行账号，用于支付 Gas。无需钱包签名。', 'The faucet sends test USDSP to the signer for gas. No wallet signature required.')
    : tr('由水龙头模拟付款，无需钱包签名。到账后刷新查看。', 'The faucet simulates the payment. No wallet signature needed. Refresh after it arrives.')
  el('claim').showModal()
}

async function requestTestFunds({ target, signer, token }) {
  const intended = signer === 'executor' ? execution.identity() : signer ? account : snapshot?.address
  if (!market.testnet || token !== (!signer && market === testToken) || (signer === true && chain !== market.chainId) || target !== intended) throw Object.assign(new Error(), { code: 'stale-plan' })
  claimResult = null
  try {
    const request = token ? claimTestTusdt : claimTestUsdsp
    const result = await request({ chainId: market.chainId, target, amount: token ? 1000 : 1 })
    claimResult = { ...result, signer, asset: token ? testToken.asset : testnet.asset, state: 'pending' }
  } catch (error) {
    if (error.hash) claimResult = { target, signer, hash: error.hash, state: 'unknown', asset: token ? testToken.asset : testnet.asset, amount: token ? 1000 : 1 }
    throw error
  }
  if (signer === 'executor') await execution.refreshGas()
  else if (signer) refreshSigner()
  else await readChannel()
}

el('market').onchange = () => {
  const next = marketForKey(el('market').value)
  el('market').value = marketKey(market)
  if (busy || pendingTx() || !next || next === market) return
  if (next.testnet) return selectMarket(next)
  proposed = next
  definitions('marketReview', describeMarket(next))
  el('chooseMarket').showModal()
}
el('chooseMarket').onclose = () => { if (!el('chooseMarket').open) proposed = null }
el('acceptMarket').onclick = () => {
  selectMarket(proposed)
  el('chooseMarket').close()
}
el('route').onchange = () => {
  if (busy || pendingTx()) return
  viaWorker = el('route').value === 'worker'
  session = createSession(market, { viaWorker })
  refreshSigner()
  show(null)
  redraw()
  if (snapshot) run(readChannel, 'reading')
  else if (records) run(() => readPage(offset), 'reading')
}
el('fixedMode').onclick = () => pickMode(false)
el('invoiceMode').onclick = () => pickMode(true)
el('payLink').onclick = () => startClaim(false)
el('fundSigner').onclick = () => startClaim(true)
el('claim').onclose = () => { if (!el('claim').open) faucet = null }
el('claimConfirm').onclick = () => {
  const request = faucet
  el('claim').close()
  if (request) run(() => requestTestFunds(request), request.signer ? 'claiming' : request.token ? 'claimingToken' : 'paying')
}
el('copyId').onclick = () => copy('order')
el('copyCall').onclick = () => copy('command')
for (const id of ['order', 'treasury', 'due']) el(id).oninput = invalidate
for (const control of document.querySelectorAll('[name="mode"]')) control.onchange = updateControls
for (const close of document.querySelectorAll('[data-close]')) close.onclick = () => close.closest('dialog').close()
el('guideOpen').onclick = () => el('guide').showModal()
el('confirm').onclose = () => { if (!el('confirm').open) preview = null }
el('language').onclick = () => { setLanguage(true); redraw() }
el('signerAction').onclick = () => run(account ? switchNetwork : connect, 'wallet')
el('copySigner').onclick = () => copy('signerAddress')
el('refreshSigner').onclick = refreshSigner
el('useAccount').onclick = () => run(async () => {
  if (!account) await connect()
  el('treasury').value = account
  invalidate()
}, 'wallet')
el('random').onclick = () => {
  el('order').value = billing ? newOrder() : 'ch-' + crypto.randomUUID()
  if (el('treasury').value.trim() === sample && billing) el('treasury').value = ''
  invalidate()
}
el('query').onsubmit = event => {
  event.preventDefault()
  run(readChannel, 'reading')
}
el('example').onclick = () => {
  el('treasury').value = sample
  el('order').value = billing ? newOrder() : 'demo-000001'
  el('due').value = initialDue()
  invalidate()
  run(readChannel, 'reading')
}
el('refresh').onclick = () => {
  refreshSigner()
  run(readChannel, 'reading')
}
el('copyAddress').onclick = () => copy('address')
el('copyHash').onclick = () => copy('hash')
el('logsOnly').onclick = () => run(() => readPage(0n), 'reading')
el('older').onclick = () => run(() => readPage(offset + 50n), 'reading')
el('newer').onclick = () => run(() => readPage(offset - 50n), 'reading')
el('preview').onclick = () => run(previewSweep, account && chain === market.chainId ? 'preview' : 'wallet')
el('submitTx').onclick = () => {
  const plan = preview
  el('confirm').close()
  if (plan && !plan.dryRun) run(() => submit(plan), plan.remote ? 'submitting' : 'wallet')
}
el('checkTx').onclick = () => run(() => submit(transaction.plan, true), 'reading')
el('order').value = billing ? newOrder() : 'demo-000001'
el('due').value = initialDue()
setLanguage()
redraw()
const cancelWalletRead = observeWallet(walletChange)
