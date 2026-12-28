import { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { tText, WalletContext } from './consoleEnvironment.jsx';
import './worker.css';
import WorkerWallet from './WorkerWallet.jsx';
import SweepConsoleV2 from './SweepConsoleV2.jsx';
import Registration from './Registration.jsx';
import PublicExecutor from './PublicExecutor.jsx';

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
    <header className="row spread">
      <strong>Stapleport Collect · SelfSweep</strong>
      <button className="btn" onClick={switchLanguage}>{tText('English', '中文')}</button>
    </header>
    <section className="panel stack">
      <div>
        <h1>{tText('归集控制台', 'Sweep console')}</h1>
        <div className="mono small mut">{location.origin}</div>
      </div>
      <p className="small">{tText(
        '请先核对这是你部署的 Worker。执行地址和余额公开可查。管理归集与导出备份需签名，不消耗 Gas。请勿输入私钥或助记词。',
        'Check that this is your Worker. The executor address and balances are public. Managing sweeps and exporting a backup require gas-free manager signatures. Never enter a private key or seed phrase.'
      )}</p>
      <WorkerWallet overview={<PublicExecutor base={location.origin} />}>{wallet =>
        <WalletContext.Provider value={wallet}>
          <SweepConsoleV2 key={wallet.address} address={wallet.address} base={location.origin} Registration={Registration} publicStatus />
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
