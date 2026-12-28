import { isAddress, zeroAddress } from 'viem';
import { tText } from './consoleEnvironment.jsx';
import { assetByAddress } from './paymentAssets.js';
import { getPresetTokens } from './consoleEnvironment.jsx';
import { AddressInput, PayoutField } from './CollectFields.jsx';
import { AddressWithCopy } from './consoleEnvironment.jsx';
import { consoleNetworks } from '../src/consoleProtocol.js';
import { DEFAULTS, MAX_CHANNELS, MAX_SCOPES, scopeKey } from '../src/sweepProtocol.js';

export const networkName = id => consoleNetworks[id].name + ' · ' + id;
export const manualIds = orders => [...new Set(orders.trim() ? orders.split(',').map(id => id.trim()) : [])];
const emptyScope = chainId => ({ chainId, token: zeroAddress, threshold: '0.01', orders: '' });
const fromDraft = ({ chainId, token, threshold, orders }) => ({ chainId, token, threshold, orders });
const same = (a, b) => a.toLowerCase() === b?.toLowerCase();

export function assetName({ chainId, token }) {
  return token === zeroAddress ? consoleNetworks[chainId].gas : assetByAddress(chainId, token)?.symbol ?? token;
}

export function newForm(policy, draft, address, chainId) {
  const initial = policy ?? {
    ...DEFAULTS, treasury: draft?.treasury ?? address,
    scopes: [draft ? fromDraft(draft) : emptyScope(chainId)],
  };
  return { ...initial, automatic: policy ? !!policy.device : true, replaceDevice: false };
}

function ordersIssue(orders, hasOtherChannels) {
  const ids = manualIds(orders);
  if (!hasOtherChannels && !ids.length) return tText('未登记通道的范围需要手填通道，或开启自动登记。', 'For scopes without registered channels, enter a channel or enable automatic registration.');
  if (orders.length > 4096 || ids.length > MAX_CHANNELS || /[\p{Cc}\p{Cf}]/u.test(orders) || ids.some(id => !id || id === '<SET_ME>' || id.startsWith('<SET_ME>-'))) {
    return tText('请核对通道数量、长度和分隔符，勿换行或使用占位符。', 'Check channel count, length and separators. Avoid line breaks and placeholders.');
  }
}

export function planIssue(form, executor, counts) {
  if (!isAddress(form.treasury) || form.treasury === zeroAddress || same(form.treasury, executor)) {
    return tText('国库须为有效的非零地址，且与执行钱包不同。', 'Use a valid, nonzero treasury address different from the executor.');
  }
  const keys = new Set();
  for (const scope of form.scopes) {
    if (!isAddress(scope.token)) return tText('请选择币种或输入有效的合约地址。', 'Select an asset or enter a valid token contract.');
    if (keys.has(scopeKey(scope))) return tText('链和币种重复。请在同一范围内添加通道。', 'Duplicate network and asset. Add the channels to one scope.');
    keys.add(scopeKey(scope));
    const issue = ordersIssue(scope.orders, form.automatic || counts[scopeKey(scope)] > 0);
    if (issue) return issue;
    if (!/^\d{1,30}(\.\d{1,18})?$/.test(scope.threshold) || Number(scope.threshold) <= 0) {
      return tText('门槛须为正数，整数最多 30 位，小数最多 18 位。', 'Enter a positive threshold with up to 30 whole and 18 decimal digits.');
    }
  }
  const { intervalMinutes, dailyLimit, maxGasGwei, maxFee } = form;
  if (!/^\d+$/.test(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 1440 || intervalMinutes % 5) {
    return tText('检查间隔须为 5–1440 分钟，且为 5 的倍数。', 'Use 5–1,440 minutes in steps of 5.');
  }
  if (!/^\d+$/.test(dailyLimit) || dailyLimit < 1 || dailyLimit > 288) return tText('每日上限须为 1–288 的整数。', 'Use a daily limit of 1–288 whole transactions.');
  if (!/^\d+(\.\d{1,9})?$/.test(maxGasGwei) || Number(maxGasGwei) <= 0 || Number(maxGasGwei) > 10000) {
    return tText('Gas 单价上限须大于 0，最多 10000 Gwei，限 9 位小数。', 'Set a positive gas price cap up to 10,000 Gwei with at most 9 decimal places.');
  }
  if (!/^(0\.\d{1,18}|1(?:\.0{1,18})?)$/.test(maxFee) || Number(maxFee) <= 0) {
    return tText('单笔费用上限须大于 0，最多 1 个原生币，限 18 位小数。', 'Set a positive fee cap up to 1 native coin with at most 18 decimal places.');
  }
}

function DraftChannel({ draft, form, onChange }) {
  const { scopes } = form;
  const match = scopes.find(scope => scopeKey(scope) === scopeKey(draft));
  const ids = manualIds(match?.orders ?? '');
  const merged = [...new Set([...ids, ...manualIds(draft.orders)])].join(',');
  const notice = !same(draft.treasury, form.treasury)
    ? tText('国库不同，无法添加此收款单。', 'This request uses a different treasury.')
    : match && merged === ids.join(',')
      ? tText('已列入手工通道。', 'Already in the manual list.')
      : !match && scopes.length >= MAX_SCOPES
        ? tText('已达范围数量上限。', 'Scope limit reached.')
        : ordersIssue(merged, false);

  function addDraft() {
    onChange({ scopes: match
      ? scopes.map(scope => scope === match ? { ...scope, orders: merged } : scope)
      : [...scopes, fromDraft(draft)] });
  }
  return (
    <div className="small row wrap spread">
      <div>
        <strong>{tText('来自收款单', 'Payment request')}</strong> · {networkName(draft.chainId)} · {assetName(draft)}
        <div className="mono">{draft.orders}</div>
      </div>
      {notice ? <span className="mut">{notice}</span> : (
        <button type="button" className="btn small-btn" onClick={addDraft}>
          {tText('将此通道加入表单', 'Add this channel to the form')}
        </button>
      )}
    </div>
  );
}

function AssetFields({ scope, onChange }) {
  const { chainId, token } = scope;
  const presets = getPresetTokens(chainId).filter(row => row.address !== zeroAddress);
  const selected = token === zeroAddress ? token : assetByAddress(chainId, token)?.address ?? 'custom';
  return (
    <>
      <div className="cmp-sweep-fields">
        <label className="field">
          <span>{tText('收款链', 'Network')}</span>
          <select value={chainId} onChange={event => onChange(emptyScope(Number(event.target.value)))}>
            {Object.keys(consoleNetworks).map(id => <option key={id} value={id}>{networkName(id)}</option>)}
          </select>
        </label>
        <label className="field">
          <span>{tText('币种', 'Asset')}</span>
          <select value={selected} onChange={event => onChange({ token: event.target.value === 'custom' ? '' : event.target.value })}>
            <option value={zeroAddress}>{consoleNetworks[chainId].gas} · {tText('原生币', 'Native')}</option>
            {presets.map(row => <option key={row.address} value={row.address}>{row.symbol}</option>)}
            <option value="custom">{tText('手填代币合约地址', 'Enter token contract')}</option>
          </select>
        </label>
      </div>
      {selected === 'custom' && (
        <label className="field">
          <span>{tText('代币合约地址', 'Token contract')}</span>
          <AddressInput value={token} invalid={!!token && !isAddress(token)} onChange={token => onChange({ token })} />
        </label>
      )}
    </>
  );
}

function Limits({ form, onChange }) {
  const fields = [
    ['intervalMinutes', tText('检查间隔（分钟）', 'Interval (minutes)'), 'numeric'],
    ['dailyLimit', tText('每链每日笔数上限', 'Daily transactions per chain'), 'numeric'],
    ['maxGasGwei', tText('Gas 单价上限（Gwei）', 'Gas price cap (Gwei)'), 'decimal'],
    ['maxFee', tText('单笔费用上限（本链原生币）', 'Fee cap per transaction (native coin)'), 'decimal'],
  ];
  return (
    <>
      <div className="cmp-sweep-fields">
        {fields.map(([name, label, mode]) => (
          <label className="field" key={name}>
            <span>{label}</span>
            <input className="mono" inputMode={mode} value={form[name]} onChange={event => onChange({ [name]: event.target.value.trim() })} />
          </label>
        ))}
      </div>
      <p className="small mut">{tText('间隔为 5 的倍数，每轮检查一个范围，最多发一笔。', 'Use multiples of 5 minutes. Each run checks one scope and sends at most one transaction.')}</p>
    </>
  );
}

export default function SweepScopeEditor({ form, report, draft, otherDevice, disabled, onChange, onRehearse, blocked }) {
  const { scopes, treasury, automatic } = form;
  const update = changes => onChange({ ...form, ...changes });
  const updateScope = (index, changes) => update({ scopes: scopes.map((scope, i) => i === index ? { ...scope, ...changes } : scope) });
  const addScope = () => update({ scopes: [...scopes, emptyScope(scopes.at(-1).chainId)] });
  const validTreasury = isAddress(treasury) && treasury !== zeroAddress && !same(treasury, report.executor);

  return (
    <fieldset className="cmp-sweep-editor stack" disabled={disabled}>
      {report.policy ? (
        <div className="small">
          <span className="mut">{tText('固定国库', 'Fixed treasury')} </span>
          <AddressWithCopy value={treasury} full />
        </div>
      ) : <PayoutField value={treasury} onChange={treasury => update({ treasury })} valid={validTreasury} disabled={disabled}
        label={tText('国库地址（首次保存后固定）', 'Treasury address (fixed on first save)')}
        error={tText('请输入非零地址，不能与执行钱包相同。', 'Use a nonzero address different from the executor.')} />}
      {draft && <DraftChannel form={form} draft={draft} onChange={update} />}
      {scopes.map((scope, index) => (
        <div className="cmp-sweep-item" key={index}>
          {scopes.length > 1 && (
            <div className="row wrap spread small">
              <strong>{tText('归集范围', 'Scope')} {index + 1}</strong>
              <button type="button" className="wallet-link" onClick={() => update({ scopes: scopes.filter((_, i) => i !== index) })}>
                {tText('移除范围', 'Remove scope')}
              </button>
            </div>
          )}
          <AssetFields scope={scope} onChange={changes => updateScope(index, changes)} />
          <div className="small mut">
            {tText('门槛', 'Threshold')} {scope.threshold || '—'} {assetName(scope)} · {tText('手工通道', 'Manual channels')} {manualIds(scope.orders).length}
          </div>
        </div>
      ))}
      <div className="row wrap spread">
        <button className="btn small-btn" type="button" disabled={scopes.length >= MAX_SCOPES} onClick={addScope}>
          {tText('＋ 添加链或币种', '+ Add network or asset')} · {scopes.length}/{MAX_SCOPES}
        </button>
        <span className="small mut">{automatic ? tText('仅授权网站和浏览器可登记匹配的新单', 'Only the authorized site and browser can register matching orders') : tText('新单需手工登记', 'Register new orders manually')}</span>
      </div>
      {automatic && otherDevice && (
        <div className="small">
          <p className="warn">{tText('当前由其他网站或浏览器登记新单。替换后，原授权失效。', 'Another site or browser registers orders. Replacing it revokes its access.')}</p>
          <label className="cmp-sweep-check">
            <input type="checkbox" checked={form.replaceDevice} onChange={event => update({ replaceDevice: event.target.checked })} />
            {tText('改用当前网站和浏览器', 'Switch to this site and browser')}
          </label>
        </div>
      )}
      <details className="small">
        <summary>{tText('高级设置 · 通道、门槛、预算与演练', 'Advanced settings · Channels, limits and dry runs')}</summary>
        <div className="stack mt-3">
          <label className="cmp-sweep-check">
            <input type="checkbox" checked={automatic} onChange={event => update({ automatic: event.target.checked, replaceDevice: false })} />
            {tText('允许授权网站和浏览器自动登记范围内的新单', 'Allow the authorized site and browser to register matching orders')}
          </label>
          <p className="mut">{tText('每个范围最多自动登记 200 个通道，另可手填 200 个。每笔按余额最高的 10 个通道合计判断门槛。', 'Each scope allows 200 automatic and 200 manual channels. Each sweep checks the combined balance of up to 10 channels with the highest balances.')}</p>
          <p className="mut">{tText('关闭自动登记或更换设备后，同一范围内已登记的通道仍会被扫描。', 'After you disable registration or switch devices, the executor still checks existing channels in the same scopes.')}</p>
          {scopes.map((scope, index) => (
            <div key={index} className="cmp-sweep-item">
              <strong>{index + 1} · {networkName(scope.chainId)} · {assetName(scope)}</strong>
              <label className="field">
                <span>{tText('完整通道标识（英文逗号分隔，最多 4096 字符）', 'Full channel IDs (comma-separated, up to 4,096 characters)')}</span>
                <textarea className="mono" rows={2} value={scope.orders} autoCapitalize="none" autoComplete="off" autoCorrect="off"
                  spellCheck={false} placeholder="shop-000001,shop-000002" onChange={event => updateScope(index, { orders: event.target.value })} />
              </label>
              <label className="field">
                <span>{tText('归集门槛（所选币种）', 'Sweep threshold (selected asset)')}</span>
                <input className="mono" inputMode="decimal" value={scope.threshold} onChange={event => updateScope(index, { threshold: event.target.value.trim() })} />
              </label>
            </div>
          ))}
          <Limits form={form} onChange={update} />
          <div>
            <button type="button" className="btn" disabled={blocked} onClick={onRehearse}>
              {tText('仅保存并演练', 'Save for dry runs only')}
            </button>
          </div>
        </div>
      </details>
    </fieldset>
  );
}
