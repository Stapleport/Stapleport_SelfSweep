import React, { useEffect, useId, useRef, useState } from 'react'
import { encodeFunctionData, formatEther, formatUnits, isAddress, maxUint256, zeroAddress } from 'viem'
import { encodeImputationallCalldata } from '@stapleport/collect-kit'
import { createConfirmation } from '@quick-engine/chain-confirm.js'
import { hubAbi, isHash } from '@quick-engine/chain-read.js'
import { errorText } from '@quick-engine/errors.js'
import { prepareRegistration, registerChannel } from '@quick-engine/managed.js'
import PrivateExecutor from './PrivateExecutor.jsx'

const sample = '0x1111111111111111111111111111111111111111'
const same = (a, b) => Boolean(a && b && a.toLowerCase() === b.toLowerCase())
const asset = (network, value) => formatUnits(value, network.decimals) + ' ' + network.asset
const native = (network, value) => formatEther(value) + ' ' + network.gas
const expired = plan => plan.validUntil != null && plan.validUntil * 1000 <= Date.now()
const fail = code => { throw Object.assign(new Error(code), { code }) }
const receiptFields = ['gas', 'gasPrice', 'nonce', 'balance', 'gasAdvance', 'minOut', 'deadline', 'minPayout', 'maxTokenIn']

function remember(key, tx) {
  try {
    if (!tx) return sessionStorage.removeItem(key)
    const { hash, plan } = tx
    const saved = { hash, account: plan.account, mode: plan.mode, remote: Boolean(plan.remote) }
    for (const field of receiptFields) saved[field] = String(plan[field] ?? 0n)
    sessionStorage.setItem(key, JSON.stringify(saved))
  } catch {}
}

function restore(key, network, snapshot) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key))
    if (!saved || !isHash(saved.hash) || !isAddress(saved.account) || saved.account === zeroAddress ||
        !['normal', 'lean'].includes(saved.mode) || typeof saved.remote !== 'boolean') return null
    const { treasury, path, address } = snapshot
    const { token } = network
    const { mode, remote, account, hash } = saved
    const plan = { mode, remote, account, treasury, path, address }
    for (const field of receiptFields) {
      if (!/^\d{1,78}$/.test(saved[field]) || BigInt(saved[field]) > maxUint256) return null
      plan[field] = BigInt(saved[field])
    }
    if (mode === 'normal') {
      plan.logAddress = snapshot.logAddress || network.logAddress
      plan.data = encodeImputationallCalldata(treasury, [{ token, paths: [path] }])
    } else {
      plan.gasMode = plan.gasAdvance ? 'auto' : 'manual'
      plan.data = encodeFunctionData({ abi: hubAbi, functionName: 'collectLean',
        args: [treasury, token, [path], plan.gasAdvance, plan.minOut, plan.deadline] })
    }
    return { hash, plan, restored: true, issue: 'receipt-pending' }
  } catch {
    return null
  }
}

function matches(plan, snapshot, account, chain, network) {
  if (!same(plan.treasury, snapshot.treasury) || plan.path !== snapshot.path || !same(plan.address, snapshot.address) ||
      plan.balance !== snapshot.balance || plan.paid !== snapshot.paid || !same(plan.collectAuth, snapshot.collectAuth)) return false
  if (plan.mode === 'normal' && (snapshot.eventSwitch || snapshot.logError ||
      plan.feeExempt !== snapshot.feeExempt || !same(plan.logAddress, snapshot.logAddress))) return false
  return plan.remote
    ? plan.chainId === network.chainId && same(plan.hub, network.hub) && same(plan.token, network.token)
    : chain === network.chainId && same(plan.account, account)
}

function Fields({ rows }) {
  return <dl>
    {rows.map(([label, value]) => value == null ? null : (
      <React.Fragment key={label}>
        <dt>{label}</dt>
        <dd>{String(value).startsWith('0x') ? <code>{value}</code> : String(value)}</dd>
      </React.Fragment>
    ))}
  </dl>
}

function SweepReview({ network, plan, t, stale, busy, close, confirm }) {
  const ref = useRef(null)
  const title = useId()
  const [timedOut, setTimedOut] = useState(() => expired(plan))
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useEffect(() => {
    if (!plan.validUntil) return
    const timer = setTimeout(() => setTimedOut(true), Math.max(0, plan.validUntil * 1000 - Date.now()))
    return () => clearTimeout(timer)
  }, [plan.validUntil])
  const auto = plan.gasAdvance > 0n
  const swap = auto && network.token !== zeroAddress
  const amount = value => asset(network, value)
  const gas = value => native(network, value)
  const method = plan.mode === 'normal' ? 'imputationall · LongSystemLog' : 'collectLean · LeanCollect'
  const warning = timedOut ? t('预览已过期，请重新预览。', 'This preview expired. Request a new one.')
    : stale ? errorText('stale-plan', t) : ''
  return (
    <dialog className="cq-dialog cq-sweep-review" ref={ref} aria-labelledby={title} onCancel={close}>
      <strong id={title}>{plan.dryRun ? t('模拟归集', 'Sweep simulation') : t('确认归集明细', 'Review sweep')}</strong>
      <div className={network.testnet ? 'cq-note' : 'cq-error'}>
        {network.testnet ? t('测试网', 'Testnet') : t('正式网 · 使用真实资产', 'Mainnet · Real funds and fees')}
        {' · '}{network.name} · {network.chainId}
      </div>
      <Fields rows={[
        [t('执行账号', 'Signer'), plan.account],
        [t('收款通道', 'Channel'), plan.address],
        [t('目标国库', 'Treasury'), plan.treasury],
        [t('代币合约', 'Token contract'), network.token === zeroAddress ? t('原生币', 'Native currency') : network.token],
        ['Hub', network.hub],
        [t('归集方式', 'Method'), method],
        [t('归集毛额', 'Gross'), amount(plan.balance)],
        [swap ? t('预计换出', 'Est. tokens sold') : auto ? t('补偿扣款', 'Deduction') : t('预计协议费', 'Est. protocol fee'), amount(plan.fee)],
        [t('目标补偿', 'Reimbursement target'), auto ? gas(plan.gasAdvance) : null],
        [t('预计入库', 'Est. net'), amount(plan.net)],
        [t('当前余额最低入库', 'Min. at current balance'), swap ? amount(plan.minPayout) : null],
        [t('网络费预算', 'Gas budget'), gas(plan.gasCost)],
        [t('已含 Base 附加费预算', 'Includes Base extras'), plan.extraWei ? gas(plan.extraWei) : null],
      ]} />
      <details>
        <summary>{t('交易参数', 'Transaction details')}</summary>
        <Fields rows={[
          [t('通道路径', 'Channel path'), plan.path],
          [t('方法标识', 'Selector'), plan.data.slice(0, 10)],
          [t('合约实现', 'Implementation'), plan.logic],
          [t('交易附带金额', 'Transaction value'), gas(0n)],
          [t('Gas 上限', 'Gas limit'), plan.gas],
          [t('Gas 单价', 'Gas price'), formatUnits(plan.gasPrice, 9) + ' gwei'],
          ['Nonce', plan.nonce],
          [t('最大换出', 'Max. tokens sold'), swap ? amount(plan.maxTokenIn) : null],
          [t('最低换得', 'Min. swap output'), swap ? gas(plan.minOut) : null],
          [t('兑换路由', 'Swap router'), plan.router],
          [t('交易对', 'Pool'), plan.pair],
          [t('兑换截止时间', 'Swap deadline'), swap ? new Date(Number(plan.deadline) * 1000).toISOString() : null],
          [t('预览有效期至', 'Preview expires'), plan.validUntil ? new Date(plan.validUntil * 1000).toISOString() : null],
        ]} />
      </details>
      <div className="cq-note">
        {plan.dryRun ? t('仅模拟，执行器不会签名或广播。', 'Preview only. The executor will not sign or broadcast.')
          : plan.remote ? t('确认后由你的私有执行器复核、签名并广播，交易附带金额为零。', 'Your private executor will recheck, sign and broadcast a zero-value transaction.')
            : t('交易附带金额为零。请在钱包核对网络、Hub、方法和 Gas。', 'Transaction value is zero. Verify the network, Hub, method and gas in your wallet.')}
        {auto && t(' 执行账号先支付 Gas，预估补偿可能高于或低于实际费用。', ' The executor pays gas up front. Reimbursement can differ from actual costs.')}
        {swap && t(' 自设比例仅限制报价，链上最多扣收款的 1.5%。', ' Your share limit applies to the quote. The contract caps the deduction at 1.5% of proceeds.')}
        {network.chainId === 8453 && !plan.remote && t(' Base 的 L1 数据费及可能产生的运营费另计。', ' Base L1 data and any operator fees are additional.')}
      </div>
      {warning && <div role="alert" className="cq-error">{warning}</div>}
      <div className="cq-row">
        <button type="button" className="cq-btn" onClick={close}>{plan.dryRun ? t('关闭', 'Close') : t('取消', 'Cancel')}</button>
        {!plan.dryRun && <button type="button" disabled={Boolean(busy || warning)} className="cq-btn primary" onClick={confirm}>
          {plan.remote ? t('确认由执行器签名', 'Confirm executor signing') : t('前往钱包确认', 'Confirm in wallet')}
        </button>}
      </div>
    </dialog>
  )
}

function WalletSigner({ network, session, snapshot, account, chain, mode, setMode, connect, switchNetwork, t, locked, preview, claimGas }) {
  const [funds, setFunds] = useState(null)
  const [read, setRead] = useState(0)
  const aligned = Boolean(account && chain === network.chainId)
  const treasury = same(snapshot.treasury, account)
  const restricted = snapshot.collectAuth !== zeroAddress
  const denied = Boolean(account && restricted && !treasury && !same(snapshot.collectAuth, account))
  const balance = aligned && funds?.account === account && funds.session === session ? funds.amount : undefined
  useEffect(() => {
    if (!aligned) {
      setFunds(null)
      return
    }
    let active = true
    session.signerBalance(account).catch(() => null).then(amount => {
      if (active) setFunds({ account, amount, session })
    })
    return () => { active = false }
  }, [session, aligned, account, read, snapshot.paid])
  const refreshGas = () => { setFunds(null); setRead(value => value + 1) }
  const role = treasury ? t('与国库同址', 'Same as treasury') : denied ? t('未获授权', 'Unauthorized')
    : restricted ? t('已获授权', 'Authorized') : t('独立执行地址', 'Separate signer')
  const blocked = denied ? errorText('no-permission', t)
    : mode === 'normal' && snapshot.eventSwitch ? t('国库只发事件，请选精简归集。', 'This treasury uses events only. Select Lean.')
      : mode === 'normal' && snapshot.logError ? t('合约流水暂不可读，请刷新后再预览普通归集。', 'Refresh the contract records before previewing a standard sweep.')
        : !snapshot.balance ? errorText('empty-balance', t)
          : balance === 0n ? errorText('insufficient-funds', t) : ''
  return (
    <div className="cq-signer">
      <div className="cq-row">
        <strong>{t('执行钱包', 'Signer')}</strong>
        {account && <span className="cq-note">{role}</span>}
        {account && <code className="cq-hash">{account}</code>}
      </div>
      {aligned && <div className="cq-row cq-gas">
        <span aria-live="polite">{balance === undefined ? t('正在读取 Gas 余额…', 'Reading gas balance…')
          : balance === null ? t('Gas 余额暂不可用', 'Gas balance unavailable')
            : t('Gas 余额 ', 'Gas balance ') + native(network, balance)}</span>
        <button type="button" className="cq-btn" disabled={locked || balance === undefined} onClick={refreshGas}>
          {t('刷新余额', 'Refresh balance')}
        </button>
        {network.testnet && !treasury && account !== sample && <button type="button" className="cq-btn" disabled={locked}
          onClick={async () => { await claimGas(account); refreshGas() }}>
          {t('领 1 USDSP 支付 Gas', 'Get 1 test USDSP for gas')}
        </button>}
      </div>}
      <div className="cq-note">
        {treasury ? t('当前由国库钱包签名并支付 Gas。可在钱包中切换到独立执行账号。', 'Your treasury wallet signs and pays gas. You can switch to a separate signer in your wallet.')
          : t('执行钱包签名并支付 Gas。私钥留在钱包中。', 'The signer pays gas. Keep your private key in your wallet.')}
      </div>
      <div className="cq-row cq-sweep-actions">
        <div className="cq-choice" role="group" aria-label={t('合约记录方式', 'Contract records')}>
          <button type="button" disabled={locked} aria-pressed={mode === 'normal'} onClick={() => setMode('normal')}>
            {t('普通归集', 'Standard')}
          </button>
          <button type="button" disabled={locked} aria-pressed={mode === 'lean'} onClick={() => setMode('lean')}>
            {t('精简归集', 'Lean')}
          </button>
        </div>
        {!account ? !locked && connect : !aligned
          ? <button type="button" className="cq-btn" disabled={locked} onClick={switchNetwork}>
              {t('切换到 ', 'Switch to ') + network.name}
            </button>
          : <button type="button" className="cq-btn primary" disabled={Boolean(locked || blocked)} onClick={preview}>
              {t('预览归集', 'Preview sweep')}
            </button>}
      </div>
      <div className={blocked && snapshot.balance ? 'cq-error' : 'cq-note'}>
        {blocked || (mode === 'normal'
          ? t('写入国库合约流水，预览可查看协议费和预计入库金额。', 'Stores a treasury record. Preview the protocol fee and net proceeds.')
          : t('零垫付，收款全额入库。只核对 LeanCollect 回执，不新增合约流水。', 'Zero advance. Gross proceeds go to the treasury. Verify the LeanCollect receipt. No stored record.'))}
      </div>
    </div>
  )
}

function Managed({ network, snapshot, billing, t, locked, run, registration, setRegistration }) {
  let blocked = ''
  try { prepareRegistration({ network, snapshot }) }
  catch (error) { blocked = errorText(error.code, t) }
  const register = () => run(async () => {
    if (locked || registration || blocked) return
    try { setRegistration(await registerChannel({ network, snapshot })) }
    catch (error) {
      if (error.code === 'managed-unknown') setRegistration({ unknown: true })
      throw error
    }
  }, t('正在向 Stapleport 登记通道…', 'Registering the channel with Stapleport…'))
  const caption = registration?.unknown ? errorText('managed-unknown', t) : blocked || (registration
    ? registration.listed
      ? t('已列入代归集服务。请核对链上回执与国库实收。', 'Listed for service. Verify the receipt and the treasury payout.')
      : t('已登记，尚未列入服务。SP 将按条件跟进新增收款。', 'Registered, awaiting listing. New deposits may qualify for service.')
    : snapshot.received > 0n
      ? t('首次登记前已有的收款不会触发代归集。', 'Deposits made before initial registration will not trigger a sweep.')
      : t('请先登记，确认列入服务后再付款。', 'Register and confirm listing before payment.'))
  return (
    <div className="cq-managed">
      <div className="cq-row">
        <strong>{network.name} · {network.asset}</strong>
        <code>{snapshot.order}</code>
      </div>
      <div className="cq-note">
        {t('点击登记会将网络、资产、国库和原始通道编号提交给 Stapleport。服务可能公示通道收款并从中扣除 Gas 补偿。', 'Registration sends the network, asset, treasury and original channel ID to Stapleport. The service may list receipts publicly and deduct gas costs.')}
        {billing && t(' 本订单按通道编号登记，不提交应付金额。', ' This registers the order ID as a channel without the amount due.')}
      </div>
      <div className="cq-row">
        <button type="button" className="cq-btn primary" disabled={Boolean(locked || registration || blocked)} onClick={register}>
          {registration?.unknown ? t('待核实', 'Unconfirmed') : registration ? t('已登记', 'Registered') : t('一键登记', 'Register channel')}
        </button>
        <a href="https://collect.stapleport.com/#/managed/teach" target="_blank" rel="noopener noreferrer">
          {t('代归集规则', 'Service guide')}
        </a>
      </div>
      <div role="status" className={blocked || registration?.unknown ? 'cq-error' : 'cq-note'}>{caption}</div>
    </div>
  )
}

function Receipt({ network, tx, busy, check, t }) {
  const { hash, issue, result } = tx
  const label = result
    ? result.review ? t('交易已成功并最终确认，请人工核对国库流水和实际入库金额。', 'Finalized successfully. Check treasury records to verify the payout.')
      : result.empty ? t('已最终确认，本次未归集到余额。', 'Finalized with no funds swept.')
        : t('已最终确认，入库 ', 'Finalized · Net ') + asset(network, result.paidOut)
    : issue ? errorText(issue, t) : t('已提交，等待链上最终确认…', 'Submitted. Waiting for finality…')
  return (
    <div role="status" className="cq-sweep-receipt">
      <strong className={issue && issue !== 'receipt-pending' ? 'cq-error' : undefined}>{label}</strong>
      <code className="cq-hash">{hash}</code>
      {result && <div className="cq-note">
        #{String(result.blockNumber)} · {t('执行费 ', 'Execution gas ')}{native(network, result.gasCost)}
        {network.chainId === 8453 && (result.l1Fee == null ? t(' · 另有 L1 费用', ' · L1 fees extra') : ' · L1 ' + native(network, result.l1Fee))}
        {result.helperEth > 0n && t(' · 执行账号获得补偿 ', ' · Reimbursed ') + native(network, result.helperEth) +
          t(' · 收款扣除 ', ' · Deducted ') + asset(network, result.swept - result.paidOut)}
        {result.logId != null && t(' · 合约流水 #', ' · Record #') + result.logId}
      </div>}
      {issue && issue !== 'reverted' && <div className="cq-row">
        <button type="button" className="cq-btn" disabled={busy} onClick={check}>{t('重新核对回执', 'Recheck receipt')}</button>
        <span className="cq-note">{t('请保留哈希，勿重复签名。', 'Keep this hash. Do not sign again.')}</span>
      </div>}
    </div>
  )
}

export default function Sweep({
  network, session, snapshot, billing, account, chain, getProvider, connect, switchNetwork,
  t, busy, run, refresh, claimGas, markPending,
}) {
  const key = ['swp_quick_sweep', network.chainId, network.hub, network.token, snapshot.address, snapshot.path].join(':')
  const [method, setMethod] = useState('wallet')
  const [mode, setMode] = useState('normal')
  const [registration, setRegistration] = useState(null)
  const [review, setReview] = useState(null)
  const [tx, setTx] = useState(() => restore(key, network, snapshot))
  const [uncertain, setUncertain] = useState(false)
  const active = useRef(false)
  const consumed = useRef(null)
  const pending = Boolean(tx && !tx.result && tx.issue !== 'reverted')
  const locked = Boolean(busy || pending || uncertain || review)
  const stale = review && (review.session !== session || !matches(review.plan, snapshot, account, chain, network))

  useEffect(() => {
    if (pending || uncertain) markPending(true)
  }, [pending, uncertain, markPending])

  function previewWallet() {
    if (locked || !account || chain !== network.chainId) return
    run(async () => {
      const provider = await getProvider()
      if (!provider?.request) fail('no-wallet')
      const plan = await session.prepareSweep({ treasury: snapshot.treasury, order: snapshot.order, account, mode, provider })
      if (!matches(plan, snapshot, account, chain, network)) fail('stale-plan')
      setReview({ session, plan, provider })
    }, t('正在核对权限、余额与网络费用，模拟归集…', 'Checking permissions and costs. Simulating the sweep…'))
  }

  function previewExecutor(plan, send) {
    if (pending || review || !plan.remote || !matches(plan, snapshot, account, chain, network) ||
        (!plan.dryRun && typeof send !== 'function') || expired(plan)) fail('stale-plan')
    setReview({ session, plan, send })
  }

  async function track(request, previous = null) {
    const { plan, send, provider } = request
    if (active.current || (!previous && consumed.current === plan)) return
    if (!previous) {
      if (stale || expired(plan) || plan.dryRun || pending || uncertain) fail('stale-plan')
      consumed.current = plan
      setReview(null)
    }
    active.current = true
    markPending(true)
    let current = previous
    function onHash(hash) {
      if (!isHash(hash)) fail(plan.remote ? 'executor-unknown' : 'wallet-failed')
      current = { plan, hash }
      remember(key, current)
      setTx(current)
    }
    let result
    try {
      if (previous) {
        setTx({ ...previous, issue: null })
        result = plan.remote || previous.restored
          ? await createConfirmation(session)(plan, previous.hash)
          : await session.checkSweep(plan)
      } else if (plan.remote) {
        onHash(await send())
        result = await createConfirmation(session)(plan, current.hash)
      } else {
        if (await getProvider() !== provider) fail('account-changed')
        result = await session.sendSweep(plan, { onHash, provider })
      }
      if (!current && isHash(result?.hash)) onHash(result.hash)
      if (!result?.finalized || result.hash !== current?.hash) fail('receipt-pending')
    } catch (error) {
      if (!current && isHash(error?.hash)) {
        onHash(error.hash)
        current = { ...current, restored: true }
      }
      if (!current) {
        if (!plan.remote && error?.code === 'wallet-failed') setUncertain(true)
        else markPending(false)
        throw error
      }
      const issue = error?.code || 'rpc-failed'
      setTx({ ...current, issue })
      if (issue === 'reverted') {
        remember(key, null)
        markPending(false)
      }
      return
    } finally {
      active.current = false
    }
    remember(key, null)
    setTx({ ...current, issue: null, result })
    markPending(false)
    await refresh()
  }

  function confirm() {
    if (busy || !review || stale || pending || uncertain) return
    run(() => track(review), review.plan.remote
      ? t('正在请求执行器复核并签名，请勿重复提交。', 'Asking the executor to recheck and sign. Do not submit again.')
      : t('请核对钱包请求并等待链上最终确认。', 'Review the wallet request and wait for finality.'))
  }

  if (snapshot.treasury === sample) {
    return <div className="cq-note">{t('示例仅供查看。请使用自己的国库地址体验归集。', 'This example is read-only. Use your own treasury to try a sweep.')}</div>
  }

  const choices = [
    ['wallet', t('钱包归集', 'Wallet')],
    ['private', t('自托管执行器', 'My executor')],
    ['service', t('SP 代归集', 'SP service')],
  ]
  const heading = t('归集方式', 'How to sweep')
  return (
    <section className="cq-sweep" aria-label={heading}>
      <div className="cq-row cq-sweep-actions">
        <strong>{heading}</strong>
        <div className="cq-choice" role="group" aria-label={heading}>
          {choices.map(([name, label]) => (
            <button key={name} type="button" aria-pressed={method === name} disabled={locked} onClick={() => setMethod(name)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {method === 'wallet' && <WalletSigner
        network={network} session={session} snapshot={snapshot} account={account} chain={chain} mode={mode} setMode={setMode}
        connect={connect} switchNetwork={switchNetwork} t={t} locked={locked} preview={previewWallet} claimGas={claimGas} />}
      {method === 'private' && <PrivateExecutor
        network={network} session={session} snapshot={snapshot} account={account} chain={chain} t={t} busy={locked}
        run={run} refresh={refresh} claimGas={claimGas} onPreview={previewExecutor} />}
      {method === 'service' && <Managed
        network={network} snapshot={snapshot} billing={billing} t={t} locked={locked} run={run}
        registration={registration} setRegistration={setRegistration} />}
      {uncertain && <div className="cq-sweep-receipt" role="alert">
        <div className="cq-error">{t('钱包没有返回可核对的哈希，请先核对钱包交易和国库记录，勿重复签名。', 'No verifiable hash was returned. Check the wallet and treasury records before signing again.')}</div>
        <div className="cq-row">
          <button type="button" className="cq-btn" disabled={busy} onClick={() => {
            setUncertain(false)
            markPending(false)
          }}>{t('已核对钱包记录，解除锁定', 'I checked the wallet. Unlock')}</button>
        </div>
      </div>}
      {tx && <Receipt network={network} tx={tx} t={t} busy={busy}
        check={() => run(() => track(tx, tx), t('正在核对链上最终回执…', 'Checking the finalized receipt…'))} />}
      {review && <SweepReview network={network} plan={review.plan} t={t} stale={stale} busy={busy}
        close={() => setReview(null)} confirm={confirm} />}
    </section>
  )
}
