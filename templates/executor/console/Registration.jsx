import { useLayoutEffect, useRef, useState } from 'react';
import { orderToPath } from '@stapleport/collect-kit';
import { tText } from './consoleEnvironment.jsx';
import { registerChannel, registrationSnapshot } from './browserRegistration.js';
import { assetName, networkName } from './SweepScopeEditor.jsx';

export default function Registration({ report, disabled }) {
  const { treasury, scopes } = report.policy;
  const [index, setIndex] = useState(0);
  const [value, setValue] = useState('');
  const [state, setState] = useState('');
  const request = useRef(null);
  useLayoutEffect(() => () => request.current?.abort(), []);
  const busy = state === 'pending';
  const channel = value.trim();
  const valid = channel && value.length <= 4096 && !/[,，\p{Cc}\p{Cf}]/u.test(value) && !/^<SET_ME>(-|$)/.test(channel);
  const messages = {
    pending: tText('正在登记…', 'Registering…'),
    registered: tText('已登记。刷新执行器状态可查看最新数量。', 'Registered. Refresh executor status to see the latest count.'),
    full: tText('已达到登记上限。', 'Registration limit reached.'),
    failed: tText('无法确认登记结果。请刷新并核对登记权限。', 'Registration unconfirmed. Refresh and check registration access.'),
  };

  async function register() {
    if (!valid || disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState('pending');
    try {
      const grant = JSON.parse(registrationSnapshot());
      if (grant?.version !== report.version || grant.mode !== 'live' || grant.stale || grant.device !== report.policy.device) throw Error('stale');
      const { chainId, token } = scopes[index];
      const status = await registerChannel({ chainId, treasury, token, path: orderToPath(channel), signal: controller.signal });
      if (!controller.signal.aborted) setState(status === 'registered' || status === 'full' ? status : 'failed');
    } catch {
      if (!controller.signal.aborted) setState('failed');
    } finally {
      request.current = null;
    }
  }

  return (
    <details className="cmp-sweep-item small">
      <summary>{tText('登记已有收款通道', 'Register an existing payment channel')}</summary>
      <p className="mut mt-2">{tText(
        '请核对固定国库并填写完整通道标识。登记后将按当前规则自动归集。请勿填写私钥或助记词。',
        'Check the pinned treasury and enter the full channel ID. Current sweep rules will apply. Never enter a private key or seed phrase.'
      )}</p>
      <div className="mono">{treasury}</div>
      <div className="cmp-sweep-fields mt-2">
        <label className="field">
          <span>{tText('归集范围', 'Sweep scope')}</span>
          <select value={index} disabled={busy || disabled} onChange={e => { setIndex(Number(e.target.value)); setState(''); }}>
            {scopes.map((scope, i) => <option key={i} value={i}>{networkName(scope.chainId)} · {assetName(scope)}</option>)}
          </select>
        </label>
        <label className="field">
          <span>{tText('通道标识', 'Channel ID')}</span>
          <input value={value} disabled={busy || disabled} autoComplete="off" autoCapitalize="none" spellCheck={false}
            placeholder="shop-000001" onChange={e => { setValue(e.target.value); setState(''); }} />
        </label>
      </div>
      <div className="row wrap mt-2">
        <button type="button" className="btn" disabled={busy || disabled || !valid || state === 'registered'} onClick={register}>
          {tText('确认登记', 'Register channel')}
        </button>
        <span role="status">{state ? messages[state] : value && !valid && tText('请填写单个通道标识，最多 4096 字符。', 'Enter one channel ID of up to 4,096 characters.')}</span>
      </div>
    </details>
  );
}
