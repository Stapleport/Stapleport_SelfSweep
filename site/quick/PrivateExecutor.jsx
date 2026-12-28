import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { formatEther, formatUnits, zeroAddress } from 'viem'
import { executorBase, executorRequest } from '@quick-engine/executor-client.js'
import { executorBody, readExecutorPlan, readExecutorStatus } from '@quick-engine/executor-plan.js'
import { configVars, executorAddress } from '@quick-engine/sweep-config.js'
import { errorText } from '@quick-engine/errors.js'
import template from '@quick-template'

const guide = 'https://github.com/Stapleport/Stapleport_SelfSweep/blob/main/docs/'
const uncertainCodes = new Set(['executor-unknown', 'submission_unknown', 'pending_tx', 'pending_nonce', 'nonce_mismatch', 'executor_busy'])
const fail = code => { throw Object.assign(new Error(code), { code }) }
const native = (value, network) => formatEther(value) + ' ' + network.gas
const same = (a, b) => Boolean(a && b && a.toLowerCase() === b.toLowerCase())

function impediment(status, snapshot, funds, uncertain) {
  if (uncertain || status.pendingTx) return 'pending_tx'
  if (!status.registered) return 'channel_unlisted'
  if (!status.authorized || ![zeroAddress, status.account].some(value => same(value, snapshot.collectAuth))) return 'no-permission'
  if (status.mode === 'normal' && (snapshot.eventSwitch || snapshot.logError)) return 'event-mode'
  if (!snapshot.balance || snapshot.balance < status.threshold) return 'below_threshold'
  if (!funds) return 'gas_reserve'
  return null
}

function requireCurrent(plan, snapshot) {
  const now = Math.floor(Date.now() / 1000)
  if (!snapshot || !same(plan.address, snapshot.address) || !same(plan.treasury, snapshot.treasury)
    || !same(plan.path, snapshot.path) || !same(plan.collectAuth, snapshot.collectAuth)
    || plan.balance !== snapshot.balance || plan.paid !== snapshot.paid || plan.received !== snapshot.received
    || (plan.mode === 'normal' && (snapshot.eventSwitch || snapshot.logError || !same(plan.logAddress, snapshot.logAddress)
      || plan.feeExempt !== snapshot.feeExempt))) fail('stale-plan')
  if (plan.validUntil <= now) fail('preview_expired')
  if (plan.deadline && plan.deadline <= BigInt(now + 10)) fail('quote_expired')
}

function GasBalance({ target, initial, session, network, busy, t, claimGas, onBalance }) {
  const [reading, setReading] = useState(0)
  const [result, setResult] = useState(null)
  useEffect(() => {
    if (initial != null && !reading) return
    let active = true
    session.signerBalance(target).then(amount => {
      if (!active) return
      setResult(amount)
      onBalance?.(amount)
    }, () => { if (active) setResult('error') })
    return () => { active = false }
  }, [session, target, initial, reading, onBalance])

  const funds = result ?? initial
  const retry = () => { setResult(null); setReading(n => n + 1) }
  return <div className="cq-row cq-private-gas">
    <span aria-live="polite">
      {t('Gas 余额', 'Gas balance')} <b>{funds === 'error' ? t('暂不可用', 'Unavailable')
        : funds == null ? '—' : native(funds, network)}</b>
    </span>
    {(initial == null || result === 'error') && <button type="button" className="cq-btn" disabled={busy}
      onClick={retry}>{t('刷新余额', 'Refresh balance')}</button>}
    {network.testnet && <button type="button" className="cq-btn" disabled={busy}
      onClick={async () => { await claimGas(target); retry() }}>
      {t('给执行账号领 1 USDSP', 'Get 1 test USDSP for gas')}
    </button>}
  </div>
}

function Setup({ network, snapshot, session, busy, run, t, claimGas }) {
  const [operator, setOperator] = useState('')
  const [strategy, setStrategy] = useState('normal')
  const [advance, setAdvance] = useState('')
  const [share, setShare] = useState('100')
  const [touched, setTouched] = useState(false)
  const [downloaded, setDownloaded] = useState(false)
  const auto = strategy === 'reimburse'
  let address, vars, problem
  try {
    address = executorAddress(operator, network, snapshot)
    vars = configVars({ network, snapshot, operator, strategy, advance: advance.trim(), share: share.trim() })
  } catch (error) {
    if (error.code === 'executor-address' ? touched : error.code !== 'executor-cap' || advance || !share) problem = error.code
  }
  const policy = strategy === 'normal'
    ? t('执行账号支付 Gas，合约记录国库流水。预览会列出协议费与净额。', 'The executor pays gas. Treasury records are stored on-chain. Preview fees and net proceeds.')
    : !auto
      ? t('执行账号支付 Gas，收款全额入库，交易回执可查。', 'The executor pays gas. The full amount goes to the treasury. Verify the receipt.')
      : network.token === zeroAddress
        ? t('执行账号先付 Gas，再按估算从本次原生币收款中补偿。', 'The executor fronts gas and receives an estimated reimbursement from native proceeds.')
        : t('执行账号先付 Gas，合约按估算卖出部分收款换取原生币补偿，余款入库。', 'The executor fronts gas. The contract swaps part of the payment for an estimated reimbursement and sends the rest to the treasury.')

  async function download() {
    if (!vars) fail(problem || 'invalid-snapshot')
    const config = { ...template, vars: { ...template.vars, ...vars } }
    const file = new Blob([JSON.stringify(config, null, 2) + '\n'], { type: 'application/json' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(file)
    link.download = 'wrangler.sweep.local.jsonc'
    try {
      link.click()
      setDownloaded(true)
    } finally {
      setTimeout(() => URL.revokeObjectURL(link.href), 15000)
    }
  }

  return <details className="cq-private-setup">
    <summary>{t('还没有执行器？生成部署配置', 'Set up a new executor')}</summary>
    <div className="cq-private-stack" onChangeCapture={() => setDownloaded(false)}>
      <div className="cq-private-fields">
        <label>{t('执行账号公开地址', 'Executor public address')}
          <input className="cq-field" type="text" autoComplete="off" spellCheck={false} autoCapitalize="none"
            placeholder="0x…" disabled={busy} value={operator} aria-invalid={touched && !address}
            onBlur={() => setTouched(true)} onChange={event => {
              const value = event.target.value.trim()
              setOperator(value.length <= 42 ? value : '')
              setTouched(value.length > 42)
            }} />
        </label>
        <label>{t('归集与费用', 'Sweep and gas policy')}
          <select className="cq-field" value={strategy} disabled={busy} onChange={event => setStrategy(event.target.value)}>
            <option value="normal">{t('普通归集 · 自备 Gas', 'Standard · self-funded gas')}</option>
            <option value="lean">{t('精简归集 · 自备 Gas', 'Lean · self-funded gas')}</option>
            <option value="reimburse">{t('精简归集 · 从收款补偿 Gas', 'Lean · reimburse from proceeds')}</option>
          </select>
        </label>
      </div>
      <div className="cq-note">{policy}</div>
      {auto && <>
        <div className="cq-private-fields">
          <label>{t('单次预估补偿上限', 'Quote cap per sweep')} · {network.gas}
            <input className="cq-field" type="text" inputMode="decimal" placeholder={t('请输入正数', 'Positive amount')} autoComplete="off"
              disabled={busy} value={advance} onChange={event => setAdvance(event.target.value)} />
          </label>
          <label>{t('比例上限 · 1–150 基点', 'Share cap · 1–150 bps')}
            <input className="cq-field" type="text" inputMode="numeric" maxLength={3} autoComplete="off"
              disabled={busy} value={share} onChange={event => setShare(event.target.value)} />
          </label>
        </div>
        <div className="cq-note">{t('100 基点为 1%。实际补偿可能高于或低于网络费，合约比例上限为 1.5%。',
          '100 bps equals 1%. Reimbursement may differ from actual gas costs. The contract caps the share at 1.5%.')}</div>
      </>}
      {problem && <div className="cq-error" role="alert">{errorText(problem, t)}</div>}
      {address && touched && <GasBalance key={address} target={address} {...{ network, session, t, busy, claimGas }} />}
      <div className="cq-note">{network.name} · {network.asset} · {t('国库', 'Treasury')} <code>{snapshot.treasury}</code>
        {vars && <div>{t('通道编号', 'Channel ID')} <code>{vars.CHANNEL_ORDERS}</code></div>}
      </div>
      <div className="cq-note">{t('配置含通道编号，默认仅模拟并关闭定时任务。执行私钥只放在自己的私有 Worker 中。',
        'The file includes your channel ID. It starts in preview mode with scheduling off. Keep the signing key in your private Worker only.')}</div>
      <div className="cq-row cq-private-actions">
        <a href={guide + 'executor.md'} target="_blank" rel="noopener noreferrer">{t('部署说明', 'Deployment guide')}</a>
        <button className="cq-btn" type="button" disabled={busy || !vars} onClick={() => run(download)}>
          {downloaded ? t('重新下载配置', 'Download again') : t('下载执行器配置', 'Download config')}
        </button>
      </div>
    </div>
  </details>
}

function Executor({ network, snapshot, session, account, chain, t, busy, run, refresh, claimGas, onPreview }) {
  const url = useRef(null)
  const secret = useRef(null)
  const current = useRef(snapshot)
  const access = useRef(null)
  const proposal = useRef(null)
  const epoch = useRef(0)
  const [status, setStatus] = useState(null)
  const [gateway, setGateway] = useState('')
  const [gas, setGas] = useState(null)
  const [uncertain, setUncertain] = useState(false)
  const [copied, setCopied] = useState('')

  function clear() {
    epoch.current++
    proposal.current = null
    access.current = null
    if (secret.current) secret.current.value = ''
  }

  function disconnect() {
    clear()
    setStatus(null)
    setGas(null)
    setCopied('')
    setUncertain(false)
  }

  useLayoutEffect(() => { current.current = snapshot }, [snapshot])
  useLayoutEffect(() => {
    window.addEventListener('pagehide', disconnect)
    return () => {
      window.removeEventListener('pagehide', disconnect)
      clear()
    }
  }, [])

  async function connect() {
    const previous = access.current
    const token = previous?.token ?? secret.current.value
    if (secret.current) secret.current.value = ''
    const base = previous?.base ?? executorBase(url.current.value)
    const sequence = ++epoch.current
    proposal.current = null
    try {
      if (previous) await refresh()
      if (sequence !== epoch.current) fail('stale-plan')
      const body = executorBody({ network, snapshot: current.current, mode: 'lean', gasMode: 'manual' })
      const reply = await executorRequest({ base, token, action: 'status', body })
      if (sequence !== epoch.current) return
      const next = readExecutorStatus(reply, { network, snapshot: current.current })
      access.current = { base, token, status: next }
      setGateway(base)
      setCopied('')
      setGas(null)
      setUncertain(false)
      setStatus(next)
    } catch (error) {
      if (sequence === epoch.current) disconnect()
      throw error
    }
  }

  async function send(plan) {
    const request = proposal.current
    const active = access.current
    if (!active || request?.plan !== plan || active.status !== request.status || plan.dryRun) fail('stale-plan')
    proposal.current = null
    requireCurrent(plan, current.current)
    const body = { ...request.body, planId: plan.planId, validUntil: plan.validUntil, deadline: String(plan.deadline) }
    try {
      const { hash } = await executorRequest({ base: active.base, token: active.token, action: 'submit', body })
      if (active === access.current) disconnect()
      return hash
    } catch (error) {
      if (active === access.current && (error.hash || uncertainCodes.has(error.code))) setUncertain(true)
      throw error
    }
  }

  const blocked = status && impediment(status, snapshot, gas ?? status.gasBalance, uncertain)
  async function preview() {
    proposal.current = null
    if (!status || access.current?.status !== status || blocked) fail(blocked || 'stale-plan')
    const { mode, gasMode } = status
    const body = executorBody({ network, snapshot, mode, gasMode })
    const reply = await executorRequest({ base: access.current.base, token: access.current.token, action: 'preview', body })
    if (status !== access.current?.status) fail('stale-plan')
    const plan = await readExecutorPlan(reply, { session, snapshot, status })
    if (status !== access.current?.status) fail('stale-plan')
    requireCurrent(plan, current.current)
    if (!plan.dryRun) proposal.current = { plan, body, status }
    onPreview(plan, plan.dryRun ? null : () => send(plan))
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(status.account)
      setCopied('ok')
    } catch { setCopied('manual') }
  }

  const facts = status && [
    [t('网络', 'Network'), network.name + ' · ' + network.chainId + ' · ' + network.asset],
    [t('目标国库', 'Treasury'), <code>{status.treasury}</code>],
    [t('归集方式', 'Method'), status.mode === 'normal' ? t('普通归集 · 合约流水', 'Standard · stored records') : t('精简归集 · 交易回执', 'Lean · receipt')],
    [t('Gas 来源', 'Gas funding'), status.gasMode === 'auto' ? t('执行账号垫付，从收款补偿', 'Executor fronts gas, reimbursed from proceeds') : t('执行账号自备', 'Executor pays')],
    [t('起归金额', 'Minimum'), formatUnits(status.threshold, network.decimals) + ' ' + network.asset],
    [t('Gas 预留', 'Gas reserve'), t('预算的 ' + status.gasReserveX + ' 倍', status.gasReserveX + '× budget')],
    [t('预估补偿上限', 'Quote caps'), status.gasMode === 'auto' ? native(status.maxAdvanceWei, network) + ' · ' + status.maxShareBps / 100 + '%' : null],
    [t('待核交易', 'Pending transaction'), status.pendingTx && <code>{status.pendingTx}</code>],
  ]

  return <section className="cq-private cq-private-stack" aria-label={t('自托管执行器', 'Private executor')}>
    {!status ? <>
      <div className="cq-row cq-private-actions">
        <strong>{t('连接已有执行器', 'Connect your executor')}</strong>
        <a href={guide + 'control.md'} target="_blank" rel="noopener noreferrer">{t('网关与令牌配置', 'Gateway and token setup')}</a>
      </div>
      <div className="cq-private-fields">
        <label>{t('执行器网关网址', 'Gateway URL')}
          <input ref={url} className="cq-field" type="text" inputMode="url" autoComplete="off" autoCapitalize="none"
            spellCheck={false} placeholder="https://sweep.example.com" disabled={busy} defaultValue={gateway}
            onInput={clear} />
        </label>
        <label>{t('控制令牌 · 请勿填私钥', 'Control token · never a private key')}
          <input ref={secret} className="cq-field" type="password" autoComplete="off" autoCapitalize="none"
            spellCheck={false} placeholder="ssx_…" disabled={busy} />
        </label>
      </div>
      <div className="cq-note">{t('先核对网址。令牌仅发给你指定的网关，断开连接即清除。',
        'Check the URL first. Only this gateway receives the token. Disconnecting clears it from memory.')}</div>
      <div className="cq-row cq-private-actions">
        <button type="button" className="cq-btn" disabled={busy} onClick={() => {
          clear()
          url.current.value = window.location.origin
          secret.current.focus()
        }}>{t('使用本站域名', 'Use this domain')}</button>
        <button type="button" className="cq-btn primary" disabled={busy}
          onClick={() => run(connect, t('正在核对执行器', 'Checking executor'))}>{t('连接执行器', 'Connect executor')}</button>
      </div>
    </> : <>
      <div className="cq-row cq-private-actions">
        <strong>{status.dryRun ? t('仅模拟', 'Preview only') : t('执行器签名', 'Executor signing')}
          <span className="cq-private-mode">{status.scheduled ? t('定时任务已开', 'Schedule on') : t('手动触发', 'Manual trigger')}</span>
        </strong>
        <button type="button" className="cq-btn" disabled={busy} onClick={disconnect}>{t('断开连接', 'Disconnect')}</button>
      </div>
      <div className="cq-note">{gateway}</div>
      <div className="cq-private-signer">
        <div className="cq-row cq-private-actions">
          <strong>{t('执行账号', 'Executor account')}{chain === network.chainId && same(account, status.account)
            ? t(' · 与当前钱包相同', ' · same as connected wallet') : ''}</strong>
          <button type="button" className="cq-btn" onClick={copy}>
            {copied === 'ok' ? t('已复制', 'Copied') : t('复制地址', 'Copy address')}
          </button>
        </div>
        <code className="cq-hash">{status.account}</code>
        {copied === 'manual' && <div className="cq-note" role="status">{t('请选中地址手动复制。', 'Select the address to copy it manually.')}</div>}
        <GasBalance key={status.account + ':' + status.gasBalance} target={status.account} initial={status.gasBalance}
          {...{ session, network, t, busy, claimGas }} onBalance={setGas} />
      </div>
      <dl className="cq-private-facts">
        {facts.map(([name, value]) => value != null && <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
      </dl>
      <div className="cq-note" role="status">{blocked ? errorText(blocked, t) : status.dryRun
        ? t('仅预览费用和净额，不签名或广播。', 'Preview fees and proceeds without signing or broadcasting.')
        : t('请核对执行账号和策略，预览后再确认归集。', 'Check the executor and policy before confirming the sweep.')}</div>
      <div className="cq-row cq-private-actions">
        <button type="button" className="cq-btn" disabled={busy}
          onClick={() => run(connect, t('正在刷新执行器', 'Refreshing executor'))}>{t('刷新执行器', 'Refresh executor')}</button>
        <button type="button" className="cq-btn primary" disabled={busy || Boolean(blocked)}
          onClick={() => run(preview, t('正在核对归集方案', 'Checking the sweep plan'))}>{t('预览归集', 'Preview sweep')}</button>
      </div>
    </>}
    <Setup {...{ network, snapshot, session, busy, t, run, claimGas }} />
  </section>
}

export default function PrivateExecutor({ network, session, snapshot, account, chain, t, busy, run, refresh, claimGas, onPreview }) {
  if (!snapshot || /^0x1{40}$/i.test(snapshot.treasury)) {
    return <div className="cq-note">{t('请先用自己的国库地址查询收款通道。', 'Look up a channel with your own treasury address first.')}</div>
  }
  const scope = [network.chainId, network.hub, network.token, snapshot.treasury, snapshot.path, snapshot.address].join(':').toLowerCase()
  return <Executor key={scope} {...{ network, session, snapshot, account, chain, t, busy, run, refresh, claimGas, onPreview }} />
}
