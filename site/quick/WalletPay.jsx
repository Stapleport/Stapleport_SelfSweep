import React, { useEffect, useId, useRef, useState } from 'react'
import { formatUnits, isAddress, isAddressEqual, maxUint256, zeroAddress } from 'viem'
import { sendPayment, parsePayment, checkPayment } from '@quick-engine/wallet-payment.js'

function restore(key, target) {
  try {
    const data = JSON.parse(sessionStorage.getItem(key))
    if (!data || !isAddress(data.account) || data.account === zeroAddress || !/^[1-9]\d{0,77}$/.test(data.amount) ||
        BigInt(data.amount) > maxUint256 || (data.hash !== null && !/^0x[0-9a-f]{64}$/i.test(data.hash))) return null
    return {
      status: data.hash ? 'pending' : 'unknown',
      payment: { target, account: data.account, amount: BigInt(data.amount), hash: data.hash },
    }
  } catch {
    return null
  }
}

function remember(key, payment) {
  try {
    if (!payment) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, JSON.stringify({ account: payment.account, amount: String(payment.amount), hash: payment.hash }))
  } catch {}
}

function PaymentReview({ network, snapshot, account, label, t, close, confirm }) {
  const ref = useRef(null)
  const title = useId()
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} className="cq-dialog cq-wallet-review" aria-labelledby={title} onCancel={close}>
      <strong id={title}>{t('确认使用真实资产付款', 'Confirm a real payment')}</strong>
      <div className="cq-note">
        {t(`你将转出 ${label}，另付 ${network.gas} 网络费。`, `You will send ${label} and pay network fees in ${network.gas}.`)}
      </div>
      <dl>
        <dt>{t('网络', 'Network')}</dt>
        <dd>{network.name} · {network.chainId}</dd>
        <dt>{t('付款钱包', 'Pay from')}</dt>
        <dd><code>{account}</code></dd>
        <dt>{t('本次转入地址', 'Send to')}</dt>
        <dd><code>{snapshot.address}</code></dd>
        <dt>{t('归集后入账国库', 'Treasury after sweep')}</dt>
        <dd><code>{snapshot.treasury}</code></dd>
        {network.token !== zeroAddress && <>
          <dt>{t('代币合约', 'Token contract')}</dt>
          <dd><code>{network.token}</code></dd>
        </>}
      </dl>
      <div className="cq-row">
        <button type="button" className="cq-btn" onClick={close}>{t('取消', 'Cancel')}</button>
        <button type="button" className="cq-btn primary" onClick={confirm}>{t(`确认转 ${label}`, `Confirm sending ${label}`)}</button>
      </div>
    </dialog>
  )
}

export default function WalletPay({
  network, session, snapshot, invoice, account, chain, getProvider, connect, switchNetwork, t, busy, run, refresh, markPending,
}) {
  const { asset, decimals, chainId } = network
  const { address, treasury, received } = snapshot
  const storageKey = ['swp_quick_payment', chainId, network.token, address].join(':')
  const due = invoice ? invoice.expected - received : null
  const paid = due !== null && (due <= 0n || invoice.status === 'paid' || invoice.status === 'overpaid')
  const [draft, setDraft] = useState(null)
  const [review, setReview] = useState(null)
  const [result, setResult] = useState(() => restore(storageKey, address))
  const [signing, setSigning] = useState(false)
  const [retry, setRetry] = useState(0)
  const checking = useRef(false)
  const submitting = useRef(false)
  const mounted = useRef(true)
  const errorId = useId()
  const format = value => formatUnits(value, decimals)
  const text = paid ? '0' : draft?.due === due ? draft.text : invoice ? format(due) : '0.01'
  const payment = result?.payment
  const status = result?.status
  const pending = status === 'pending' || status === 'unknown'
  const locked = busy || signing || pending || paid
  const aligned = account && chain === chainId
  let amount = 0n
  try { amount = parsePayment(text, network) } catch {}
  const error = paid || pending ? '' : !amount
    ? t(`请输入大于零的金额，最多 ${decimals} 位小数。`, `Enter a positive amount with up to ${decimals} decimal places.`)
    : invoice && amount > due
      ? t(`本单还需支付 ${format(due)} ${asset}，请调低金额。`, `Only ${format(due)} ${asset} is due. Lower the amount.`)
      : ''
  const label = amount ? format(amount) + ' ' + asset : asset
  const ready = aligned && !locked && !error
  const intent = [chainId, network.token, address, treasury, account, received, due, amount].join(':')

  useEffect(() => { setReview(null) }, [intent, chain])

  useEffect(() => {
    mounted.current = true
    if (pending) markPending(true)
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    if (!pending || !payment.hash || checking.current) return
    checking.current = true
    checkPayment(session, snapshot, payment).then(next => {
      if (!mounted.current) return
      if (next === 'confirmed' || next === 'reverted') {
        remember(storageKey, null)
        markPending(false)
        setDraft(null)
      }
      setResult(current => current?.payment === payment && current.status !== next ? { payment, status: next } : current)
    }).finally(() => { checking.current = false })
  }, [session, snapshot, pending, payment, retry, storageKey, markPending])

  function submit() {
    if (!ready || submitting.current || (!network.testnet && review !== intent)) return
    setReview(null)
    run(async () => {
      if (submitting.current) return
      submitting.current = true
      setSigning(true)
      markPending(true)
      let next
      try {
        const provider = await getProvider()
        if (typeof provider?.request !== 'function') throw Object.assign(new Error(), { code: 'no-wallet' })
        next = await sendPayment({ session, snapshot, account, amount, provider, invoice })
      } catch (cause) {
        if (cause.code === 'receipt-pending' && cause.payment) next = cause.payment
        else if (cause.code === 'payment-unknown') next = { account, target: address, amount, hash: null }
        else throw cause
      } finally {
        submitting.current = false
        setSigning(false)
        if (!next) markPending(false)
      }
      remember(storageKey, next)
      setResult({ payment: next, status: next.hash ? 'pending' : 'unknown' })
      await refresh()
    }, t('请在钱包中核对付款信息。', 'Review the payment in your wallet.'))
  }

  function recheck() {
    run(async () => {
      setRetry(value => value + 1)
      await refresh()
    })
  }

  const payer = pending ? payment.account : account
  const sent = payment && format(payment.amount) + ' ' + asset
  const caption = !result ? '' : status === 'confirmed' ? t(`${sent} 付款已确认。`, `Payment of ${sent} confirmed.`)
    : status === 'reverted' ? t('交易已回滚，仍可能收取网络费。', 'Payment reverted. Network fees may still apply.')
      : status === 'unknown' ? payment.hash
        ? t('暂时无法核实这笔付款。请在钱包中查看交易状态，再核对到账，勿重复付款。', 'Check this transaction in your wallet and recheck the receipt. Do not pay again.')
        : t('钱包未返回交易哈希。请核对钱包记录并刷新到账，勿重复付款。', 'No hash was returned. Check your wallet activity and refresh the received amount before paying again.')
        : t(`已提交 ${sent}，等待最终确认。`, `${sent} submitted. Waiting for finality.`)
  if (treasury === '0x1111111111111111111111111111111111111111') {
    return <div className="cq-note">{t('示例通道仅供查看，请使用自己的国库地址付款。', 'This channel is read-only. Use your own treasury to try a payment.')}</div>
  }
  return (
    <section className="cq-wallet-pay" aria-label={t('钱包直付', 'Pay from wallet')}>
      <div className="cq-row cq-wallet-actions">
        <strong>{t('钱包直付', 'Pay from wallet')}</strong>
        <input className="cq-field" type="text" inputMode="decimal" autoComplete="off" maxLength={100}
          aria-label={t(`转账金额（${asset}）`, `Payment amount in ${asset}`)}
          aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined}
          value={pending ? format(payment.amount) : text} disabled={locked}
          onChange={event => { setDraft({ due, text: event.target.value }); setReview(null) }} />
        {paid || pending || signing || aligned
          ? <button type="button" className="cq-btn primary" disabled={!ready}
              onClick={() => network.testnet ? submit() : setReview(intent)}>
              {signing ? t('等待签名', 'Signing') : pending ? t('等待核对', 'Awaiting receipt')
                : paid ? t('已付清', 'Paid') : t(`转 ${label}`, `Send ${label}`)}
            </button>
          : account
            ? <button type="button" className="cq-btn" disabled={busy} onClick={switchNetwork}>
                {t(`切换到 ${network.name}`, `Switch to ${network.name}`)}
              </button>
            : connect}
      </div>
      {error && <div className="cq-error" id={errorId}>{error}</div>}
      {payer && <div className="cq-note">
        {t('付款钱包', 'Paying wallet')} <code>{payer}</code>
        {!isAddressEqual(payer, treasury) && <div>
          {t('付款钱包和国库不同。归集后转入', 'The paying wallet differs from the treasury. Funds sweep to')} <code>{treasury}</code>
        </div>}
      </div>}
      {result && <div className="cq-wallet-status" role="status">
        <div className={status === 'unknown' || status === 'reverted' ? 'cq-error' : 'cq-note'}>{caption}</div>
        {payment.hash && <code className="cq-hash">{payment.hash}</code>}
        {pending && <div className="cq-row">
          <button type="button" className="cq-btn" disabled={busy} onClick={recheck}>{t('重新核对到账', 'Recheck payment')}</button>
          {!payment.hash && <button type="button" className="cq-btn" disabled={busy} onClick={() => {
            remember(storageKey, null)
            setResult(null)
            markPending(false)
          }}>{t('已核对钱包记录，解除锁定', 'I checked wallet activity. Unlock')}</button>}
        </div>}
      </div>}
      {ready && review === intent && !network.testnet && <PaymentReview
        network={network} snapshot={snapshot} account={account} label={label} t={t}
        close={() => setReview(null)} confirm={submit} />}
    </section>
  )
}
