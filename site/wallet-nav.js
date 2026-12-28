import { el, tr, short } from './present.js'
import { networks } from './networks.js'
import { addressOf } from './chain-read.js'

export function createWalletNav({ connect, switchNetwork, copy }) {
  const nav = el('walletNav')
  const button = el('connect')
  const info = el('walletInfo')
  const change = el('walletSwitch')
  let current = null

  function expand(open) {
    info.hidden = !open
    if (current) button.setAttribute('aria-expanded', String(open))
    else button.removeAttribute('aria-expanded')
  }
  button.onclick = () => current ? expand(info.hidden) : connect()
  el('copyWallet').onclick = () => copy('walletAddress')
  change.onclick = () => {
    expand(false)
    button.focus()
    switchNetwork()
  }
  function closeOutside(event) {
    if (!info.hidden && !nav.contains(event.target)) expand(false)
  }
  document.addEventListener('pointerdown', closeOutside)
  document.addEventListener('focusin', closeOutside)
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !info.hidden) {
      expand(false)
      button.focus()
    }
  })

  return function render({ account, chain, market, busy, pending }) {
    if (current !== account) {
      current = account
      expand(false)
    }
    const mismatch = Boolean(account && chain !== market.chainId)
    const label = tr('连接钱包', 'Connect wallet')
    const network = chain ? (networks[chain]?.name || tr('钱包网络', 'Wallet network')) + ' · ' + chain
      : tr('暂未获取钱包网络', 'Wallet network unavailable')
    button.disabled = busy && !account
    button.dataset.mismatch = String(mismatch)
    button.title = account ? account + ' · ' + network : label
    button.setAttribute('aria-label', account ? tr('浏览器钱包 ', 'Browser wallet ') + account +
      (mismatch ? tr('，网络不匹配', ', network mismatch') : '') : label)
    el('connectText').textContent = account || label
    el('connectShort').textContent = account ? short(account) : ''
    el('walletAddress').textContent = account || ''
    el('walletNetwork').textContent = account ? network : ''
    change.hidden = !mismatch
    change.disabled = Boolean(busy || pending)
    change.textContent = tr('切换至 ', 'Switch to ') + market.name + ' · ' + market.chainId
  }
}

// Only read previously authorized accounts. Permission prompts require a user click.
export function observeWallet(onChange) {
  let observed, revision = 0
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
      observed = provider
      const active = () => provider === globalThis.ethereum
      provider.on?.('accountsChanged', accounts => { if (active()) sync(provider, accounts) })
      provider.on?.('chainChanged', id => {
        if (!active()) return
        invalidate()
        onChange(undefined, Number(id))
        sync(provider)
      })
      provider.on?.('disconnect', () => {
        if (!active()) return
        invalidate()
        onChange(null, null)
      })
      provider.on?.('connect', () => { if (active()) sync(provider) })
    }
    sync(provider)
  }
  window.addEventListener('ethereum#initialized', bind)
  window.addEventListener('pageshow', event => { if (event.persisted || !observed) bind() })
  bind()
  return invalidate
}
