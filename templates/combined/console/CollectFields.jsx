import { useId } from 'react';
import { tText, useAccount } from './consoleEnvironment.jsx';

export function AddressInput({ className = '', invalid, onChange, ...props }) {
  return (
    <textarea className={'mono collect-address ' + className} rows={2} placeholder="0x…"
      autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
      aria-invalid={invalid} onChange={event => onChange(event.target.value.trim())} {...props} />
  );
}

export function PayoutField({ id, value, onChange, valid, help, disabled, step, label, error }) {
  const uid = useId();
  const inputId = id || uid;
  const { address } = useAccount();
  const current = value.trim();
  const invalid = !!current && !valid;
  return (
    <div className="field collect-payout">
      <div className="wallet-row">
        <label htmlFor={inputId}>{step && <span className="wallet-index">{step}</span>}{label ?? tText('最终收款地址', 'Payout address')}</label>
        {address && (
          <button className="wallet-link" type="button"
            disabled={disabled || (valid && current.toLowerCase() === address.toLowerCase())}
            onClick={() => onChange(address)}>
            {tText('使用当前钱包', 'Use connected wallet')}
          </button>
        )}
      </div>
      {help && <p id={inputId + '-help'} className="mut small">{help}</p>}
      <AddressInput id={inputId} value={value} disabled={disabled} onChange={onChange}
        invalid={invalid} aria-describedby={invalid ? inputId + '-error' : help ? inputId + '-help' : undefined} />
      {invalid && <p className="small bad" role="alert" id={inputId + '-error'}>
        {error ?? tText('请输入有效的非零 EVM 地址。', 'Enter a valid, nonzero EVM address.')}
      </p>}
    </div>
  );
}
