import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getAddress, stringToHex, zeroAddress } from 'viem';
import { tText } from './consoleEnvironment.jsx';

function useWallets() {
  const [wallets, setWallets] = useState([]);
  useEffect(() => {
    const providers = new Map();
    function discover() {
      const { ethereum } = window;
      const found = [...providers.values()];
      if (typeof ethereum?.request === 'function' && !providers.has(ethereum)) {
        found.push({ provider: ethereum, name: tText('浏览器钱包', 'Browser wallet') });
      }
      setWallets(found);
    }
    function announce({ detail }) {
      const { provider, info } = detail || {};
      if (typeof provider?.request !== 'function' || typeof info?.name !== 'string' || !info.name.trim()) return;
      if (providers.has(provider) || (info.uuid && [...providers.values()].some(wallet => wallet.uuid === info.uuid))) return;
      providers.set(provider, { provider, uuid: info.uuid, name: info.name.trim().slice(0, 48) });
      discover();
    }
    window.addEventListener('eip6963:announceProvider', announce);
    window.addEventListener('ethereum#initialized', discover);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    discover();
    return () => {
      window.removeEventListener('eip6963:announceProvider', announce);
      window.removeEventListener('ethereum#initialized', discover);
    };
  }, []);
  return wallets;
}

function selectedAddress(accounts) {
  if (!Array.isArray(accounts) || typeof accounts[0] !== 'string') return null;
  try {
    const address = getAddress(accounts[0]);
    return address === zeroAddress ? null : address;
  } catch {
    return null;
  }
}

function connectionError(error) {
  if (error?.code === 4001) return tText('已取消连接。', 'Connection canceled.');
  if (error?.code === -32002) return tText('请先处理钱包中的待确认请求。', 'Check the pending request in your wallet.');
  return tText('连接失败，请解锁钱包并重试。', 'Could not connect. Unlock your wallet and try again.');
}

export default function WorkerWallet({ children, overview }) {
  const wallets = useWallets();
  const active = useRef(null);
  const [session, setSession] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  useLayoutEffect(() => () => active.current?.dispose(), []);

  async function connect(provider) {
    if (active.current) return;
    setError('');
    setPending(true);
    let address;
    let signing = false;
    const current = { dispose, disconnect };
    active.current = current;

    function dispose() {
      active.current = null;
      provider.removeListener?.('accountsChanged', accountsChanged);
      provider.removeListener?.('disconnect', disconnected);
    }
    function disconnect(reason = '') {
      if (active.current !== current) return;
      dispose();
      setSession(null);
      setPending(false);
      setError(reason);
    }
    function disconnected() {
      disconnect(tText('钱包已断开，请重新连接。', 'Wallet disconnected. Please reconnect.'));
    }
    function accountsChanged(accounts) {
      if (address && selectedAddress(accounts) !== address) {
        disconnect(tText('钱包账号已变化，请重新连接管理钱包。', 'Account changed. Reconnect your manager wallet.'));
      }
    }
    async function checkAccount() {
      if (active.current !== current) throw Error('disconnected');
      accountsChanged(await provider.request({ method: 'eth_accounts' }));
      if (active.current !== current) throw Error('disconnected');
    }
    async function signMessageAsync({ account, message }) {
      if (signing || getAddress(account) !== address || typeof message !== 'string') throw Error('sign');
      signing = true;
      try {
        await checkAccount();
        const signature = await provider.request({ method: 'personal_sign', params: [stringToHex(message), address] });
        await checkAccount();
        if (typeof signature !== 'string' || !/^0x[0-9a-f]{130}$/i.test(signature)) throw Error('sign');
        return signature;
      } finally {
        signing = false;
      }
    }

    try {
      provider.on?.('accountsChanged', accountsChanged);
      provider.on?.('disconnect', disconnected);
      address = selectedAddress(await provider.request({ method: 'eth_requestAccounts' }));
      if (active.current !== current) return;
      if (!address) return disconnect(tText('请在钱包中选择管理账号。', 'Select the manager account in your wallet.'));
      setSession({ address, signMessageAsync, disconnect });
      setPending(false);
    } catch (failure) {
      disconnect(connectionError(failure));
    }
  }

  if (session) return (
    <>
      <div className="row wrap">
        <span className="small mut">{tText('管理钱包', 'Manager wallet')}</span>
        <span className="mono small">{session.address.slice(0, 22)}<wbr />{session.address.slice(22)}</span>
        <button type="button" className="btn" onClick={() => session.disconnect()}>{tText('断开', 'Disconnect')}</button>
      </div>
      {children({ address: session.address, signMessageAsync: session.signMessageAsync })}
    </>
  );

  return (
    <div className="stack">
      {overview}
      <p className="small mut">{tText('请连接部署时设置的管理钱包。', 'Connect the manager wallet you set up during deployment.')}</p>
      {wallets.length ? (
        <div className="row wrap">
          {wallets.map(({ name, provider }, index) => (
            <button key={index} type="button" className="btn primary" disabled={pending} onClick={() => connect(provider)}>
              {wallets.length === 1 ? tText('连接钱包', 'Connect wallet') : tText(`连接 ${name}`, `Connect ${name}`)}
            </button>
          ))}
        </div>
      ) : (
        <p className="small mut" role="status">{tText(
          '未检测到钱包。请用钱包内置浏览器打开本页，或启用浏览器钱包扩展后刷新。',
          'No wallet detected. Open this page in your wallet’s browser or enable a wallet extension and reload.'
        )}</p>
      )}
      {pending && (
        <div className="row wrap">
          <span className="small mut" role="status">{tText('请在钱包中确认连接。', 'Confirm the connection in your wallet.')}</span>
          <button type="button" className="btn" onClick={() => active.current?.disconnect()}>{tText('取消', 'Cancel')}</button>
        </div>
      )}
      {error && <p className="small warn" role="alert">{error}</p>}
    </div>
  );
}
