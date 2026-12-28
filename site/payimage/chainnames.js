const CHAIN_NAMES = Object.freeze({
  1: Object.freeze({ en: 'Ethereum', zh: '以太坊' }),
  10: Object.freeze({ en: 'OP Mainnet', zh: 'OP 主网' }),
  56: Object.freeze({ en: 'BNB Smart Chain', zh: 'BNB 智能链' }),
  137: Object.freeze({ en: 'Polygon', zh: 'Polygon' }),
  146: Object.freeze({ en: 'Sonic', zh: 'Sonic' }),
  204: Object.freeze({ en: 'opBNB', zh: 'opBNB' }),
  321: Object.freeze({ en: 'KCC', zh: 'KCC 公链' }),
  324: Object.freeze({ en: 'zkSync Era', zh: 'zkSync Era' }),
  8453: Object.freeze({ en: 'Base', zh: 'Base' }),
  42161: Object.freeze({ en: 'Arbitrum One', zh: 'Arbitrum One' }),
  43114: Object.freeze({ en: 'Avalanche C-Chain', zh: 'Avalanche C 链' }),
});

export const CHAIN_IDS = Object.freeze(Object.keys(CHAIN_NAMES).map(Number));

export function chainName(input = {}) {
  const raw = String(input.chainId ?? '').trim();
  const id = Number(raw);
  const entry = raw && Number.isFinite(id) ? CHAIN_NAMES[id] : undefined;
  if (entry) return input.lang === 'zh' ? entry.zh : entry.en;
  const fallback = String(input.fallback ?? '').trim();
  if (fallback) return fallback;
  return raw && Number.isFinite(id) ? `Chain ${id}` : 'Chain';
}
