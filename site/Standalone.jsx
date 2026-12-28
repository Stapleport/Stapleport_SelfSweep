import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getAddress } from 'viem'
import QuickChannel from './quick/QuickChannel.jsx'
import PayCode from './PayCode.jsx'
import { createSession, connectWallet, wallet } from './chain.js'
import { networks, availableAssets, markets, testnet, testToken, marketKey, marketForKey } from './networks.js'
import { errorText } from './errors.js'
import { observeWallet } from './wallet-nav.js'

const repo = 'https://github.com/Stapleport/Stapleport_SelfSweep'
const external = { target: '_blank', rel: 'noreferrer' }
const query = new URLSearchParams(location.search)
const initialLanguage = query.get('lang') || (navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en')
const short = value => value.slice(0, 6) + '…' + value.slice(-4)
const provider = async () => globalThis.ethereum

function AddressMenu({ account, chain, network, locked, change, t }) {
  const menu = useRef(null)
  const [copied, setCopied] = useState(false)
  const mismatch = chain !== network.chainId
  useEffect(() => {
    menu.current.open = false
    setCopied(false)
    const dismiss = event => {
      if (menu.current?.open && !menu.current.contains(event.target)) menu.current.open = false
    }
    const key = event => {
      if (event.key === 'Escape' && menu.current?.open) {
        menu.current.open = false
        menu.current.querySelector('summary').focus()
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
      document.removeEventListener('keydown', key)
    }
  }, [account, chain])
  async function copy() {
    try { await navigator.clipboard.writeText(account); setCopied(true) } catch {}
  }
  return <details className="ss-account" ref={menu}>
    <summary className="ss-button" title={account} aria-label={t('连接的钱包 ', 'Connected wallet ') + account}>
      <i className={mismatch ? 'ss-dot warn' : 'ss-dot'} />
      <code className="ss-full">{account}</code><code className="ss-short">{short(account)}</code>
    </summary>
    <div className="ss-popover">
      <strong>{t('已连接钱包', 'Connected wallet')}</strong>
      <code>{account}</code>
      <span>{networks[chain]?.name || t('钱包网络', 'Wallet network')} · {chain || '—'}</span>
      <div className="ss-actions">
        <button className="ss-button" type="button" onClick={copy}>{copied ? t('已复制', 'Copied') : t('复制地址', 'Copy address')}</button>
        {mismatch && <button className="ss-button" type="button" disabled={locked} onClick={() => {
          menu.current.open = false
          change()
        }}>{t('切到 ', 'Switch to ')}{network.name}</button>}
      </div>
    </div>
  </details>
}

export default function Standalone() {
  const [english, setEnglish] = useState(initialLanguage === 'en')
  const [light, setLight] = useState(() => {
    try { return localStorage.getItem('ss-theme') === 'light' } catch { return false }
  })
  const t = useCallback((zh, en) => english ? en : zh, [english])
  const [network, setNetwork] = useState(query.get('asset') === 'TUSDT' ? testToken : testnet)
  const [mode, setMode] = useState(query.get('mode') === 'order' ? 'order' : 'fixed')
  const [viaWorker, setRoute] = useState(false)
  const [locked, setLocked] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [issue, setIssue] = useState('')
  const [{ account, chain }, setWallet] = useState({})
  const [treasury, keepTreasury] = useState('')
  const walletSession = useMemo(() => createSession(network), [network])
  const assets = availableAssets.filter(item => item.chainId === network.chainId)
  const busy = locked || connecting
  useEffect(() => observeWallet((address, id) => {
    setWallet(current => ({ account: address === undefined ? current.account : address, chain: id }))
    setIssue('')
  }), [])
  useEffect(() => {
    document.documentElement.lang = english ? 'en' : 'zh-CN'
    document.title = t('收款与归集', 'Payments and sweeps') + ' · SelfSweep'
    const url = new URL(location.href)
    url.searchParams.set('lang', english ? 'en' : 'zh')
    url.searchParams.set('mode', mode)
    if (network === testToken) url.searchParams.set('asset', 'TUSDT')
    else url.searchParams.delete('asset')
    history.replaceState(null, '', url)
  }, [english, mode, network, t])
  useEffect(() => {
    document.documentElement.dataset.appearance = light ? 'light' : 'dark'
    try { localStorage.setItem('ss-theme', light ? 'light' : 'dark') } catch {}
  }, [light])
  async function askWallet(switching) {
    if (busy) return
    setIssue('')
    setConnecting(true)
    try {
      if (switching) await walletSession.switchChain()
      else await connectWallet()
      const w = globalThis.ethereum
      const [accounts, id] = await Promise.all([wallet(w, 'eth_accounts'), wallet(w, 'eth_chainId')])
      setWallet({ account: accounts?.[0] ? getAddress(accounts[0]) : null, chain: Number(id) })
    } catch (cause) {
      setIssue(cause?.code || 'wallet-failed')
    } finally { setConnecting(false) }
  }
  const connect = <button type="button" className="ss-button" disabled={busy} onClick={() => askWallet(false)}>
    {connecting ? t('连接中…', 'Connecting…') : t('连接钱包', 'Connect wallet')}
  </button>
  return <>
    <header className="ss-header">
      <nav className="ss-width">
        <div className="ss-brand"><img src="/mark.svg" width="28" height="28" alt="" />SelfSweep</div>
        <a href={repo + '/blob/main/docs/flow.md'} {...external} className="ss-guide">{t('使用指南', 'Guide')}</a>
        <button className="ss-button ss-theme" type="button" onClick={() => setLight(!light)}
          aria-label={t('切换主题', 'Change theme')}>{light ? '☾' : '☼'}</button>
        <button className="ss-button" type="button" onClick={() => setEnglish(!english)}>{english ? '中文' : 'EN'}</button>
        {account ? <AddressMenu {...{ account, chain, network, locked: busy, t }} change={() => askWallet(true)} /> : connect}
      </nav>
    </header>
    <main className="ss-width">
      <div className="ss-heading">
        <h1>{t('收款与归集', 'Payments and sweeps')}</h1>
        <div className="ss-actions">
          <a href={repo + '/blob/main/docs/rpc.md'} {...external}>{t('接口文档', 'API docs')} ↗</a>
          <a href={repo} {...external}>GitHub ↗</a>
          <a href={'https://deploy.workers.cloudflare.com/?url=' + repo} {...external}>{t('部署到 Cloudflare', 'Deploy to Cloudflare')} ↗</a>
        </div>
      </div>
      <div className="ss-options">
        <label>{t('收款链', 'Network')}
          <select disabled={busy} value={network.chainId} onChange={event => setNetwork(networks[event.target.value])}>
            {markets.map(item => <option value={item.chainId} key={item.chainId}>{item.name} · {item.chainId}</option>)}
          </select>
        </label>
        <label>{t('收款币种', 'Asset')}
          <select value={marketKey(network)} disabled={busy || assets.length < 2}
            onChange={event => setNetwork(marketForKey(event.target.value))}>
            {assets.map(item => <option value={marketKey(item)} key={marketKey(item)}>{item.asset}</option>)}
          </select>
        </label>
        <label>{t('读取方式', 'Read route')}
          <select value={viaWorker ? 'worker' : 'direct'} disabled={busy} onChange={event => setRoute(event.target.value === 'worker')}>
            <option value="direct">{t('直连 RPC', 'Direct RPC')}</option>
            <option value="worker">{t('同源 Worker', 'Same-origin Worker')}</option>
          </select>
        </label>
      </div>
      <div className={'ss-context' + (network.testnet ? '' : ' ss-warning')}>
        {network.testnet ? t('SP 测试链 · 仅限测试币。', 'SP testnet · Test funds only.') :
          t('正式网络 · 付款和归集会使用真实资产并产生网络费。', 'Mainnet · Transfers and sweeps use real funds and incur network fees.')}
        {network.testnet && <a href="https://faucet.stapleport.com/app/?chainId=78756" {...external}>{t('水龙头', 'Faucet')} ↗</a>}
        {network.asset !== network.gas && <code>{network.asset} · {network.token}</code>}
      </div>
      {issue && <div className="ss-issue" role="alert">{errorText(issue, t)} <button type="button" className="ss-button"
        onClick={() => setIssue('')}>{t('关闭', 'Dismiss')}</button></div>}
      <QuickChannel key={marketKey(network)} {...{ network, account, chain, t, viaWorker, connect, PayCode }}
        getProvider={provider} initialMode={mode} onModeChange={setMode} onLock={setLocked}
        initialTreasury={treasury} onTreasury={keepTreasury} allowExample />
      <footer className="ss-actions">
        <a href="https://collect.stapleport.com/#/serverless/quick" {...external}>Stapleport Collect ↗</a>
        <a href={repo + '/blob/main/docs/flow.md'} {...external}>{t('流程与选型', 'Integration guide')}</a>
        <a href={repo + '/blob/main/docs/gateway.md'} {...external}>{t('自托管网关', 'Gateway')}</a>
        <a href={repo + '/blob/main/docs/executor.md'} {...external}>{t('部署执行器', 'Deploy executor')}</a>
      </footer>
    </main>
  </>
}
