import { useCallback, useEffect, useRef, useState } from 'react'
import { createInvoice, updateInvoice } from '@quick-engine/invoice.js'

function changed(last, next) {
  return next.treasury !== last.treasury || next.order !== last.order || next.address !== last.address ||
    next.path !== last.path || next.blockNumber < last.blockNumber || next.received < last.received ||
    next.paid < last.paid || (next.blockNumber === last.blockNumber &&
      (next.blockHash !== last.blockHash || next.received !== last.received || next.paid !== last.paid))
}

export function useChannel({ session, treasury, order, due, pending }) {
  const { network } = session
  const key = JSON.stringify([network.chainId, network.hub, network.token, treasury, order, due])
  const active = !!(treasury && order)
  const [result, setResult] = useState(null)
  const [reading, setReading] = useState(false)
  const last = useRef(null)
  const reader = useRef(null)
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  const refresh = useCallback(async () => reader.current?.(true), [])

  useEffect(() => {
    let stopped = false
    let job
    let rerun = false
    let timer
    if (last.current?.key !== key) last.current = null
    setReading(active)
    if (!active) {
      setResult(null)
      return
    }
    async function read(manual) {
      if (stopped || (!manual && document.hidden)) return
      if (job) {
        if (manual) rerun = true
        return job
      }
      const previous = last.current
      if (manual || !previous) setReading(true)
      job = (async () => {
        try {
          if (!manual && previous?.session === session && !previous.error && !previous.snapshot?.logError) {
            const block = await session.blockAt('finalized')
            if (stopped) return
            if (block.blockHash === previous.snapshot?.blockHash && block.blockNumber === previous.snapshot.blockNumber) {
              if (pendingRef.current) setResult({ ...previous, snapshot: { ...previous.snapshot } })
              return
            }
          }
          const snapshot = await session.readSnapshot({ treasury, order })
          if (stopped) return
          if (previous?.snapshot && changed(previous.snapshot, snapshot)) throw { code: 'stale-snapshot' }
          const invoice = !due ? null : previous?.invoice
            ? updateInvoice(previous.invoice, snapshot, network)
            : createInvoice(snapshot, due, network)
          const next = { key, session, snapshot, invoice, base: previous?.base ?? snapshot.received }
          last.current = next
          setResult(next)
        } catch (cause) {
          if (stopped) return
          const blocked = cause?.code === 'channel-used'
          const next = { ...previous, key, session, error: cause?.code || 'rpc-failed', blocked }
          last.current = next
          setResult(next)
        } finally {
          if (!stopped) setReading(false)
        }
      })()
      await job
      job = null
      if (rerun && !stopped) {
        rerun = false
        return read(true)
      }
    }
    reader.current = read
    const reveal = () => { if (!document.hidden) read(false) }
    const timerId = setTimeout(() => {
      read(true)
      timer = setInterval(() => { if (!last.current?.blocked) read(false) }, 4000)
    }, 300)
    document.addEventListener('visibilitychange', reveal)
    return () => {
      stopped = true
      clearTimeout(timerId)
      clearInterval(timer)
      reader.current = null
      document.removeEventListener('visibilitychange', reveal)
    }
  }, [active, session, network, key, treasury, order, due])

  function resetBase() {
    const current = last.current
    if (current?.key !== key || !current.snapshot) return
    last.current = { ...current, base: current.snapshot.received }
    setResult(last.current)
  }

  const view = active && result?.key === key && result.session === session ? result : null
  return { ...view, loading: active && (reading || !view), refresh, resetBase, identity: key }
}
