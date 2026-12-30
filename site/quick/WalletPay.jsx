import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { formatUnits, isAddress, isAddressEqual, maxUint256, zeroAddress, zeroHash } from 'viem'
import { sendPayment, parsePayment, checkPayment, releasePayment } from '@quick-engine/wallet-payment.js'
import { withPaymentLock } from '@quick-engine/payment-lock.js'

const activePayments = new Map()
const migratedCopies = new Map()

function attemptId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

function recordFor({ account, amount, hash, target }, attempt) {
  const value = JSON.stringify({ account, amount: String(amount), hash, ...(!hash && attempt ? { attempt } : {}) })
  return { value, id: hash || attempt, status: hash ? 'pending' : 'unknown', payment: { account, amount, hash, target } }
}

function decode(value, target) {
  try {
    const data = JSON.parse(value)
    if (!data || typeof data.account !== 'string' || !isAddress(data.account) || data.account === zeroAddress ||
        typeof data.amount !== 'string' || !/^[1-9]\d{0,77}$/.test(data.amount) || BigInt(data.amount) > maxUint256 ||
        (data.hash !== null && (typeof data.hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(data.hash) ||
          data.hash.toLowerCase() === zeroHash))) return null
    const attempt = typeof data.attempt === 'string' && /^[0-9a-f]{32}$/.test(data.attempt) ? data.attempt : null
    return recordFor({ account: data.account, amount: BigInt(data.amount), hash: data.hash?.toLowerCase() ?? null, target }, attempt)
  } catch {
    return null
  }
}

function get(storage, key) {
  try { return globalThis[storage].getItem(key) } catch { return undefined }
}

function write(key, value) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
    return localStorage.getItem(key) === value
  } catch {
    return false
  }
}

export function paymentStore(network, target) {
  const key = ['swp_quick_payment', network.chainId, network.token, target].join(':')
  const prefix = key + '#'

  function firstBackup() {
    try {
      const slots = []
      for (let index = 0; index < localStorage.length; index++) {
        const name = localStorage.key(index)
        if (name?.startsWith(prefix)) slots.push(name)
      }
      for (const slot of slots.sort()) {
        const raw = localStorage.getItem(slot)
        const record = decode(raw, target)
        if (record?.id && slot === prefix + record.id) return { slot, raw, record }
      }
      return null
    } catch {
      return undefined
    }
  }

  function read(migrate = false) {
    const primary = get('localStorage', key)
    let raw = primary
    let slot = key
    const old = get('sessionStorage', key)
    let legacy = decode(old, target)
    let local = decode(raw, target)
    const backup = !local && primary !== undefined ? firstBackup() : null
    if (backup) {
      slot = backup.slot
      raw = backup.raw
      local = { ...backup.record, backup: true }
    }
    const unavailable = primary === undefined || backup === undefined
    let warning = unavailable || old === undefined
    const copied = legacy && migratedCopies.get(key) === legacy.value
    if (old !== undefined && !copied) migratedCopies.delete(key)
    if (migrate && legacy && !copied && !unavailable) {
      const conflict = local && local.value !== legacy.value
      const next = conflict && !legacy.id ? recordFor(legacy.payment, attemptId()) : legacy
      const dest = conflict ? prefix + next.id : slot
      const expected = conflict ? get('localStorage', dest) : raw
      const matches = decode(expected, target)?.value === next.value
      if (expected !== undefined && (!conflict || expected === null || matches) &&
          get('localStorage', dest) === expected && (matches || write(dest, next.value))) {
        if (!conflict) {
          local = backup ? { ...next, backup: true } : next
          raw = matches ? expected : next.value
        }
        migratedCopies.set(key, legacy.value)
      } else {
        return { ...read(), warning: true }
      }
    }
    if (legacy && !unavailable && migratedCopies.get(key) === legacy.value) {
      try {
        if (sessionStorage.getItem(key) === old) sessionStorage.removeItem(key)
        if (sessionStorage.getItem(key) === old) warning = true
        else migratedCopies.delete(key)
      } catch { warning = true }
      legacy = null
    }
    const active = activePayments.get(key)
    if (active && (unavailable ||
        (active.persisted !== active.record.value && (!local || local.value === active.persisted)))) {
      return { record: active.record, warning: true, raw: unavailable ? undefined : raw, slot: active.slot, primary }
    }
    if (active?.slot === key && primary === null && active.persisted === active.record.value &&
        active.record.payment.hash && !legacy && local?.value !== active.persisted) {
      releasePayment(network, active.record.payment)
    }
    if (local) activePayments.set(key, { record: local, persisted: local.value, slot })
    else activePayments.delete(key)
    return { record: local || legacy, warning, raw, slot, primary, needsMigration: !unavailable && !!legacy }
  }

  function replace(previous, record) {
    const current = read(true)
    if (current.record?.value !== previous?.value) return current
    const { slot } = current
    if (slot !== key && get('localStorage', key) !== current.primary) return read()
    const raw = get('localStorage', slot)
    if (raw !== undefined && raw !== current.raw) return read()
    if (raw !== undefined && slot === key && !record && previous?.id) {
      const duplicate = prefix + previous.id
      const copy = get('localStorage', duplicate)
      if (copy === undefined || (decode(copy, target)?.value === previous.value &&
          (get('localStorage', duplicate) !== copy || !write(duplicate, null)))) {
        return { ...read(), warning: true }
      }
      if (get('localStorage', key) !== raw) return read()
    }
    const persisted = activePayments.get(key)?.persisted
    const saved = raw !== undefined && write(slot, record?.value ?? null)
    if (record) activePayments.set(key, { record, persisted: saved ? record.value : persisted, slot })
    else if (saved || !persisted) {
      if (previous?.payment.hash) releasePayment(network, previous.payment)
      activePayments.delete(key)
    }
    const after = read(!record && saved)
    return { ...after, warning: !saved || current.warning || after.warning }
  }

  async function exclusive(action) {
    return withPaymentLock(key, action)
  }

  return { key, prefix, read, replace, exclusive }
}

export async function requestPayment(store, { getProvider, session, snapshot, account, amount, invoice, signal }, report) {
  return store.exclusive(async () => {
    if (signal?.aborted) return
    const current = store.read(true)
    if (current.record) return report(current)
    const provider = await getProvider()
    if (signal?.aborted) return
    if (typeof provider?.request !== 'function') throw Object.assign(new Error(), { code: 'no-wallet' })
    const review = recordFor({ account, target: snapshot.address, amount, hash: null }, attemptId())
    const reserved = store.replace(null, review)
    report(reserved)
    if (reserved.record?.value !== review.value) return
    let submitted = false
    const guarded = {
      request(args) {
        if (signal?.aborted) throw new Error('Payment cancelled')
        if (args.method === 'eth_sendTransaction') {
          if (store.read().record?.value !== review.value) throw new Error('Payment changed')
          submitted = true
        }
        return provider.request(args)
      },
    }
    let payment
    try {
      payment = await sendPayment({ session, snapshot, account, amount, provider: guarded, invoice })
    } catch (cause) {
      if (!submitted && signal?.aborted) return report(store.replace(review, null))
      if (cause.code === 'receipt-pending' && cause.payment) payment = cause.payment
      else if (cause.code === 'payment-unknown') return report(store.read())
      else {
        report(store.replace(review, null))
        throw cause
      }
    }
    report(store.replace(review, recordFor(payment)))
  })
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
  const store = useMemo(() => paymentStore(network, address), [chainId, network.token, address])
  const due = invoice ? invoice.expected - received : null
  const paid = due !== null && (due <= 0n || invoice.status === 'paid' || invoice.status === 'overpaid')
  const [draft, setDraft] = useState(null)
  const [review, setReview] = useState(null)
  const [result, setResult] = useState(() => store.read().record)
  const restoredHash = useRef(result?.payment.hash)
  const [warning, setWarning] = useState(false)
  const [inUse, setInUse] = useState(false)
  const [signing, setSigning] = useState(false)
  const [retry, setRetry] = useState(0)
  const checking = useRef(null)
  const submitting = useRef(null)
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

  const apply = useCallback(next => {
    if (!mounted.current) return
    setWarning(next.warning)
    setResult(current => current?.value && current.value === next.record?.value ? current : next.record)
  }, [])

  useEffect(() => { setReview(null) }, [intent, chain, pending])

  useEffect(() => {
    mounted.current = true
    let migrationTimer
    let stopped = false
    function cancel() { submitting.current?.abort() }
    async function sync(event, attempt = 0) {
      if (stopped || (event?.key != null && event.key !== store.key && !event.key.startsWith(store.prefix))) return
      clearTimeout(migrationTimer)
      setInUse(false)
      const state = store.read()
      apply(state)
      if (!state.needsMigration) return
      const acquired = await store.exclusive(() => {
        if (!stopped) apply(store.read(true))
      })
      if (!acquired && !stopped && attempt < 4) {
        clearTimeout(migrationTimer)
        migrationTimer = setTimeout(() => sync(null, attempt + 1), 100 * 3 ** attempt)
      }
    }
    window.addEventListener('storage', sync)
    window.addEventListener('pageshow', sync)
    window.addEventListener('pagehide', cancel)
    sync()
    return () => {
      mounted.current = false
      stopped = true
      clearTimeout(migrationTimer)
      cancel()
      window.removeEventListener('storage', sync)
      window.removeEventListener('pageshow', sync)
      window.removeEventListener('pagehide', cancel)
    }
  }, [store, apply])

  useEffect(() => { markPending(pending || signing) }, [markPending, pending, signing])

  useEffect(() => {
    if (!pending || !payment.hash || checking.current === payment) return
    checking.current = payment
    checkPayment(session, snapshot, payment).then(async next => {
      if (!mounted.current) return
      if (next === 'confirmed' || next === 'reverted') {
        await store.exclusive(() => {
          if (!mounted.current) return
          const state = store.replace(result, null)
          if (state.record) return apply(state)
          setWarning(state.warning)
          setDraft(null)
          setResult(current => current?.payment === payment ? { payment, status: next } : current)
        })
      } else {
        setResult(current => current?.payment === payment && current.status !== next ? { ...current, status: next } : current)
      }
    }).finally(() => {
      if (checking.current === payment) checking.current = null
    })
  }, [session, snapshot, pending, payment, retry, store, apply])

  function submit() {
    if (!ready || submitting.current || (!network.testnet && review !== intent)) return
    setReview(null)
    run(async () => {
      if (submitting.current) return
      const request = new AbortController()
      submitting.current = request
      setSigning(true)
      setInUse(false)
      try {
        const acquired = await requestPayment(store, {
          getProvider, session, snapshot, account, amount, invoice, signal: request.signal,
        }, apply)
        if (request.signal.aborted) return
        if (!acquired) {
          apply(store.read())
          setInUse(true)
        }
      } finally {
        submitting.current = null
        if (mounted.current) setSigning(false)
      }
      await refresh()
    }, t('请在钱包中核对付款信息。', 'Review the payment in your wallet.'))
  }

  async function unlock() {
    if (submitting.current) return
    const acquired = await store.exclusive(() => apply(store.replace(result, null)))
    if (!acquired) apply(store.read())
    setInUse(!acquired)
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
        : t('尚无交易哈希。请检查钱包待处理请求、交易记录和到账情况，勿重复付款。', 'No transaction hash yet. Check pending wallet requests, wallet activity and the received amount before paying again.')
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
      {warning && <div className="cq-error" role="alert">
        {t('无法可靠读写本机付款记录。其他标签页或重开页面可能无法提醒你，请先核对钱包记录。', 'Payment storage is unreliable. Other tabs or reopened pages may miss this payment. Check wallet activity first.')}
      </div>}
      {inUse && <div className="cq-error" role="alert">
        {t('请在原标签页核对这笔付款。如果已关页，请稍等几秒再核对。', 'Check this payment in the original tab. If it closed, wait a few seconds and check again.')}
      </div>}
      {result && !signing && <div className="cq-wallet-status" role="status">
        <div className={status === 'unknown' || status === 'reverted' ? 'cq-error' : 'cq-note'}>{caption}</div>
        {payment.hash && <code className="cq-hash">{payment.hash}</code>}
        {pending && <div className="cq-row">
          <button type="button" className="cq-btn" disabled={busy} onClick={recheck}>{t('重新核对到账', 'Recheck payment')}</button>
          {(!payment.hash || result.backup || payment.hash === restoredHash.current) &&
            <button type="button" className="cq-btn" disabled={busy} onClick={unlock}>
              {t('已核对钱包记录，解除锁定', 'I checked wallet activity. Unlock')}
            </button>}
        </div>}
      </div>}
      {ready && review === intent && !network.testnet && <PaymentReview
        network={network} snapshot={snapshot} account={account} label={label} t={t}
        close={() => setReview(null)} confirm={submit} />}
    </section>
  )
}
