import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { TrialAction, useTrialCaller } from './consoleEnvironment.jsx';
import { formatEther, isAddress, parseEther, zeroAddress } from 'viem';
import { tText } from './consoleEnvironment.jsx';
import { channelRead } from './receipts.js';
import { orderToPath } from './workerTrial.js';
import { buildOrder } from './workerTrial.js';
import { AddressWithCopy } from './consoleEnvironment.jsx';
import { useGatewayRead } from './useGatewayRead.js';
import { registerChannel, registrationSnapshot } from './browserRegistration.js';
import { claimTestUsdsp } from './testUsdsp.js';

const chainId = 78756;
const token = zeroAddress;
const amount = parseEther('1');

function restoreTrial(key) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key));
    if (/^sp-test-[a-f0-9]{12}-000001$/.test(saved?.order)) return saved;
  } catch {}
  return { order: buildOrder('sp-test-' + crypto.randomUUID().replaceAll('-', '').slice(0, 12), 1) };
}

export default function SweepTrial({ report, base, disabled }) {
  const { treasury, scopes } = report.policy;
  const scope = scopes.find(row => row.chainId === chainId && row.token === token);
  const network = report.networks.find(row => row.chainId === chainId);
  const caller = useTrialCaller(chainId);
  const key = ['collect.trial', base, report.executor, treasury, chainId].join(':');
  const [trial, setTrial] = useState(() => restoreTrial(key));
  const [status, setStatus] = useState('');
  const [expired, setExpired] = useState(false);
  const request = useRef(null);
  useLayoutEffect(() => () => request.current?.abort(), []);
  const path = orderToPath(trial.order);
  const monitoring = !!trial.state && !expired;
  const addressRead = useGatewayRead(caller, 'getwalletadd', [treasury, path]);
  const balances = useGatewayRead(caller, 'gettokensreceiveds', [treasury, [{ token, paths: [path] }]],
    { pollMs: monitoring ? 10000 : 0 });
  const read = channelRead(token, path, addressRead, balances);
  const { account: target, balance, received } = read.data ?? {};
  const ready = typeof target === 'string' && isAddress(target) && target !== zeroAddress && balance != null && received != null;
  const swept = ready && received > 0n && balance === 0n;
  useEffect(() => {
    if (swept) setExpired(true);
    if (!monitoring || swept) return;
    const timer = setTimeout(() => setExpired(true), 20 * 60 * 1000);
    return () => clearTimeout(timer);
  }, [monitoring, swept]);

  const blocked = network.authorized === false || parseEther(scope.threshold) > amount;
  function remember(next) {
    const record = { order: trial.order, ...next };
    setTrial(record);
    try { sessionStorage.setItem(key, JSON.stringify(record)); } catch {}
  }

  async function send() {
    if (request.current || disabled || blocked || !ready || trial.state || received !== 0n || balance !== 0n) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setStatus('registering');
    const current = () => {
      const grant = JSON.parse(registrationSnapshot());
      return grant?.base === base && grant.version === report.version && grant.mode === 'live' && !grant.stale;
    };
    try {
      const outcome = current() && await registerChannel({ treasury, chainId, token, path, signal });
      if (signal.aborted) return;
      if (outcome !== 'registered' || !current()) {
        setStatus(outcome === 'full' ? 'full' : 'failed');
        return;
      }
      setStatus('sending');
      const result = await claimTestUsdsp(target.toLowerCase(), signal, () => {
        if (!current()) throw Error('stale');
        remember({ state: 'unknown' });
      });
      if (signal.aborted) return;
      if (['rejected', 'unavailable'].includes(result.state)) {
        remember({});
        setStatus('unavailable');
      } else {
        remember(result);
        setStatus('');
        read.refetch();
      }
    } catch {
      if (!signal.aborted) setStatus('failed');
    } finally {
      request.current = null;
    }
  }

  const busy = status === 'registering' || status === 'sending';
  const messages = {
    registering: tText('正在登记测试通道…', 'Registering the test channel…'),
    sending: tText('已登记，正在向通道发测试款…', 'Registered. Requesting a test deposit…'),
    full: tText('自动登记已满，未发测试款。', 'Registration limit reached. No deposit requested.'),
    failed: tText('请核对水龙头和本浏览器的登记权限，刷新后再试。', 'Check faucet availability and browser access. Refresh before trying again.'),
    unavailable: tText('暂时无法领取，请检查水龙头额度和领取间隔。', 'Check the faucet quota and cooldown before trying again.'),
    unknown: tText('发放结果未知，请核对测试链记录，勿重复领取。', 'Outcome unknown. Check testnet activity before requesting more.'),
    funded: tText('该通道已有余额，等待更新。', 'The channel already has funds. Waiting for an update.'),
    sent: tText('水龙头已提交交易，等待到账。', 'Faucet transaction submitted. Waiting for the deposit.'),
  };
  const progress = swept ? tText('通道已归集。刷新执行器状态可核对回执。', 'Channel swept. Refresh executor status to check the receipt.')
    : ready && balance > 0n ? tText('测试款已到账，等待定时归集。', 'Deposit received. Waiting for a scheduled sweep.')
      : messages[status || trial.state];
  return (
    <div className="cmp-sweep-item small stack">
      <strong>{tText('试收一笔 · SP 测试链 78756', 'Try a deposit · SP testnet 78756')}</strong>
      <div>{tText('固定国库', 'Fixed treasury')} <AddressWithCopy value={treasury} full /></div>
      <p className="mut">{tText(
        '点击后自动登记测试通道，再由水龙头向该通道发 1 USDSP。页面会跟踪到账和归集进度。仅供测试。',
        'One click registers a test channel and requests 1 USDSP from the faucet for that channel. This page tracks the deposit and sweep. Test funds only.'
      )}</p>
      {ready && <div>{tText('测试通道', 'Test channel')} <AddressWithCopy value={target} full /></div>}
      {network.gasWei === '0' && !swept && <p className="warn">{tText(
        '上次查询的执行钱包余额为零。归集需等待测试 Gas 到账。',
        'The last executor balance was zero. Sweeps need test gas to arrive.'
      )}</p>}
      {blocked && <p className="warn">{network.authorized === false
        ? tText('请先核对国库归集授权。', 'Check treasury permission first.')
        : tText('当前归集门槛超过 1 USDSP，单笔测试款无法达到门槛。', 'The sweep threshold exceeds the 1 USDSP test deposit.')}</p>}
      {!trial.state && !swept && !(balance > 0n) && (
        <div className="row wrap">
          <button type="button" className="btn primary" onClick={send} disabled={!ready || blocked || disabled || busy}>
            {tText('登记并发 1 USDSP 测试款', 'Register and send 1 test USDSP')}
          </button>
        </div>
      )}
      {progress && <span role="status">{progress}</span>}
      {trial.state && <div>{tText('通道标识', 'Channel ID')} <AddressWithCopy value={trial.order} full /></div>}
      {trial.hash && <div>{tText('测试款交易', 'Deposit transaction')} <AddressWithCopy value={trial.hash} full /></div>}
      {trial.state && ready && <span>{tText('累计到账', 'Received')} {formatEther(received)} USDSP · {tText('待归集', 'Pending')} {formatEther(balance)} USDSP</span>}
      {(!caller || (!read.isPending && !ready)) && <span className="warn">{tText('未能读取通道，请核对测试链和查询服务。', 'Cannot read this channel. Check the testnet and read service.')}</span>}
      {caller && (!ready || (expired && !swept)) && (
        <button type="button" className="btn" disabled={read.isFetching} onClick={() => { setExpired(false); read.refetch(); }}>
          {tText('刷新通道', 'Refresh channel')}
        </button>
      )}
      <TrialAction />
    </div>
  );
}
