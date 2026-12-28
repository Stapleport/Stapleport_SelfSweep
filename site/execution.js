import { formatEther, formatUnits, zeroAddress } from 'viem'
import { executorBase, executorRequest } from './executor-client.js'
import { executorBody, readExecutorStatus, readExecutorPlan } from './executor-plan.js'
import { configVars, executorAddress } from './sweep-config.js'
import { prepareRegistration, registerChannel } from './managed.js'
import { definitions, describeMarket, el, errorText, renderReview, sample, short, tr } from './present.js'
import template from '../wrangler.sweep.jsonc'

const fail = code => { throw Object.assign(new Error(code), { code }) }
const types = ['self', 'wallet', 'service']
const allowed = snap => Boolean(snap && snap.treasury !== sample)
const needChannel = () => tr('先在上方用自己的国库地址查询收款通道。', 'Look up a channel with your own treasury address first.')
const privateNote = () => tr('请确认网址属于你自己的服务。仅在核对时向该网址发送专用令牌，本页不保存令牌。', 'Verify this gateway belongs to you. Only this gateway receives the control token. The page keeps it in memory.')

export function createExecution({ get, run, setPlan, update, claim, copy, notify }) {
  let method = 'self', linking = false, access = null, proposal = null, registration = null
  let read = 0, gas = null, lastAddress = null, uncertain = false
  const repo = el('repoLink').href
  el('controlLink').href = repo + '/blob/main/docs/control.md'

  function disconnect() {
    access = proposal = null
    el('controlToken').value = ''
    el('remoteAddress').textContent = ''
    el('remoteDetails').replaceChildren()
  }

  function reset() {
    disconnect()
    registration = null
    uncertain = false
    gas = lastAddress = null
    read++
  }

  function identity() {
    if (method !== 'self') return null
    if (linking) return access?.status.account ?? null
    const { network, snapshot } = get()
    try { return executorAddress(el('operator').value, network, snapshot) }
    catch { return null }
  }

  async function refreshGas() {
    const { session } = get()
    const seq = ++read
    lastAddress = identity()
    gas = null
    render()
    if (!lastAddress) return
    let amount = null
    try { amount = await session.signerBalance(lastAddress) } catch {}
    if (seq !== read || session !== get().session || lastAddress !== identity()) return
    gas = amount
    render()
  }

  function configure() {
    const { network, snapshot } = get()
    const vars = configVars({ network, snapshot, strategy: el('strategy').value, operator: el('operator').value,
      advance: el('advance').value.trim(), share: el('share').value.trim() })
    const config = { ...template, vars: { ...template.vars, ...vars } }
    const file = new Blob([JSON.stringify(config, null, 2) + '\n'], { type: 'application/json' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(file)
    link.download = 'wrangler.sweep.local.jsonc'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 15000)
    notify(tr('已生成模拟配置，部署步骤见「部署说明」。', 'Preview config generated. See Private deployment for setup.'))
  }

  async function connect() {
    const { network, snapshot } = get()
    if (!allowed(snapshot)) fail('invalid-snapshot')
    const base = executorBase(el('executorUrl').value)
    const token = el('controlToken').value || access?.token
    disconnect()
    const body = executorBody({ network, snapshot, mode: 'lean', gasMode: 'manual' })
    const reply = await executorRequest({ base, token, action: 'status', body })
    const status = readExecutorStatus(reply, { network, snapshot })
    if (snapshot !== get().snapshot || network !== get().network) fail('stale-plan')
    access = { status, base, token }
    el('executorUrl').value = base
    lastAddress = status.account
    gas = status.gasBalance
    uncertain = false
  }

  async function preview() {
    const { network, snapshot, session } = get()
    if (!access || uncertain || !allowed(snapshot)) fail('stale-plan')
    const { base, token, status } = access
    const { mode, gasMode } = status
    const body = executorBody({ network, snapshot, mode, gasMode })
    const reply = await executorRequest({ base, token, action: 'preview', body })
    const plan = await readExecutorPlan(reply, { session, snapshot, status })
    if (status !== access?.status || snapshot !== get().snapshot || session !== get().session) fail('stale-plan')
    proposal = { plan, body, access }
    setPlan(plan)
    renderReview(plan)
    el('confirm').showModal()
  }

  async function submit(plan) {
    if (!access || proposal?.plan !== plan || access !== proposal.access || access.status.dryRun || uncertain ||
      plan.address !== get().snapshot?.address || plan.validUntil <= Math.floor(Date.now() / 1000)) fail('stale-plan')
    const { base, token } = access
    const body = { ...proposal.body, planId: plan.planId, validUntil: plan.validUntil, deadline: String(plan.deadline) }
    proposal = null
    try {
      const { hash } = await executorRequest({ base, token, action: 'submit', body })
      disconnect()
      return hash
    } catch (error) {
      uncertain = ['executor-unknown', 'submission_unknown', 'pending_tx', 'executor_busy'].includes(error.code)
      throw error
    }
  }

  function showRegistration() {
    const { network, snapshot } = get()
    if (!allowed(snapshot) || registration) return
    const { body } = prepareRegistration({ network, snapshot })
    definitions('serviceReview', [...describeMarket(network),
      [tr('国库', 'Treasury'), body.treasury], [tr('通道编号', 'Channel ID'), body.channel],
      [tr('收款地址', 'Payment address'), snapshot.address],
      [tr('当前待归集', 'Current balance'), formatUnits(snapshot.balance, network.decimals) + ' ' + network.asset],
    ])
    el('registration').showModal()
  }

  async function register() {
    const { network, snapshot } = get()
    if (!allowed(snapshot) || registration) return
    try { registration = await registerChannel({ network, snapshot }) }
    catch (error) {
      if (error.code === 'managed-unknown') registration = { unknown: true }
      throw error
    }
  }

  function renderService({ network, snapshot, busy, pending }) {
    let hint = ''
    if (!allowed(snapshot)) hint = needChannel()
    else {
      try { prepareRegistration({ network, snapshot }) }
      catch (error) { hint = errorText(error.code) }
    }
    el('register').disabled = Boolean(busy || pending || registration || hint)
    el('serviceStatus').dataset.blocked = String(Boolean(hint || registration?.unknown))
    el('serviceStatus').textContent = hint || (registration?.unknown ? errorText('managed-unknown') : registration ?
      (registration.reused ? tr('此通道已登记。', 'Already registered. ') : tr('已登记。', 'Registered. ')) +
      (registration.listed ? tr('已进入代归集列表，请继续核对回执。', 'Listed for service. Verify the final receipt.') :
        tr('尚未进入执行列表，等待新增收款和费用检查。', 'Waiting for new funds and fee checks.')) :
      tr('登记将向 SP 发送通道资料，确认前不会提交。', 'Channel details are shared with Stapleport only after confirmation.'))
  }

  function renderRemote({ network, snapshot, busy, pending }) {
    const s = access?.status
    const enabled = allowed(snapshot)
    el('remoteNote').textContent = enabled ? privateNote() : needChannel()
    el('checkExecutor').disabled = Boolean(busy || pending || !enabled)
    el('checkExecutor').querySelector('span').textContent = s ? tr('刷新执行器', 'Refresh executor') : tr('核对执行器', 'Check executor')
    el('controlToken').placeholder = s ? tr('已连接 · 仅当前页面有效', 'Connected · this page only') : 'ssx_…'
    el('remoteSummary').hidden = !s
    if (!s) return
    el('remoteState').textContent = s.dryRun ? tr('仅模拟', 'Preview only') :
      s.scheduled ? tr('定时归集已开启', 'Scheduled sweeps on') : tr('手动触发 · 服务签名', 'Manual trigger · server signing')
    el('remoteAddress').textContent = s.account
    el('fundRemote').hidden = !network.testnet
    const auto = s.gasMode === 'auto'
    const normal = s.mode === 'normal'
    const asset = value => formatUnits(value, network.decimals) + ' ' + network.asset
    const native = value => formatEther(value) + ' ' + network.gas
    definitions('remoteDetails', [
      [tr('网络', 'Network'), network.name + ' · ' + network.chainId],
      [tr('国库', 'Treasury'), s.treasury], [tr('Gas 余额', 'Gas balance'), native(gas ?? s.gasBalance)],
      [tr('归集方式', 'Method'), normal ? tr('普通归集 · 合约流水', 'Standard · stored records') : tr('精简归集 · 链上回执', 'Lean · receipt')],
      [tr('执行费用', 'Gas funding'), auto ? tr('每次从收款中补偿', 'Reimburse from each sweep') : tr('执行账号自备', 'Executor pays')],
      [tr('起归金额', 'Minimum'), asset(s.threshold)],
      [tr('预估补偿上限', 'Quote caps'), auto ? native(s.maxAdvanceWei) + ' · ' + s.maxShareBps / 100 + '%' : null],
      [tr('待核交易', 'Pending transaction'), s.pendingTx],
    ])
    const stop = uncertain || s.pendingTx ? errorText('pending_tx') :
      !s.registered ? errorText('channel_unlisted') : !s.authorized ? errorText('no-permission') :
      normal && (snapshot.eventSwitch || snapshot.logError) ? errorText('event-mode') :
      !snapshot.balance || snapshot.balance < s.threshold ? errorText('below_threshold') :
      (gas ?? s.gasBalance) === 0n ? errorText('gas_reserve') : ''
    el('remoteReady').dataset.blocked = String(Boolean(stop))
    el('remoteReady').textContent = stop || (s.dryRun ? tr('可预览费用和净额，不会签名或广播。', 'Preview fees and proceeds without signing or broadcasting.') :
      tr('核对执行地址和服务端策略，预览后再确认。', 'Check the signer and policy before confirming a sweep.'))
    el('previewRemote').disabled = Boolean(stop || busy || pending)
  }

  function renderSetup({ network, snapshot, busy }) {
    const strategy = el('strategy').value
    const auto = strategy === 'reimburse'
    const native = network.token === zeroAddress
    el('limits').hidden = !auto
    el('advanceLabel').textContent = tr('单次预估补偿上限 · ', 'Max reimbursement per quote · ') + network.gas
    el('strategyHint').textContent = strategy === 'normal' ?
      tr('执行账号自备原生币付 Gas。归集后可按国库读取合约流水，预览中显示协议费和预计净额。', 'The executor pays gas. Standard sweeps store treasury records. Preview protocol fees and net proceeds.') :
      !auto ? tr('执行账号自备原生币付 Gas，收款全额归入国库。精简归集只核对交易回执。', 'The executor pays gas. Lean sweeps send the gross amount to the treasury. Verify the receipt.') :
      (native ? tr('从本次原生币收款中直接拆出补偿。', 'Reimbursement comes directly from native proceeds. ') :
        tr('合约将一小部分收款兑换成原生币补偿执行账号，余款入库。', 'The contract swaps a small portion into native currency for the executor and pays the treasury the rest. ')) +
        tr('执行账号先付 Gas，补偿按估气计算。精简归集只留回执，合约比例上限 1.5%。', 'The executor fronts gas. Reimbursement uses an estimate. Lean sweeps have a receipt and a 1.5% contract cap.')
    const valid = allowed(snapshot)
    const id = identity()
    el('operatorInfo').hidden = !id
    el('fundOperator').hidden = !network.testnet
    el('operatorFunds').textContent = id && gas != null && lastAddress === id ?
      tr('Gas 余额 ', 'Gas balance ') + formatEther(gas) + ' ' + network.gas : id ? short(id) : ''
    el('setupNote').textContent = !valid ? needChannel() :
      el('operator').value && !id ? errorText('executor-address') :
      network.name + ' · ' + network.chainId + ' · ' + tr('国库 ', 'Treasury ') + short(snapshot.treasury) + ' · ' + snapshot.order
    el('downloadConfig').disabled = Boolean(busy || !valid || !id)
  }

  function render() {
    const state = get()
    const { busy, pending } = state
    for (const type of types) {
      const button = el(type + 'Method')
      button.setAttribute('aria-pressed', String(type === method))
      button.disabled = Boolean(busy || pending)
      el(type + 'Panel').hidden = type !== method
    }
    el('connect').hidden = method !== 'wallet'
    for (const input of document.querySelectorAll('#selfPanel input, #selfPanel select, #selfPanel button')) {
      input.disabled = Boolean(busy || pending)
    }
    el('linkExecutor').setAttribute('aria-pressed', String(linking))
    el('setupExecutor').setAttribute('aria-pressed', String(!linking))
    el('setupPanel').hidden = linking
    el('remotePanel').hidden = !linking
    if (method === 'service') renderService(state)
    if (method === 'self') {
      if (linking) renderRemote(state)
      else renderSetup(state)
    }
  }

  for (const type of types) el(type + 'Method').onclick = () => {
    if (type === method) return
    disconnect()
    method = type
    update()
    if (type === 'self' && !linking) refreshGas()
  }
  for (const link of [true, false]) el(link ? 'linkExecutor' : 'setupExecutor').onclick = () => {
    if (link === linking) return
    disconnect()
    linking = link
    update()
    if (!link) refreshGas()
  }
  el('operator').oninput = () => { ++read; gas = null; render() }
  el('operator').onchange = refreshGas
  el('strategy').onchange = render
  el('downloadConfig').onclick = () => run(configure)
  el('executorUrl').oninput = () => { disconnect(); render() }
  el('controlToken').oninput = () => { access = proposal = null; render() }
  el('sameOrigin').onclick = () => { disconnect(); el('executorUrl').value = location.origin; render() }
  el('forgetExecutor').onclick = () => { disconnect(); update() }
  el('checkExecutor').onclick = () => run(connect, 'checking')
  el('previewRemote').onclick = () => run(preview, 'preview')
  el('fundOperator').onclick = el('fundRemote').onclick = () => claim('executor')
  el('copyOperator').onclick = () => copy('remoteAddress')
  el('register').onclick = () => run(showRegistration)
  el('confirmRegistration').onclick = () => {
    el('registration').close()
    run(register, 'registering')
  }
  window.addEventListener('pagehide', disconnect)
  return { render, reset, identity, refreshGas, submit, wallet: () => method === 'wallet' }
}
