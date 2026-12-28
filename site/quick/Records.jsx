import React, { useState } from 'react'
import { formatUnits } from 'viem'

const pageSize = 50n

function UtcTime({ seconds }) {
  const date = new Date(Number(seconds) * 1000)
  if (!Number.isFinite(date.getTime())) return '—'
  const iso = date.toISOString()
  return <time dateTime={iso}>{iso.slice(0, 10)} {iso.slice(11, 19)}</time>
}

function RecordTable({ logs, network, fingerprint, t }) {
  return (
    <div className="cq-records-scroll">
      <table aria-label={t('国库归集流水', 'Treasury sweeps')}>
        <thead>
          <tr>
            <th scope="col">ID</th>
            <th scope="col">{t('时间', 'Time')} · UTC</th>
            <th scope="col">{t('通道指纹', 'Channel fingerprint')}</th>
            <th scope="col">{t('归集毛额', 'Gross sweep')} · {network.asset}</th>
          </tr>
        </thead>
        <tbody>
          {logs.map(row => (
            <tr key={String(row.id)}>
              <td>#{String(row.id)}</td>
              <td><UtcTime seconds={row.timestamp} /></td>
              <td>
                {row.paths.length ? row.paths.map((path, index) => (
                  <code key={index}>
                    fp:{path}
                    {path === fingerprint && <strong>{t('指纹相同', 'Same fingerprint')}</strong>}
                  </code>
                )) : '—'}
              </td>
              <td>{formatUnits(row.amount, network.decimals)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function RecordDetails({ network, info, snapshot, offset, t }) {
  return (
    <details className="cq-records-details">
      <summary>{t('合约与区块详情', 'Contract and block details')}</summary>
      <dl>
        <dt>{t('网络', 'Network')}</dt>
        <dd>{network.name} · {network.chainId}</dd>
        <dt>{t('国库', 'Treasury')}</dt>
        <dd><code>{info.treasury}</code></dd>
        <dt>{network.asset}</dt>
        <dd><code>{network.token}</code></dd>
        <dt>Imputations</dt>
        <dd><code>{network.hub}</code></dd>
        <dt>LongSystemLog</dt>
        <dd><code>{info.logAddress || '—'}</code></dd>
        <dt>getUserLogs</dt>
        <dd><code>offset {String(offset)} · limit {String(pageSize)} · Collect_token</code></dd>
        <dt>Finalized</dt>
        <dd>#{String(info.blockNumber)} · <UtcTime seconds={info.timestamp} /> UTC</dd>
        <dt>{t('区块哈希', 'Block hash')}</dt>
        <dd><code>{info.blockHash}</code></dd>
        {snapshot && <>
          <dt>{t('当前通道路径', 'Current channel path')}</dt>
          <dd><code>{snapshot.path}</code></dd>
          <dt>{t('当前普通归集设置', 'Current standard sweep setting')}</dt>
          <dd>{snapshot.eventSwitch ? t('仅事件', 'Events only') : 'LongSystemLog'}</dd>
        </>}
      </dl>
    </details>
  )
}

function RecordPages({ network, session, snapshot, treasury, t, busy, run }) {
  const [page, setPage] = useState(null)
  const offset = page?.offset ?? 0n
  const info = !page || (offset === 0n && snapshot?.blockNumber > page.info.blockNumber)
    ? snapshot
    : page.info
  const fingerprint = snapshot?.path?.slice(-8).toLowerCase()
  const locked = busy || !session

  function read(next) {
    return run(async () => {
      const result = await session.readTreasuryLogs(treasury, { offset: next })
      if (result.logError || result.treasury.toLowerCase() !== treasury.toLowerCase()) {
        throw Object.assign(new Error(), { code: 'rpc-failed' })
      }
      setPage({ offset: next, info: result })
    }, t('正在读取国库流水…', 'Reading treasury records…'))
  }

  return (
    <section className="cq-panel cq-records">
      <div className="cq-row cq-records-heading">
        <h3>{t('国库合约流水', 'Treasury contract records')}</h3>
        {treasury && (
          <button type="button" className="cq-btn" disabled={locked} onClick={() => read(0n)}>
            {info ? t('查询最新流水', 'Load latest') : t('仅用国库地址查流水', 'Look up by treasury')}
          </button>
        )}
      </div>
      <div className="cq-note">
        {t('普通归集默认写入合约流水。仅事件模式和精简归集不写流水，请查交易回执。',
          'Standard sweeps normally save contract records. For event-only and Lean sweeps, check the receipt instead.')}
      </div>
      {!treasury && <div className="cq-note">{t('填入国库地址即可查询，无需通道号。', 'Enter a treasury address to look up records without a channel ID.')}</div>}
      {info && <>
        <div className="cq-note">
          {info.treasury.slice(0, 6)}…{info.treasury.slice(-4)} · {network.asset} · Finalized #{String(info.blockNumber)}
        </div>
        {info.logError ? (
          <div className="cq-error">{t('合约流水暂时读取失败，请重试。', 'Could not load contract records. Try again.')}</div>
        ) : <>
          <div className="cq-note">
            {t('一条流水可合并多个通道的多笔入金，毛额为整次归集金额。不同通道的路径末 8 位可能相同，指纹仅供参考。',
              'A sweep can combine payments across channels. Gross covers the entire sweep. Different paths may share the last 8 hex digits, so fingerprints are only hints.')}
            {fingerprint && <> {t('当前通道', 'Current channel')} <code>fp:{fingerprint}</code></>}
          </div>
          {info.logs.length
            ? <RecordTable logs={info.logs} network={network} fingerprint={fingerprint} t={t} />
            : <div className="cq-records-empty">{t('本页没有该资产的归集流水。请通过通道累计收款核对到账。', 'No sweeps for this asset on this page. Check total received on the channel to confirm payments.')}</div>}
          <div className="cq-row cq-records-pages">
            {offset > 0n && <button type="button" className="cq-btn" disabled={locked} onClick={() => read(offset - pageSize)}>{t('上一页', 'Newer')}</button>}
            <span className="cq-note">
              {t(`国库全部记录 ${info.logTotal} 条 · 第 ${offset / pageSize + 1n} 页`,
                `${info.logTotal} treasury records across all assets · Page ${offset / pageSize + 1n}`)}
            </span>
            {info.hasMore && <button type="button" className="cq-btn" disabled={locked} onClick={() => read(offset + pageSize)}>{t('下一页', 'Older')}</button>}
          </div>
        </>}
        <RecordDetails network={network} info={info} snapshot={snapshot} offset={offset} t={t} />
      </>}
    </section>
  )
}

export default function Records({ network, session, snapshot, treasury, t, busy, run }) {
  const address = treasury.toLowerCase()
  const key = [network.chainId, network.hub, network.token, address, session?.url].join(':')
  const current = address && snapshot?.treasury.toLowerCase() === address ? snapshot : null
  return <RecordPages key={key} network={network} session={session} snapshot={current} treasury={treasury} t={t} busy={busy} run={run} />
}
