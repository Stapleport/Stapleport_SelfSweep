import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { standalone, TreasuryAction, useDefaultChainId, useLanguage, useSignMessage } from './consoleEnvironment.jsx';
import { zeroAddress } from 'viem';
import { tText } from './consoleEnvironment.jsx';
import { AddressWithCopy } from './consoleEnvironment.jsx';
import { ConfirmDialog } from './consoleEnvironment.jsx';
import { consoleNetworks } from '../src/consoleProtocol.js';
import { deviceFor, readPublicReport, requestV2 } from './consoleV2Client.js';
import { registrationSnapshot, rememberGrant } from './browserRegistration.js';
import { cleanPlan, scopeKey } from '../src/sweepProtocol.js';
import ExecutorBackup from './ExecutorBackup.jsx';
import PublicExecutor, { ExecutorBalances } from './PublicExecutor.jsx';
import SweepTrial from './SweepTrial.jsx';
import SweepScopeEditor, { assetName, manualIds, networkName, newForm, planIssue } from './SweepScopeEditor.jsx';
import './sweep-console.css';

function runLabel(status) {
  const labels = {
    waiting_channels: tText('等待登记通道', 'Waiting for channels'),
    no_orders: tText('尚无已登记的通道', 'No channels registered yet'),
    below_threshold: tText('合计余额未达到门槛', 'Combined balance below threshold'),
    dry_run: tText('演练通过，未发交易', 'Dry run passed. No transaction sent.'),
    auth_denied: tText('等待国库授权', 'Waiting for treasury permission'),
    gas_reserve: tText('等待补充 Gas', 'Waiting for gas funds'),
    gas_price_cap: tText('Gas 单价超出上限', 'Gas price above cap'),
    unprofitable: tText('预计归集金额不足以覆盖费用', 'Estimated proceeds below fees'),
    pending_tx: tText('等待交易确认', 'Awaiting transaction confirmation'),
    sweep_confirmed: tText('归集交易已确认', 'Sweep transaction confirmed'),
    sweep_failed: tText('归集交易失败，请核对回执', 'Sweep failed. Check the receipt.'),
    sweep_unconfirmed: tText('归集交易尚未确认', 'Sweep transaction unconfirmed'),
    sweep_empty: tText('未检测到归集金额，请核对回执', 'No swept amount detected. Check the receipt.'),
    sweep_review: tText('归集结果待复核，请核对链上回执', 'Review the sweep and check the on-chain receipt.'),
    submission_unknown: tText('无法确认交易是否已提交，请核对链上记录', 'Submission unknown. Check the on-chain record.'),
    swept: tText('交易已提交，请核对链上回执', 'Submitted. Check the on-chain receipt.'),
    daily_limit: tText('本链已达今日笔数上限', 'Daily transaction limit reached on this network'),
    fee_cap: tText('预计网络费超过单笔上限', 'Estimated fee exceeds the transaction cap'),
    interval: tText('等待下一次归集间隔', 'Waiting for the next interval'),
    delayed: tText('等待下次重试', 'Waiting to retry'),
    rpc_failed: tText('暂时无法读取链上数据', 'Network data temporarily unavailable'),
    nonce_mismatch: tText('执行钱包有其他交易，请核对后等待重试', 'Check other executor transactions and wait for a retry'),
    simulate_revert: tText('交易模拟失败，未发交易', 'Simulation failed. No transaction sent.'),
    implementation_unverified: tText('未能确认本链归集入口', 'Unable to verify this network’s sweep contract'),
    insufficient_gas: tText('等待补充 Gas', 'Waiting for gas funds'),
    error: tText('执行失败，请查看执行端日志', 'Run failed. Check executor logs.'),
  };
  return Object.hasOwn(labels, status) ? labels[status] : status;
}

function Executor({ report, disabled, run, scopes, testBalance, onBalance }) {
  if (report.walletSource === 'locked') return (
    <p role="alert" className="small warn">{tText(
      '管理地址已变更。原执行钱包已锁定，请在 Cloudflare 恢复创建钱包时的 ADMIN_ADDRESS，重新部署后刷新。',
      'The manager changed. To unlock the executor, restore the original ADMIN_ADDRESS in Cloudflare, redeploy and refresh.'
    )}</p>
  );
  const { executor, keyState } = report;
  const outdated = !report.policy && report.networks[0]?.chainId !== scopes[0].chainId;
  const trialOnly = scopes.every(scope => scope.chainId === 78756) && report.networks.every(row => row.chainId === 78756);
  const backup = run && <ExecutorBackup report={report} disabled={disabled} run={run} />;
  const guidance = {
    missing: tText('请先设置独立执行钱包。', 'Set up a separate executor wallet.'),
    invalid: tText('执行钱包配置无效。', 'Invalid executor setup.'),
    manager: tText('执行钱包不能与管理钱包相同。', 'The executor must differ from the manager wallet.'),
  };
  return (
    <div className="cmp-sweep-item small">
      <strong>{tText('执行钱包', 'Executor wallet')} </strong>
      {executor && <AddressWithCopy key={executor} value={executor} full />}
      {keyState !== 'ready' ? (
        <>
          <p className="warn">{guidance[keyState]}</p>
          <p>{tText(
            '在 Cloudflare 合并版或执行端 Worker 的「设置 → 变量和机密」中添加 SWEEP_PRIVATE_KEY 机密，重新部署后刷新。',
            'In Cloudflare, open Settings → Variables and Secrets on the combined or executor Worker. Add the SWEEP_PRIVATE_KEY secret, redeploy, then refresh.'
          )}</p>
          <p className="mut">{tText('勿使用管理钱包或国库私钥。请勿在本页或查询端输入私钥。', 'Keep manager and treasury keys separate. Never enter a key here or on the read-only Worker.')}</p>
        </>
      ) : (
        <>
          {outdated && <p className="mut mt-2">{tText(
            '首个归集范围的链已更换，请刷新该链的 Gas 余额。',
            'The first network changed. Refresh its gas balance.'
          )}</p>}
          <ExecutorBalances report={report} disabled={disabled} testBalance={testBalance} onBalance={onBalance} />
          {backup && trialOnly && report.walletSource === 'generated' ? (
            <details className="mt-2">
              <summary>{tText('执行钱包备份（测试可跳过）', 'Executor backup (optional for testing)')}</summary>
              {backup}
            </details>
          ) : backup}
          <TreasuryAction />
        </>
      )}
    </div>
  );
}

function LimitsSummary({ plan }) {
  return (
    <span className="small">
      {tText('轮流检查间隔', 'Rotation interval')} {plan.intervalMinutes} min · {tText('每链每日最多', 'Daily limit per chain')} {plan.dailyLimit} {tText('笔', 'tx')}
      <br />{tText('单笔上限', 'Per transaction')} {plan.maxFee} {tText('个本链原生币', 'native coins')} · {tText('Gas 单价上限', 'Gas price cap')} {plan.maxGasGwei} Gwei
    </span>
  );
}

function Results({ report, otherDevice }) {
  const { policy } = report;
  return (
    <div className="cmp-sweep-results stack">
      <div className="small mut">
        <strong>{tText('已保存的归集范围', 'Saved sweep scopes')} · {policy.scopes.length}</strong>
        <div>{tText('国库', 'Treasury')} <AddressWithCopy value={policy.treasury} full /></div>
        <div>{!policy.device && !report.deviceHash ? tText('已关闭新单自动登记', 'Automatic registration off')
          : report.mode === 'paused' ? tText('新单自动登记已暂停', 'Automatic registration paused')
            : !policy.device ? tText('已开启新单自动登记', 'Automatic registration on')
            : report.storageUnavailable ? tText('本次未保存登记权限', 'Registration access was not saved')
            : otherDevice ? tText('已授权其他网站或浏览器登记新单', 'Another site or browser is authorized to register orders')
              : tText('本网站的当前浏览器可登记匹配的新单', 'This browser can register matching orders on this site')}</div>
        <LimitsSummary plan={policy} />
      </div>
      {policy.scopes.map(scope => {
        const key = scopeKey(scope);
        const last = report.last[key];
        const count = report.counts[key] ?? 0;
        return (
          <div key={key} className="cmp-sweep-item small">
            <strong>{networkName(scope.chainId)} · {assetName(scope)}</strong>
            <div className="mut">
              {tText('门槛', 'Threshold')} {scope.threshold} · {tText('自动登记', 'Registered')} {count} · {tText('手工通道', 'Manual')} {report.manualCounts?.[key] ?? manualIds(scope.orders).length}
            </div>
            {!count && !report.manualCounts?.[key] && !scope.orders && <div>{tText('等待登记第一个通道', 'Waiting for the first channel')}</div>}
            {last ? (
              <>
                <div>{tText('最近运行', 'Last run')} · {new Date(last.at).toLocaleString()}</div>
                <div>{runLabel(last.status)}</div>
                {last.tx && <AddressWithCopy key={last.tx} value={last.tx} full />}
              </>
            ) : <span className="mut">{tText('暂无运行记录', 'No runs yet')}</span>}
            {(scope.token !== zeroAddress || scope.orders) && (
              <details className="small mt-2">
                <summary>{scope.orders ? tText('查看币种与手工通道', 'View asset and manual channels') : tText('查看代币地址', 'View token address')}</summary>
                {scope.token !== zeroAddress && <AddressWithCopy value={scope.token} full />}
                <div className="mono">{scope.orders}</div>
              </details>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Review({ action, form, report, otherDevice, publicReport }) {
  const removed = report.policy?.scopes.filter(scope => !form.scopes.some(next => scopeKey(next) === scopeKey(scope)));
  return (
    <span className="cmp-sweep-review stack small" tabIndex={0}>
      <strong className="warn">{action === 'enable'
        ? tText('满足条件后，执行钱包会自动支付 Gas 并发出归集交易。', 'When checks pass, the executor will pay gas and send sweep transactions automatically.')
        : tText('保存后仅定时演练，停止自动实发。', 'Save and schedule dry runs only. Live sweeps will stop.')}</strong>
      <span>{tText('执行钱包', 'Executor')} · <span className="mono">{report.executor}</span><br />
        {tText('固定国库', 'Fixed treasury')} · <span className="mono">{form.treasury}</span></span>
      <span>{!form.automatic ? tText('关闭新单自动登记', 'Disable automatic registration')
        : form.replaceDevice ? tText('改由当前网站和浏览器登记，撤销原授权', 'Authorize this site and browser and revoke previous access')
          : otherDevice ? tText('保留原网站和浏览器的登记权限', 'Keep the previous site and browser authorized')
            : tText('授权当前网站和浏览器登记范围内的新单', 'Authorize this site and browser to register matching new orders')}</span>
      {standalone && form.automatic && (!otherDevice || form.replaceDevice) && (
        <span>{tText(
          '本页可登记通道和发测试款。Collect 官网创建的新单不会自动同步。',
          'You can register channels and send test deposits here. New orders from the Collect website will not sync automatically.'
        )}</span>
      )}
      {report.policy?.device && (!form.automatic || form.replaceDevice) && (
        <span>{tText('同一范围内已登记的通道仍会被扫描。', 'Previously registered channels in retained scopes will still be checked.')}</span>
      )}
      {publicReport && <span>{tText(
        '保存后，任何人都可查看国库、归集规则、通道数量和交易回执。手工通道编号和登记公钥仍需签名查看。',
        'After saving, anyone can view the treasury, sweep rules, channel counts and transaction receipts. Manual channel IDs and the registration public key still require a signature.'
      )}</span>}
      <LimitsSummary plan={form} />
      {removed?.map(scope => (
        <span key={scopeKey(scope)} className="warn">{tText('停止扫描', 'Stop checking')} · {networkName(scope.chainId)} · {assetName(scope)}</span>
      ))}
      {form.scopes.map(scope => (
        <span className="cmp-sweep-item" key={scopeKey(scope)}>
          <strong>{networkName(scope.chainId)} · {assetName(scope)}</strong>
          {scope.token !== zeroAddress && assetName(scope) !== scope.token && <span className="mono u-block">{scope.token}</span>}
          <br />{tText('门槛', 'Threshold')} {scope.threshold} · {tText('手工通道', 'Manual channels')} {manualIds(scope.orders).length}
          <span className="mono u-block">{manualIds(scope.orders).join(', ')}</span>
        </span>
      ))}
    </span>
  );
}

async function preparePlan(form, report, base, address) {
  let device = '';
  if (form.automatic) {
    device = (!form.replaceDevice && report.policy?.device) || await deviceFor(base, address).catch(() => '');
    if (!device) throw Error(tText('无法授权此浏览器，请在高级设置中关闭自动登记并手填通道。', 'Cannot authorize this browser. Turn off automatic registration in Advanced settings and enter channels manually.'));
  }
  try {
    return cleanPlan({ ...form, device, intervalMinutes: Number(form.intervalMinutes), dailyLimit: Number(form.dailyLimit) });
  } catch {
    throw Error(tText('请核对范围、通道和限额。所有范围合计最多 24 KiB。', 'Check scopes, channel IDs and limits. Combined scopes must fit within 24 KiB.'));
  }
}

export default function SweepConsoleV2({ address, base, draft, Registration, publicReport, walletControls }) {
  useLanguage();
  const defaultChainId = useDefaultChainId();
  const { signMessageAsync } = useSignMessage() ?? {};
  const request = useRef(null);
  const [snapshot, setSnapshot] = useState(null);
  const [testRead, setTestRead] = useState(null);
  const networks = snapshot?.networks;
  const updateTestBalance = useCallback(wei => setTestRead({ networks, wei }), [networks]);
  const testBalance = testRead && testRead.networks === networks ? testRead.wei : null;
  const report = testBalance == null ? snapshot : {
    ...snapshot,
    networks: networks.map(row => row.chainId === 78756 ? { ...row, gasWei: testBalance } : row),
  };
  const [otherDevice, setOtherDevice] = useState(false);
  const [form, setForm] = useState(null);
  const [editing, setEditing] = useState(false);
  const [review, setReview] = useState('');
  const [pending, setPending] = useState('');
  const busy = !!pending;
  const [error, setError] = useState('');
  const [preparationError, setPreparationError] = useState('');
  useLayoutEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);
  const saved = report?.policy;
  const live = report?.mode === 'live';
  const paused = report?.mode === 'paused';
  const ready = report?.keyState === 'ready' && report?.executor;
  const chainId = draft?.chainId ?? (Object.hasOwn(consoleNetworks, defaultChainId) ? defaultChainId : 78756);
  const editable = address && ready && !report.restricted;
  const issue = editable && form && planIssue(form, report.executor, report.counts);
  const blocked = busy || !!review || !editable || !!issue || !!error;

  useEffect(() => {
    if (publicReport) run('refresh');
  }, [publicReport]);

  async function run(action, password) {
    const reading = action === 'refresh';
    const changing = action === 'enable' || action === 'rehearse';
    if (request.current || (reading ? !publicReport : !address) ||
      (changing && (review !== action || !editable || issue || error))) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setReview('');
    setPending(action);
    setError('');
    setPreparationError('');
    let requested = false;
    try {
      const policy = changing ? await preparePlan(form, report, base, address) : undefined;
      if (signal.aborted) return;
      requested = true;
      const selectedChain = form?.scopes[0].chainId ?? chainId;
      const result = reading ? await readPublicReport({ base, address, signal, chainId: selectedChain, previous: snapshot }) : await requestV2({
        base, address, signMessageAsync, action, signal, password, version: report?.version, executor: report?.executor,
        chainId: selectedChain, policy,
      });
      if (signal.aborted) return;
      if (action === 'createBackup' || action === 'downloadBackup') {
        setSnapshot({ ...snapshot, hasBackup: true, backup: result.backup });
        return;
      }
      const remote = result.policy?.device;
      const local = remote && address && await deviceFor(base, address, false);
      if (signal.aborted) return;
      setOtherDevice(!!remote && remote !== local);
      if (reading && remote && local === remote && result.mode !== 'paused') {
        const grant = JSON.parse(registrationSnapshot());
        result.storageUnavailable = grant?.version !== result.version || grant.device !== remote || grant.stale;
      }
      if (result.version !== report?.version || !!result.restricted !== !!report?.restricted) {
        setForm(newForm(result.policy, draft, address ?? '', chainId));
        setEditing(!!address && !result.restricted && (!result.policy || result.mode !== 'live' || ((reading || action === 'status') && !!draft)));
      }
      setSnapshot(result);
    } catch (failure) {
      if (!signal.aborted) {
        if (requested) setError(failure.message || tText('无法确认结果，请刷新。', 'Result unknown. Refresh to check.'));
        else setPreparationError(failure.message);
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (!signal.aborted) setPending('');
    }
  }

  return (
    <div className="cmp-sweep stack">
      {!report && !publicReport && <PublicExecutor base={base} />}
      <div className="row wrap spread">
        {walletControls}
        {!standalone && address && <div className="small">
          <span className="mut">{tText('当前钱包', 'Connected wallet')} </span>
          <span className="mono">{address}</span>
          <div className="mut mono">{base}</div>
        </div>}
        <div className="row wrap cmp-sweep-refresh">
          {publicReport && report && <span className="small mut">{tText('公开状态最多缓存 15 秒。', 'Public status is cached for up to 15 seconds.')}</span>}
          {publicReport ? <button type="button" className="btn" disabled={busy || !!review} onClick={() => run('refresh')}>
            {pending === 'refresh' ? tText('查询中…', 'Checking…') : tText('刷新执行器状态', 'Refresh executor status')}
          </button> : address && <button type="button" className="btn" disabled={busy || !!review} onClick={() => run('status')}>
            {report ? tText('签名重新读取旧版私密配置', 'Sign to reload private legacy settings') : tText('签名打开旧版管理', 'Sign to open legacy management')}
          </button>}
        </div>
      </div>
      {!publicReport && <p className="small mut">{tText(
        '旧版管理包含私密通道和登记信息。更新原 Worker 后可免签查看归集规则和运行结果。',
        'Legacy management includes private channel and registration details. Update the existing Worker to view sweep rules and results without signing.'
      )}</p>}
      {busy && pending !== 'refresh' && <p className="small mut" role="status">{tText('请核对钱包消息，等待服务响应…', 'Review the wallet message and wait for a response…')}</p>}
      {error && <p role="alert" className="small warn">{error} {report && tText('下方为上次结果，请重新核对后再保存。', 'Previous data shown. Check the latest settings before saving.')}</p>}
      {report && (
        <>
          <div className="cmp-sweep-columns stack">
            <div className="cmp-sweep-wallet stack">
              <Executor report={report} scopes={form.scopes} disabled={busy || !!review || !!error} run={address ? run : null}
                testBalance={testBalance} onBalance={updateTestBalance} />
            </div>
            <div className="cmp-sweep-plan stack">
              <div className="row wrap spread">
                <strong role="status">{tText('自动归集', 'Automatic sweeps')} · {!saved ? tText('尚未设置', 'Not set up') : paused ? tText('已暂停', 'Paused')
                  : live ? tText('已开启', 'Enabled') : tText('仅定时演练', 'Scheduled dry runs only')}</strong>
                <div className="row wrap">
                  {address && report.restricted && <button className="btn" type="button" disabled={busy} onClick={() => run('status')}>
                    {tText('签名查看私密通道与登记信息', 'Sign to view private channel and registration details')}
                  </button>}
                  {!editing && editable && <button className="btn" type="button" disabled={busy} onClick={() => setEditing(true)}>{tText('调整归集设置', 'Edit sweep settings')}</button>}
                  {address && !paused && <button className="btn warn" type="button" disabled={busy || !!review} onClick={() => run('pause')}>{tText('暂停归集', 'Pause sweeps')}</button>}
                </div>
              </div>
              {saved && <p className="small mut">{paused
                ? tText('暂停不会撤回已发交易，请继续核对回执。', 'Pausing does not cancel submitted transactions. Check pending receipts.')
                : tText('每轮检查一个范围。关闭页面后服务仍运行，请以链上回执为准。', 'Each run checks one scope. Sweeps continue after you close this page. Verify on-chain receipts.')}</p>}
              {report.storageUnavailable && <div role="alert" className="small warn">{tText(
                '本浏览器未保存最新登记权限，请检查存储空间。',
                'This browser could not save the latest registration access. Check your storage.'
              )} <button className="btn" type="button" disabled={busy || !!review} onClick={() => {
                if (rememberGrant(base, address, snapshot)) setSnapshot({ ...snapshot, storageUnavailable: false });
              }}>{tText('重新保存到本机', 'Save on this device again')}</button></div>}
              {saved && !editing && <Results report={report} otherDevice={otherDevice} />}
              {editing && editable && (
                <>
                  <SweepScopeEditor form={form} report={report} draft={draft} otherDevice={otherDevice}
                    onChange={next => { setForm(next); setPreparationError(''); }} disabled={busy || !!review}
                    onRehearse={() => setReview('rehearse')} blocked={blocked} />
                  {preparationError && <p role="alert" className="small warn">{preparationError}</p>}
                  <p className="small mut">{issue || tText(
                    '零余额也可开启。余额达到门槛、Gas 充足且授权有效后，执行钱包才会尝试发交易。',
                    'You can enable sweeps with zero balance. The executor waits for the threshold, gas funds and permission before attempting a transaction.'
                  )}</p>
                  <div className="row wrap">
                    <button type="button" className="btn primary" disabled={blocked} onClick={() => setReview('enable')}>
                      {live ? tText('确认更改并继续归集', 'Review changes and continue') : tText('开启自动归集', 'Enable automatic sweeps')}
                    </button>
                    {saved && <button type="button" className="btn" disabled={busy || !!review} onClick={() => {
                      setForm(newForm(saved, draft, address, chainId));
                      setPreparationError('');
                      setEditing(false);
                    }}>{tText('取消编辑', 'Cancel editing')}</button>}
                  </div>
                  <ConfirmDialog open={!!review} danger={review === 'enable'} busy={busy}
                    title={review === 'enable' ? tText('确认自动归集设置', 'Confirm automatic sweeps') : tText('确认仅演练', 'Confirm dry runs only')}
                    body={<Review action={review} form={form} report={report} otherDevice={otherDevice} publicReport={publicReport} />}
                    confirmText={tText('确认并签名', 'Confirm and sign')} onCancel={() => setReview('')} onConfirm={() => run(review)} />
                </>
              )}
            </div>
          </div>
          {live && !editing && saved?.device && !otherDevice && !report.storageUnavailable && !error &&
            <>
              {Registration && <Registration key={report.version} report={report} disabled={busy} />}
              {saved.scopes.some(scope => scope.chainId === 78756 && scope.token === zeroAddress) &&
                <SweepTrial key={report.version} report={report} base={base} disabled={busy} />}
            </>}
          {saved && editing && <Results report={report} otherDevice={otherDevice} />}
        </>
      )}
    </div>
  );
}
