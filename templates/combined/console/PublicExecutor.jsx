import { useCallback, useEffect, useState } from 'react';
import { formatUnits } from 'viem';
import { tText } from './consoleEnvironment.jsx';
import { AddressWithCopy } from './consoleEnvironment.jsx';
import { EnvFactsBar } from './consoleEnvironment.jsx';
import { readPublicStatus } from './consoleV2Client.js';
import ExecutorTestGas from './ExecutorTestGas.jsx';
import { networkName } from './SweepScopeEditor.jsx';
import { consoleNetworks } from '../src/consoleProtocol.js';

function NetworkFacts({ network }) {
  const { chainId, gasWei, gasPriceWei, authorized } = network;
  const unknown = tText('待核对', 'Unknown');
  const gas = gasWei == null ? unknown : formatUnits(BigInt(gasWei), 18) + ' ' + consoleNetworks[chainId].gas;
  const price = gasPriceWei == null ? unknown : formatUnits(BigInt(gasPriceWei), 9) + ' Gwei';
  return (
    <>
      <EnvFactsBar items={[
        { k: tText('Gas 余额', 'Gas balance'), v: gas, tone: gasWei === '0' ? 'warn' : '' },
        { k: tText('Gas 单价', 'Gas price'), v: price },
        { k: tText('归集权限', 'Permission'), v: authorized == null ? unknown : authorized ? tText('允许', 'Allowed') : tText('未授权', 'Denied') },
      ]} />
      {chainId !== 78756 && gasWei === '0' && <p className="small warn">{tText('等待补充 Gas。核对执行地址后，向它转入本链原生币。', 'Waiting for gas. Verify the executor address, then fund it with this network’s native coin.')}</p>}
      {authorized === false && <p className="small warn">{tText('等待国库授权执行钱包。', 'Waiting for the treasury to authorize the executor.')}</p>}
    </>
  );
}

export function ExecutorBalances({ report, testBalance, onBalance, disabled }) {
  const { executor } = report;
  const testnet = report.networks.find(network => network.chainId === 78756);
  return (
    <>
      {report.networks.map(network => (
        <div key={network.chainId} className="mt-2">
          <span className="mut">{networkName(network.chainId)}</span>
          <NetworkFacts network={network} />
        </div>
      ))}
      <ExecutorTestGas key={executor} executor={executor} disabled={disabled}
        network={testnet} balance={testBalance} onBalance={onBalance} />
    </>
  );
}

export default function PublicExecutor({ base }) {
  const [attempt, retry] = useState(0);
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [testBalance, setBalance] = useState(null);
  const updateBalance = useCallback(wei => {
    setBalance(wei);
    setReport(previous => previous && ({
      ...previous,
      networks: previous.networks.map(row => row.chainId === 78756 ? { ...row, gasWei: wei } : row),
    }));
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setFailed(false);
    readPublicStatus(base, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setBalance(null);
      setReport(value);
    }).catch(() => {
      if (!controller.signal.aborted) {
        setReport(null);
        setFailed(true);
      }
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [base, attempt]);

  return (
    <section className="cmp-sweep small">
      <div className="row wrap spread">
        <strong>{tText('执行钱包', 'Executor wallet')}</strong>
        <button className="btn" type="button" disabled={busy} onClick={() => retry(value => value + 1)}>
          {busy ? tText('查询中…', 'Checking…') : tText('刷新余额与权限', 'Refresh balances and permissions')}
        </button>
      </div>
      {failed && <p role="alert" className="warn">{tText('暂时无法读取公开状态，请稍后刷新。若原 Worker 不支持免签查询，请更新该实例的模板。', 'Public status is unavailable. Try refreshing later. If this Worker lacks public status, update its template in place.')}</p>}
      {report && !report.executor && <p className="warn">{tText('执行钱包尚未就绪，请检查 Worker 配置。', 'Executor unavailable. Check the Worker settings.')}</p>}
      {report?.executor && <>
        <AddressWithCopy value={report.executor} full />
        <p className="mut">{report.mode === 'live' ? tText('已开启自动归集', 'Automatic sweeps enabled')
          : report.mode === 'dry' ? tText('仅定时演练', 'Scheduled dry runs only') : tText('已暂停', 'Paused')}</p>
        <ExecutorBalances report={report} testBalance={testBalance} onBalance={updateBalance} disabled={busy} />
        <p className="mut mt-2">{tText(
          '以上信息公开可查，最多缓存 15 秒。使用真实资产前，请核对服务地址并备份执行钱包。',
          'These details are public and cached for up to 15 seconds. Verify the service URL and back up the executor wallet before using real funds.'
        )}</p>
      </>}
    </section>
  );
}
