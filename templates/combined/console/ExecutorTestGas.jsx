import { useLayoutEffect, useRef, useState } from 'react';
import { formatEther } from 'viem';
import { tText } from './consoleEnvironment.jsx';
import { AddressWithCopy } from './consoleEnvironment.jsx';
import { claimTestUsdsp, readTestBalance } from './testUsdsp.js';

const pending = new Set();

export default function ExecutorTestGas({ executor, disabled, network, balance, onBalance }) {
  const wei = network?.gasWei ?? balance;
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState(null);
  const request = useRef(null);
  const balanceListener = useRef(onBalance);
  useLayoutEffect(() => { balanceListener.current = onBalance; }, [onBalance]);
  useLayoutEffect(() => () => request.current?.abort(), []);

  async function refresh() {
    if (disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setChecking(true);
    setFailed(false);
    try {
      const value = await readTestBalance(executor, controller.signal);
      if (!controller.signal.aborted) onBalance(value);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setChecking(false);
    }
  }

  async function claim() {
    const target = executor.toLowerCase();
    if (disabled || locked || wei !== '0' || request.current || pending.has(target)) return;
    const controller = new AbortController();
    request.current = controller;
    pending.add(target);
    setFailed(false);
    setResult({ state: 'pending' });
    try {
      const next = await claimTestUsdsp(target, controller.signal).catch(() => ({ state: 'unavailable' }));
      if (controller.signal.aborted) return;
      setResult(next);
      if (next.state === 'funded') onBalance(next.balance);
      if (next.state !== 'sent') return;
      setChecking(true);
      for (let attempt = 0; attempt < 5; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 3000));
        if (controller.signal.aborted) return;
        const update = balanceListener.current;
        const value = await readTestBalance(target, controller.signal).catch(() => null);
        if (controller.signal.aborted) return;
        if (update !== balanceListener.current) continue;
        setFailed(value === null);
        if (value !== null) {
          update(value);
          if (value !== '0') break;
        }
      }
    } finally {
      pending.delete(target);
      if (!controller.signal.aborted) setChecking(false);
      request.current = null;
    }
  }

  const messages = {
    pending: tText('正在为执行钱包领取测试 Gas…', 'Requesting test gas for the executor…'),
    sent: tText('水龙头已提交交易，请以余额和链上回执为准。', 'Faucet transaction submitted. Check the balance and transaction receipt.'),
    funded: tText('执行钱包已有余额，未重复领取。', 'The executor already has funds. No claim was made.'),
    unavailable: tText('暂时无法领取。请稍后再试，或手动补充测试 Gas。', 'Faucet unavailable. Try later or fund the executor manually.'),
    rejected: tText('领取被拒绝，请检查领取间隔和额度。', 'Claim rejected. Check the cooldown and limits.'),
    unknown: tText('发放结果未知。请先核对 78756 的交易记录和余额，勿重复领取。', 'Outcome unknown. Check transactions and balance on 78756 before requesting more.'),
  };
  const locked = checking || ['pending', 'sent', 'unknown'].includes(result?.state);
  return (
    <div className="mt-2 small">
      <div className="row wrap">
        <strong>{tText('SP 测试链水龙头', 'SP testnet faucet')} · 78756</strong>
        {!network && wei != null && <span className="mono">{formatEther(BigInt(wei))} USDSP</span>}
        <button type="button" className="btn" disabled={disabled || checking || result?.state === 'pending'} onClick={refresh}>
          {checking ? tText('正在核对余额…', 'Checking balance…') : wei == null
            ? tText('查询测试链余额', 'Check testnet balance') : tText('刷新测试链余额', 'Refresh testnet balance')}
        </button>
        {wei === '0' && <button type="button" className="btn" disabled={disabled || locked} onClick={claim}>
          {tText('给执行钱包领 1 USDSP 测试 Gas', 'Claim 1 USDSP for executor gas')}
        </button>}
      </div>
      <p className="mut">{tText('查询和领取会将执行地址发送给水龙头。测试 Gas 不计入通道收款。', 'Checks and claims send the executor address to the faucet. Test gas does not fund the payment channel.')}</p>
      {failed && <p role="alert" className="warn">{tText('无法核对测试链余额，请稍后刷新。', 'Could not verify the testnet balance. Refresh later.')}</p>}
      {result && <span role="status">{messages[result.state]}</span>}
      {result?.hash && <AddressWithCopy value={result.hash} full />}
    </div>
  );
}
