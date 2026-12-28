import { createContext, useContext } from 'react';
import { createBits } from './bits.jsx';
import { createConfirmDialog } from './ConfirmDialog.jsx';
import { createEnvFactsBar } from './EnvFactsBar.jsx';
import { createFaucetClient } from './client.js';
import { presets } from './paymentAssets.js';
import { trialCaller } from './workerTrial.js';

export const standalone = true;
export const WalletContext = createContext(null);
export const useAccount = () => useContext(WalletContext);
export const useSignMessage = useAccount;
export const useDefaultChainId = () => 78756;
export const useTrialCaller = () => trialCaller;
export const useLanguage = () => document.documentElement.lang;
export const tText = (zh, en) => document.documentElement.lang === 'zh-CN' ? zh : en;
export const getPresetTokens = id => presets[id] ?? [];
export const activeServices = () => ({ executor: location.origin });
export const subscribeEnv = () => () => {};
export const faucetClient = createFaucetClient({ baseUrl: import.meta.env.VITE_FAUCET_API_BASE });
export const { AddressWithCopy } = createBits({ tText });
export const EnvFactsBar = createEnvFactsBar();
export const ConfirmDialog = createConfirmDialog({
  useT: () => ({ 取消: tText('取消', 'Cancel'), 确认: tText('确认', 'Confirm') }),
});

export function TreasuryAction() {
  return <p className="mut mt-2">{tText(
    '如果国库限制了归集权限，请用国库钱包在对应链上授权上方的执行钱包。',
    'If the treasury restricts sweeps, use the treasury wallet to authorize the executor above on the relevant network.'
  )}</p>;
}

export function TrialAction() {
  return null;
}
