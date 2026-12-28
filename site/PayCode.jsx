import React, { useMemo, useState } from 'react'
import { buildPayImageSvg } from './payimage/svg.js'
import { downloadBlob, payImagePng, sharePng } from './payimage/rasterize.js'

const addressPattern = /^0x[0-9a-f]{40}$/i

function PayImageCard({ src, filename, t }) {
  const [png, setPng] = useState(null)
  const [failed, setFailed] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [note, setNote] = useState('')

  function prepare(event) {
    payImagePng(event.currentTarget).then(setPng, () => {
      setNote(t('无法导出 PNG，请长按图片保存或分享', 'PNG export failed. Touch and hold the image to save or share it.'))
    })
  }

  function save() {
    try {
      if (downloadBlob(png, filename)) {
        setNote(t('已开始下载收款图', 'Payment image download started.'))
        return
      }
    } catch {}
    setNote(t('图片保存失败，请长按图片保存', 'Could not save the image. Touch and hold it to save.'))
  }

  async function share() {
    if (!png || sharing) return
    setNote('')
    setSharing(true)
    try {
      const result = await sharePng(png, { filename })
      if (result === 'shared') setNote(t('图片已分享', 'Image shared.'))
      if (result === 'unsupported') {
        setNote(t('此浏览器不支持直接分享图片，请先保存图片再分享。', 'This browser cannot share images directly. Save the image first, then share it.'))
      }
      if (result === 'failed') setNote(t('分享未完成，请先保存图片再分享。', 'Sharing failed. Save the image first, then share it.'))
    } catch {
      setNote(t('分享未完成，请先保存图片再分享。', 'Sharing failed. Save the image first, then share it.'))
    } finally {
      setSharing(false)
    }
  }

  if (failed) {
    return <p className="cq-error" role="alert">{t('收款码加载失败', 'Could not load the payment code.')}</p>
  }

  return (
    <div className="cq-paycode">
      <img
        className="cq-paycode-image"
        src={src}
        alt={t('收款二维码图片', 'Payment QR code')}
        onLoad={prepare}
        onError={() => setFailed(true)}
      />
      <div className="cq-paycode-actions">
        <button type="button" className="cq-btn" disabled={!png || sharing} onClick={save}>
          {t('保存图片', 'Save image')}
        </button>
        <button type="button" className="cq-btn" disabled={!png || sharing} onClick={share}>
          {sharing ? t('分享中…', 'Sharing…') : t('分享', 'Share')}
        </button>
      </div>
      {note && <p className="cq-note" role="status">{note}</p>}
    </div>
  )
}

export default function PayCode({ address, chainId, chainName, token, symbol, decimals, amountMinimal, t }) {
  const lang = t('zh', 'en')
  const src = useMemo(() => {
    if (!addressPattern.test(address) || !addressPattern.test(token) || !/^[1-9]\d*$/.test(chainId) || !symbol) return ''
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) return ''
    if (amountMinimal != null && (typeof amountMinimal !== 'bigint' || amountMinimal < 0n)) return ''
    try {
      const svg = buildPayImageSvg({ address, chainId, chainName, token, symbol, decimals, amountMinimal, lang })
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    } catch {
      return ''
    }
  }, [address, chainId, chainName, token, symbol, decimals, amountMinimal, lang])

  if (!address) return null
  if (!src) {
    return <p className="cq-error" role="alert">{t('无法生成收款码，请确认收款信息。', 'Could not create the payment code. Check the payment details.')}</p>
  }
  const key = [address, chainId, chainName, token, symbol, decimals, amountMinimal, lang].join('|')
  const filename = `payment-${chainId}-${symbol}-${address.slice(-8)}.png`
  return <PayImageCard key={key} src={src} filename={filename} t={t} />
}
