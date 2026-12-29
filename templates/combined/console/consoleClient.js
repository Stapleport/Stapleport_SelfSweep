import { isAddress, zeroAddress } from 'viem';
import { tText } from './consoleEnvironment.jsx';
import { cleanPolicy, command, consoleMessage, consoleNetworks, uuid } from '../src/consoleProtocol.js';

export function failure(code) {
  const messages = {
    publicReport: tText('暂时无法读取执行器状态，请核对服务地址后刷新。', 'Executor status is unavailable. Check the service URL and refresh.'),
    service: tText('请核对 HTTPS 执行地址，并确认已部署合并版或执行端模板。', 'Check the HTTPS executor URL and deploy the combined or executor template.'),
    manager: tText('请在 Cloudflare 设置 ADMIN_ADDRESS 为管理钱包的非零公开地址，然后重新部署。', 'Set ADMIN_ADDRESS to the nonzero public manager address in Cloudflare and redeploy.'),
    password: tText('请使用支持 Web Crypto 的浏览器，并设置至少 12 位的独立备份密码。', 'Use a browser with Web Crypto and a unique backup password of at least 12 characters.'),
    backup: tText('未能取得有效备份。请刷新并核对执行钱包，再签名下载。', 'Could not retrieve a valid backup. Refresh and verify the executor, then sign to download again.'),
    precision: tText('门槛的小数位数超过了该币种的精度。', 'The threshold exceeds the token’s decimal precision.'),
    asset: tText('当前归集模式不支持该币种。', 'This asset is not supported in this sweep mode.'),
    network: tText('无法核对网络或代币精度，请检查链和代币地址。', 'Cannot verify the network or token decimals. Check the chain and token address.'),
    expired: tText('本次签名请求已过期，请重新读取。', 'This request expired. Refresh the console.'),
    denied: tText('请使用部署时绑定的管理钱包签名。', 'Sign with the manager wallet selected at deployment.'),
    changed: tText('配置已变更，请刷新后再操作。', 'Settings changed. Refresh before continuing.'),
    busy: tText('执行器正在处理上一轮，请稍后刷新。', 'The executor is busy. Refresh shortly.'),
    wallet: tText('请核对独立执行钱包。它须与国库和管理地址不同。', 'Check the executor wallet. It must differ from the treasury and manager.'),
    policy: tText('请核对链、国库、通道标识、代币地址和正数门槛。', 'Check the network, treasury, channel IDs, token address and positive threshold.'),
    pause: tText('请先暂停实发再修改规则。', 'Pause live sweeps before editing the rule.'),
    treasury: tText('本次安装已绑定其他国库。如需更换，请先暂停并部署新的服务实例。', 'The treasury is pinned. Pause and deploy a new service instance to change it.'),
    rehearse: tText('请重新核对授权、Gas 和最近一次演练。', 'Check authorization, gas and the latest dry run.'),
    device: tText('无法使用本浏览器的登记密钥，请检查浏览器存储权限。', 'Registration key unavailable. Check browser storage permissions.'),
    sign: tText('未完成管理签名，未提交变更。', 'Manager signature incomplete. No changes submitted.'),
  };
  return Error(messages[code] || tText('无法确认结果，请刷新核对当前运行状态。', 'Result unknown. Refresh to confirm the current mode.'));
}

export async function contact(url, signal, body) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 30000);
  try {
    const response = await fetch(url, {
      signal: controller.signal, redirect: 'error', cache: 'no-store', credentials: 'omit', referrerPolicy: 'strict-origin',
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) return { error: data?.error || (body ? 'unknown' : 'service') };
    return data;
  } catch {
    return { error: body ? 'unknown' : 'service' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

function readReport(report) {
  const { mode, chainId, version, executor, keyState, authorized, gasWei, gasPriceWei, last, canEnable } = report;
  if (!['paused', 'dry', 'live'].includes(mode) || !Number.isSafeInteger(chainId) || !Object.hasOwn(consoleNetworks, chainId) ||
    !uuid(version) || !['missing', 'invalid', 'manager', 'ready'].includes(keyState) ||
    (keyState === 'ready' ? typeof executor !== 'string' || !isAddress(executor) || executor === zeroAddress : executor !== null) ||
    (mode !== 'paused' && (!executor || !report.policy)) || (authorized !== null && typeof authorized !== 'boolean') ||
    typeof canEnable !== 'boolean' || (canEnable && (mode !== 'dry' || last?.status !== 'dry_run' || !authorized)) ||
    ![gasWei, gasPriceWei].every(v => v === null || (typeof v === 'string' && /^\d{1,78}$/.test(v)))) throw failure('service');
  if (last !== null && (!Number.isSafeInteger(last?.at) || typeof last.status !== 'string' ||
    (last.tx !== null && (typeof last.tx !== 'string' || !/^0x[0-9a-f]{64}$/i.test(last.tx))))) throw failure('service');
  let policy = null;
  if (report.policy !== null) {
    try { policy = cleanPolicy(report.policy); } catch { throw failure('service'); }
    if (policy.chainId !== chainId || (mode !== 'paused' && policy.treasury.toLowerCase() === executor.toLowerCase())) {
      throw failure('service');
    }
  }
  return { mode, chainId, version, executor, keyState, authorized, gasWei, gasPriceWei, last, canEnable, policy };
}

export async function consoleRequest({ base, address, signMessageAsync, action, chainId, policy, version, executor, signal }) {
  let origin;
  try { origin = new URL(base).origin; } catch { throw failure('service'); }
  if (!origin.startsWith('https://') || origin !== base) throw failure('service');
  const endpoint = origin + '/api/v1/sweep-admin';
  const challenge = await contact(endpoint, signal);
  if (!challenge.nonce) throw failure(challenge.error || 'service');
  let data;
  try {
    data = command({ nonce: challenge.nonce, action, chainId, policy, version, executor });
  } catch (error) {
    throw failure(error.message);
  }
  signal?.throwIfAborted();
  let signature;
  try {
    signature = await signMessageAsync({ account: address, message: consoleMessage(origin, data) });
  } catch {
    throw failure('sign');
  }
  const result = await contact(endpoint, signal, { data, signature });
  if (result.error) throw failure(result.error);
  return readReport(result);
}
