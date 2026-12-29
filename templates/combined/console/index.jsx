import { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { tText, WalletContext } from './consoleEnvironment.jsx';
import './worker.css';
import WorkerWallet from './WorkerWallet.jsx';
import SweepConsoleV2 from './SweepConsoleV2.jsx';
import Registration from './Registration.jsx';

function language() {
  try {
    const saved = localStorage.getItem('selfsweep.language');
    if (saved === 'zh-CN' || saved === 'en') return saved;
  } catch {}
  return navigator.language.startsWith('zh') ? 'zh-CN' : 'en';
}

function ConsolePage() {
  const [lang, setLang] = useState(document.documentElement.lang);
  useLayoutEffect(() => {
    document.title = tText('归集控制台', 'Sweep console') + ' · SelfSweep';
  }, [lang]);

  function switchLanguage() {
    const next = lang === 'en' ? 'zh-CN' : 'en';
    try { localStorage.setItem('selfsweep.language', next); } catch {}
    document.documentElement.lang = next;
    setLang(next);
  }

  return <>
    <header className="cmp-worker-top row spread">
      <strong>Stapleport Collect · SelfSweep</strong>
      <button type="button" className="btn" onClick={switchLanguage}>{tText('English', '中文')}</button>
    </header>
    <section id="selfhosted-console" className="panel stack" aria-labelledby="cmp-worker-title">
      <header>
        <div className="cmp-worker-heading row wrap">
          <h1 id="cmp-worker-title">{tText('归集控制台', 'Sweep console')}</h1>
          <span className="mono small mut">{location.origin}</span>
        </div>
        <p className="small">{tText(
          '请先核对这是你部署的 Worker。查看余额、归集规则和运行结果无需签名。查看私密通道与登记信息、导出备份或更改设置需管理钱包签名。请勿输入私钥或助记词。',
          'Check that this is your Worker. View balances, sweep rules and results without signing. Private channel and registration details, backups and changes require a manager signature. Never enter a private key or seed phrase.'
        )}</p>
      </header>
      <WorkerWallet>{(wallet, controls) =>
        <WalletContext.Provider value={wallet}>
          <SweepConsoleV2 key={wallet?.address} address={wallet?.address} walletControls={controls}
            base={location.origin} Registration={wallet ? Registration : undefined} publicReport />
        </WalletContext.Provider>
      }</WorkerWallet>
    </section>
    <p className="mut small">{tText(
      '每个执行器仅授权一个网站中的一个浏览器登记新单。授权本页后可在此登记通道，Collect 官网的新单不会自动同步。关闭本页不影响已设置的定时归集。',
      'Only one site and browser can register new orders per executor. Authorizing this page lets you add channels here. Orders created on the Collect website will not sync automatically. Scheduled sweeps continue when you close this page.'
    )}</p>
  </>;
}

document.documentElement.lang = language();
createRoot(document.getElementById('root')).render(<ConsolePage />);
