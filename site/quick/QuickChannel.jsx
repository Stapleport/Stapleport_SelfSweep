import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatUnits, getAddress, isAddress, zeroAddress } from 'viem'
import { createSession } from '@quick-engine/chain.js'
import { newOrder, units } from '@quick-engine/invoice.js'
import { claimTestUsdsp, claimTestTusdt } from '@quick-engine/faucet.js'
import { errorText } from '@quick-engine/errors.js'
import { useChannel } from './useChannel.js'
import WalletPay from './WalletPay.jsx'
import Sweep from './Sweep.jsx'
import Records from './Records.jsx'

const example = '0x1111111111111111111111111111111111111111'
const fixedDefault = () => 'demo-000001'
const noop = () => {}
const randomId = () => {
  try { return newOrder() } catch { return '' }
}
const valid = value => isAddress(value) && value !== zeroAddress
const idOK = id => !!id && !/[\s,]/u.test(id) && !/^(?:0x[0-9a-f]*|[0-9a-f]{64})$/i.test(id)
const short = value => value.slice(0, 6) + '…' + value.slice(-4)

function Amounts({ network, snapshot, invoice, base, resetBase, t }) {
  const { balance, paid, received } = snapshot
  const fmt = value => formatUnits(value, network.decimals)
  const extra = invoice && received > invoice.expected
  const remaining = invoice ? (extra ? received - invoice.expected : invoice.expected - received) : received - base
  return <>
    <div className="cq-metrics">
      <div><span>{t('待归集', 'To sweep')}</span><strong>{fmt(balance)}</strong></div>
      <div><span>{t('累计收款', 'Received')}</span><strong>{fmt(received)}</strong></div>
      <div><span>{t('已归集毛额', 'Swept gross')}</span><strong>{fmt(paid)}</strong></div>
      <div><span>{invoice ? extra ? t('超额', 'Overpaid') : t('还需支付', 'Still due') : t('本次新增', 'New receipts')}</span>
        <strong>{fmt(remaining)}</strong></div>
    </div>
    <div className="cq-row cq-note">
      <span>{network.asset} · {t('已最终确认', 'Finalized')} #{String(snapshot.blockNumber)}</span>
      {!invoice && <button type="button" className="cq-link" onClick={resetBase}>{t('从现在计数', 'Count from now')}</button>}
      {invoice && <strong>{({
        waiting: t('等待付款', 'Waiting for payment'), partial: t('部分到账', 'Partial payment'),
        paid: t('订单已付清', 'Paid in full'), overpaid: t('超额付款，请核对', 'Overpaid, review needed'),
      })[invoice.status]}</strong>}
    </div>
  </>
}

function Funding({ network, treasury, busy, claim, t }) {
  if (!network.testnet || !treasury || treasury === example) return null
  const token = network.asset === 'TUSDT'
  return <div className="cq-funding cq-row">
    <span>{t('国库领测试币', 'Fund treasury')} <code title={treasury}>{short(treasury)}</code></span>
    <button className="cq-btn" type="button" disabled={busy} onClick={() => claim(treasury, false, false)}>
      {t('领取 1 USDSP', 'Claim 1 USDSP')}{token ? ' · Gas' : ''}
    </button>
    {token && <button className="cq-btn" type="button" disabled={busy} onClick={() => claim(treasury, true, false)}>
      {t('领取 1,000 TUSDT', 'Claim 1,000 TUSDT')}
    </button>}
    <span className="cq-note">{t('领币后，从钱包付款或扫码转账。', 'Then pay from a wallet or scan the QR code.')}</span>
  </div>
}

export default function QuickChannel({
  network, account, chain, getProvider, connect, switchWallet, t, PayCode, viaWorker = false,
  defaultChannel = fixedDefault, initialTreasury = '', initialMode = 'fixed', onModeChange = noop,
  onLock = noop, onTreasury = noop, controls, allowExample = false,
}) {
  const session = useMemo(() => createSession(network, { viaWorker }), [network, viaWorker])
  const [input, setInput] = useState(initialTreasury || account || '')
  const touched = useRef(Boolean(initialTreasury || account))
  const [fixedId, setFixedId] = useState(null)
  const [orderId, setOrderId] = useState(randomId)
  const [price, setPrice] = useState('0.01')
  const [billing, setBilling] = useState(initialMode === 'order')
  const [issued, setIssued] = useState(false)
  const [working, setWorking] = useState('')
  const [problem, setProblem] = useState(null)
  const [paymentPending, markPayment] = useState(false)
  const [sweepPending, markSweep] = useState(false)
  const [funded, setFunded] = useState(null)
  const [copied, setCopied] = useState('')
  const inFlight = useRef(false)
  const pending = paymentPending || sweepPending
  const busy = !!working
  const locked = busy || pending
  const treasury = valid(input.trim()) ? getAddress(input.trim()) : ''
  const sample = treasury === example
  const fixed = fixedId ?? defaultChannel(network.chainId, treasury)
  const selectedId = billing ? orderId : fixed
  const validId = idOK(selectedId)
  const order = validId && (!billing || issued) ? selectedId : ''
  let dueValid = true
  if (billing) {
    try { units(price, network.decimals) } catch { dueValid = false }
  }
  const { snapshot, invoice, identity, error, loading, refresh, base, resetBase } = useChannel({
    session, treasury, order, due: billing ? price : '', pending,
  })
  const paid = invoice && invoice.received >= invoice.expected
  const due = invoice && !paid ? invoice.expected - invoice.received : undefined
  const freeze = locked || (billing && issued)
  useEffect(() => {
    if (!touched.current && account && !freeze) {
      touched.current = true
      setInput(account)
    }
  }, [account, freeze])
  useEffect(() => {
    if (treasury && !sample) onTreasury(treasury)
  }, [onTreasury, treasury, sample])
  useEffect(() => {
    onLock(locked)
    return () => onLock(false)
  }, [locked, onLock])
  useEffect(() => { setProblem(null); setCopied('') }, [identity, session])
  useEffect(() => { setFunded(null) }, [treasury, network])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(''), 1800)
    return () => clearTimeout(timer)
  }, [copied])

  const run = useCallback(async (action, label) => {
    if (inFlight.current) return
    inFlight.current = true
    setProblem(null)
    setWorking(label || t('正在处理…', 'Working…'))
    try {
      return await action()
    } catch (cause) {
      setProblem({ code: cause?.code, hash: cause?.hash })
    } finally {
      inFlight.current = false
      setWorking('')
    }
  }, [t])

  function setTreasury(value) {
    touched.current = true
    setInput(value)
  }
  function selectMode(next) {
    if (next === billing || locked) return
    setIssued(false)
    setBilling(next)
    if (next) setOrderId(randomId())
    onModeChange(next ? 'order' : 'fixed')
  }
  function fresh() {
    const text = randomId()
    if (!text) return setProblem({ code: 'random-unavailable' })
    if (billing) { setOrderId(text); setIssued(false) }
    else setFixedId('ch-' + text.slice(4))
  }
  async function copy(value) {
    try { await navigator.clipboard.writeText(value); setCopied(value) }
    catch { setProblem({ code: 'copy-failed' }) }
  }
  function claim(target, token, gas) {
    if (!network.testnet || !valid(target) || target === example || target === snapshot?.address ||
        (!gas && target !== treasury) || locked) return
    const { chainId } = network
    return run(async () => {
      setFunded(null)
      const result = token ? await claimTestTusdt({ chainId, target, amount: 1000 })
        : await claimTestUsdsp({ chainId, target, amount: 1 })
      setFunded({ ...result, gas, asset: token ? 'TUSDT' : 'USDSP' })
      if (snapshot) await refresh()
    }, t('正在向水龙头申请测试币…', 'Requesting test funds…'))
  }
  const props = {
    network, session, snapshot, account, chain, getProvider, connect, t, run, refresh,
    switchNetwork: () => run(() => switchWallet ? switchWallet() : session.switchChain(), t('请在钱包中切换网络。', 'Switch networks in your wallet.')),
  }

  return <div className="cq-root">
    <section className="cq-panel cq-setup">
      <div className="cq-row cq-between">
        <div className="cq-choice" role="group" aria-label={t('收款方式', 'Payment model')}>
          <button type="button" aria-pressed={!billing} disabled={locked} onClick={() => selectMode(false)}>{t('固定地址 · 流水', 'Fixed address')}</button>
          <button type="button" aria-pressed={billing} disabled={locked} onClick={() => selectMode(true)}>{t('一单一地址', 'Per order')}</button>
        </div>
        {controls}
      </div>
      <div className={'cq-setup-grid' + (billing ? ' cq-invoice' : '')}>
        <div>
          <div className="cq-row cq-between cq-caption">
            <label htmlFor="cq-treasury">{t('国库地址 · 最终收款', 'Treasury · final payout')}</label>
            {account ? <button className="cq-link" type="button" disabled={freeze || account === treasury} onClick={() => setTreasury(account)}>
              {t('使用当前钱包', 'Use wallet')}
            </button> : connect}
          </div>
          <input className="cq-field cq-mono" id="cq-treasury" type="text" value={input} disabled={freeze}
            placeholder="0x…" maxLength={64} autoComplete="off" autoCapitalize="none" spellCheck={false}
            onChange={event => setTreasury(event.target.value)} />
        </div>
        <div>
          <div className="cq-row cq-between cq-caption">
            <label htmlFor="cq-channel">{billing ? t('订单编号', 'Order ID') : t('通道编号', 'Channel ID')}</label>
            <button type="button" className="cq-link" disabled={locked} onClick={fresh}>
              {billing && issued ? t('新订单', 'New order') : t('随机生成', 'Generate')}
            </button>
          </div>
          <input id="cq-channel" className="cq-field cq-mono" disabled={freeze} autoComplete="off" autoCapitalize="none"
            spellCheck={false} maxLength={128} value={selectedId}
            onChange={event => (billing ? setOrderId : setFixedId)(event.target.value)} />
        </div>
        {billing && <div>
          <label className="cq-caption" htmlFor="cq-price">{t('应付', 'Due')} · {network.asset}</label>
          <input className="cq-field" id="cq-price" inputMode="decimal" disabled={freeze} maxLength={80} value={price}
            onChange={event => setPrice(event.target.value)} />
        </div>}
      </div>
      <div className="cq-row cq-between">
        <span className="cq-note">{billing ? t('每笔订单用新编号，按累计到账核对。', 'Use a fresh ID for each invoice. Payments add up.')
          : t('同一用户复用编号，区分大小写。请只填公开地址。', 'Reuse the same case-sensitive ID per user. Enter public addresses only.')}</span>
        {allowExample && !treasury && !input && !billing && network.testnet &&
          <button className="cq-link" type="button" disabled={locked} onClick={() => setTreasury(example)}>{t('查看只读示例', 'Read-only example')}</button>}
        {billing && !issued && <button type="button" className="cq-btn primary" disabled={locked || !treasury || !validId || !dueValid || sample}
          onClick={() => setIssued(true)}>{t('生成订单收款码', 'Create payment QR')}</button>}
      </div>
      {!!input.trim() && !treasury && <div className="cq-error" role="alert">{errorText('invalid-address', t)}</div>}
      {(!validId || !dueValid) && <div className="cq-error" role="alert">{errorText(validId ? 'invalid-amount' : 'invalid-order', t)}</div>}
      {sample && <div className="cq-note">{t('示例只供查询，请改填自己的国库地址后体验收款。', 'Read-only example. Enter your own treasury to receive payments.')}</div>}
      <Funding {...{ network, treasury, busy: locked, claim, t }} />
      {funded && <details className="cq-note">
        <summary>{funded.gas ? t('已申请执行账号 Gas', 'Executor gas requested') : t('已申请国库测试币', 'Treasury funds requested')}
          {' · '}{funded.amount} {funded.asset} → {short(funded.target)} · {t('查看交易', 'View transaction')}</summary>
        <code className="cq-hash">{funded.target}</code><code className="cq-hash">{funded.hash}</code>
      </details>}
    </section>
    {(working || problem) && <div className={'cq-flash ' + (problem ? 'cq-error' : '')} role={problem ? 'alert' : 'status'}>
      {working || errorText(problem?.code, t)}
      {problem?.hash && <code className="cq-hash">{problem.hash}</code>}
      {problem && <button type="button" className="cq-link" onClick={() => setProblem(null)}>{t('关闭', 'Close')}</button>}
    </div>}
    {error && <div className="cq-panel cq-row cq-error" role="alert">
      {errorText(error, t)}
      {issued && error === 'channel-used' ? <button type="button" className="cq-btn" onClick={fresh} disabled={locked}>{t('换新编号', 'New ID')}</button>
        : <button type="button" className="cq-btn" disabled={loading || busy} onClick={refresh}>{t('重新查询', 'Retry')}</button>}
      {issued && !invoice && <button type="button" className="cq-link" onClick={() => setIssued(false)} disabled={locked}>{t('修改订单', 'Edit order')}</button>}
    </div>}
    {!snapshot && !error && loading && <div className="cq-panel cq-note" role="status">{t('正在查询收款地址…', 'Reading the payment address…')}</div>}
    {snapshot && <section className={'cq-panel cq-receive' + (sample || paid || error ? ' cq-no-qr' : '')}>
      {!sample && !paid && !error && <div className="cq-qr"><PayCode address={snapshot.address} chainId={network.chainId}
        chainName={network.name} token={network.token} symbol={network.asset} decimals={network.decimals} amountMinimal={due} t={t} /></div>}
      <div className="cq-payinfo">
        <div className="cq-row cq-between">
          <strong>{billing ? t('订单收款地址', 'Order payment address') : t('通道收款地址', 'Channel payment address')}</strong>
          <button className="cq-link" type="button" disabled={busy || loading} onClick={refresh}>
            {loading ? t('刷新中…', 'Refreshing…') : t('每 4 秒更新 · 刷新', 'Every 4s · Refresh')}</button>
        </div>
        <div className="cq-row cq-address">
          <code className="cq-hash">{snapshot.address}</code>
          {!sample && !error && <button type="button" className="cq-btn" onClick={() => copy(snapshot.address)}>
            {copied === snapshot.address ? t('已复制', 'Copied') : t('复制', 'Copy')}</button>}
        </div>
        {!sample && !paid && <div className="cq-note">{t('付款到此地址，归集后进入上方国库。', 'Pay this address. A sweep moves the funds to the treasury above.')}</div>}
        <Amounts {...{ network, snapshot, invoice, base, resetBase, t }} />
        {!sample && <WalletPay key={identity} {...props} invoice={invoice} busy={busy || sweepPending || (!!error && !paymentPending)} markPending={markPayment} />}
      </div>
    </section>}
    {snapshot && !sample && <div className="cq-panel cq-sweep-wrap">
      <Sweep key={identity} {...props} billing={billing} busy={busy || paymentPending || (!!error && !sweepPending)}
        markPending={markSweep} claimGas={target => claim(target, false, true)} />
    </div>}
    {treasury && <Records key={treasury} {...{ network, session, snapshot, treasury, t, busy: locked, run }} />}
    <details className="cq-panel cq-api">
      <summary>{t('开发接入 · 合约与读取接口', 'Developers · Contracts and reads')}</summary>
      <dl>
        <dt>{viaWorker ? t('同源只读 Worker', 'Same-origin Worker') : t('直连 RPC', 'Direct RPC')}</dt><dd><code>{session.url}</code></dd>
        <dt>Imputations</dt><dd><code>{network.hub}</code></dd>
        {network.token !== zeroAddress && <><dt>{network.asset}</dt><dd><code>{network.token}</code></dd></>}
        {snapshot && <><dt>path</dt><dd><code>{snapshot.path}</code></dd></>}
        {snapshot?.logAddress && <><dt>LongSystemLog</dt><dd><code>{snapshot.logAddress}</code></dd></>}
      </dl>
      <div className="cq-note">{t('通过 eth_call 调用 gettokensreceiveds 查询余额和累计收款，调用 getUserLogs 分页读取普通归集流水。钱包负责签名，网页无需国库私钥。', 'Use eth_call with gettokensreceiveds for balances and totals, and getUserLogs for stored sweep records. The wallet signs locally.')}</div>
      <a className="cq-link" href="https://github.com/Stapleport/Stapleport_SelfSweep/blob/main/docs/rpc.md" target="_blank" rel="noreferrer">{t('接口与调用示例', 'API examples')} ↗</a>
    </details>
  </div>
}
