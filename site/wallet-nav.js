import { addressOf } from './chain-read.js'

export function observeWallet(onChange) {
  let observed, revision = 0
  let detach = () => {}
  const invalidate = () => { ++revision }
  async function sync(provider, accounts) {
    const request = ++revision
    try {
      const visible = accounts ?? await provider.request({ method: 'eth_accounts' })
      if (request !== revision || provider !== globalThis.ethereum) return
      const account = visible?.length ? addressOf(visible[0], 'wallet') : null
      let chain = null
      if (account) {
        try { chain = Number(await provider.request({ method: 'eth_chainId' })) || null } catch {}
      }
      if (request === revision && provider === globalThis.ethereum) onChange(account, chain)
    } catch {
      if (request === revision && provider === globalThis.ethereum) onChange(null, null)
    }
  }
  function bind() {
    const provider = globalThis.ethereum
    if (typeof provider?.request !== 'function') return
    if (provider !== observed) {
      detach()
      observed = provider
      const active = () => provider === observed && provider === globalThis.ethereum
      const listeners = {
        accountsChanged(accounts) { if (active()) sync(provider, accounts) },
        chainChanged(id) {
          if (!active()) return
          invalidate()
          onChange(undefined, Number(id))
          sync(provider)
        },
        disconnect() {
          if (!active()) return
          invalidate()
          onChange(null, null)
        },
        connect() { if (active()) sync(provider) },
      }
      for (const [name, fn] of Object.entries(listeners)) provider.on?.(name, fn)
      detach = () => {
        for (const [name, fn] of Object.entries(listeners)) provider.removeListener?.(name, fn)
      }
    }
    sync(provider)
  }
  window.addEventListener('ethereum#initialized', bind)
  window.addEventListener('pageshow', bind)
  bind()
  return () => {
    invalidate()
    detach()
    observed = null
    window.removeEventListener('ethereum#initialized', bind)
    window.removeEventListener('pageshow', bind)
  }
}
