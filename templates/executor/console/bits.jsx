import { useState } from 'react';
import { shortAddr } from './format.js';

export function createBits({ tText }) {
  function AddressWithCopy({ value, full = false, head = 10, tail = 8 }) {
    const [copied, setCopied] = useState(false);
    if (!value) return <span className="mut">—</span>;
    return (
      <button
        className="addr"
        title={value}
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
      >
        <span className="mono">{full ? value : shortAddr(value, head, tail)}</span>
        <span className="addr-tip">{copied ? tText('已复制', 'Copied') : tText('复制', 'Copy')}</span>
      </button>
    );
  }

  function Panel({ title, desc, children, actions, id }) {
    return (
      <section className="panel" id={id}>
        <header>
          <div>
            <h2>{title}</h2>
            {desc && <p className="mut small">{desc}</p>}
          </div>
          {actions}
        </header>
        {children}
      </section>
    );
  }

  function Sep({ style }) {
    return <div style={{ borderTop: '1px solid var(--bd)', ...style }} />;
  }

  const PAGE_SIZE = 5;

  function TablePager({ total, page, pageCount, onPage }) {
    if (pageCount <= 1) return null;
    return (
      <div className="row spread" style={{ marginTop: 8 }}>
        <span className="small mut">
          {tText(`共 ${total} 条 · 第 ${page} / ${pageCount} 页`, `Total ${total} · page ${page} / ${pageCount}`)}
        </span>
        <div className="row">
          <button className="btn small-btn" disabled={page <= 1} onClick={() => onPage(page - 1)}>
            {tText('‹ 上一页', '‹ Prev')}
          </button>
          <button className="btn small-btn" disabled={page >= pageCount} onClick={() => onPage(page + 1)}>
            {tText('下一页 ›', 'Next ›')}
          </button>
        </div>
      </div>
    );
  }

  return { AddressWithCopy, Panel, Sep, PAGE_SIZE, TablePager };
}
