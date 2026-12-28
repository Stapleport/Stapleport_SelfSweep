import { useEffect, useRef, useState } from 'react';
import { tText } from './consoleEnvironment.jsx';

function CreateBackup({ disabled, run }) {
  const first = useRef(null);
  const repeat = useRef(null);
  const [issue, setIssue] = useState('');
  function submit(event) {
    event.preventDefault();
    if (disabled) return;
    const password = first.current.value;
    if (password.trim().length < 12) return setIssue('length');
    if (password !== repeat.current.value) return setIssue('match');
    first.current.value = '';
    repeat.current.value = '';
    setIssue('');
    run('createBackup', password);
  }
  return (
    <form className="stack small" onSubmit={submit} onChange={() => setIssue('')}>
      <strong>{tText('首次导出执行钱包', 'First executor wallet backup')}</strong>
      <p>{tText(
        '你的 Worker 已自动生成上方执行钱包。仅在 SP 测试链 78756 试用时可跳过备份。使用真实资产前请先导出加密备份。导出不会改变归集状态。',
        'Your Worker generated the executor wallet above. You can skip this backup only for a trial on SP testnet 78756. Export an encrypted backup before using real funds. Exporting leaves your sweep settings unchanged.'
      )}</p>
      <p>{tText(
        '设置独立密码，用它和下载的加密文件可离线恢复私钥。密码无法找回，请与文件分开保管。请勿输入钱包密码、私钥或助记词。',
        'Choose a unique password to recover the private key offline with the encrypted file. Keep it separately. It cannot be reset. Never enter your wallet password, private key or seed phrase.'
      )}</p>
      <p className="mut">{tText(
        '请先核对上方服务地址。浏览器只把派生的备份加密密钥发给该 Worker，密码留在本机。备份密码仅保护文件，请限制 Cloudflare 存储和部署权限。',
        'Check the Worker URL above. The browser sends the derived encryption key to that Worker and keeps the password local. The password only protects the file. Restrict Cloudflare storage and deployment access.'
      )}</p>
      <div className="cmp-sweep-fields">
        <label className="field">
          <span>{tText('备份密码（至少 12 位）', 'Backup password (12+ characters)')}</span>
          <input ref={first} type="password" autoComplete="new-password" required disabled={disabled} />
        </label>
        <label className="field">
          <span>{tText('再次输入备份密码', 'Confirm backup password')}</span>
          <input ref={repeat} type="password" autoComplete="new-password" required disabled={disabled} />
        </label>
      </div>
      {issue && <p role="alert" className="warn">{issue === 'match'
        ? tText('两次输入的密码不一致。', 'Passwords do not match.')
        : tText('备份密码至少 12 位，首尾空格不计。', 'Use at least 12 characters excluding leading and trailing spaces.')}</p>}
      <div className="row wrap">
        <button type="submit" className="btn primary" disabled={disabled}>
          {tText('签名导出加密备份', 'Sign to export encrypted backup')}
        </button>
      </div>
    </form>
  );
}

function DownloadBackup({ backup, disabled, run }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!backup) return;
    const file = new Blob([JSON.stringify(backup)], { type: 'application/json' });
    const link = URL.createObjectURL(file);
    setUrl(link);
    return () => URL.revokeObjectURL(link);
  }, [backup]);
  return (
    <div className="small stack">
      <p>{tText(
        '私钥由你的 Worker 随机生成。使用真实资产前请先保存加密备份。用支持 V3 Keystore 的钱包离线导入文件并输入原备份密码，即可恢复私钥。',
        'Your Worker generated a random private key. Save the encrypted backup before using real funds. To recover the key offline, import the file into a V3 Keystore wallet with the original backup password.'
      )}</p>
      <div className="row wrap">
        {backup && url ? (
          <a className="btn primary" href={url} download={'executor-' + backup.address + '.json'}>
            {tText('保存加密备份（JSON）', 'Save encrypted backup (JSON)')}
          </a>
        ) : (
          <button type="button" className="btn" disabled={disabled || !!backup} onClick={() => run('downloadBackup')}>
            {tText('签名获取加密备份', 'Sign to retrieve encrypted backup')}
          </button>
        )}
      </div>
      <p className="mut">{tText(
        '可再次签名下载同一份备份。密码无法找回，删除服务前请离线核对恢复地址。',
        'Sign again to retrieve the same file. The password cannot be reset. Verify the restored address offline before deleting the service.'
      )}</p>
    </div>
  );
}

export default function ExecutorBackup({ report, disabled, run }) {
  if (report.walletSource === 'generated') {
    if (!report.hasBackup) return <CreateBackup key={report.executor} disabled={disabled} run={run} />;
    return <DownloadBackup key={report.executor} backup={report.backup} disabled={disabled} run={run} />;
  }
  if (report.walletSource === 'external' && report.executor) {
    return <p className="small mut">{tText('手动配置的执行私钥需自行备份，控制台无法导出。', 'Back up your manually configured key yourself. The console cannot export it.')}</p>;
  }
  return null;
}
