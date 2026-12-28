import markets from './collect-markets.json' with { type: 'json' };
import additional from './tokens.json' with { type: 'json' };

export const presets = { ...additional };
for (const [id, market] of Object.entries(markets)) {
  const seen = new Set(market.tokens.map(token => token.address.toLowerCase()));
  presets[id] = [...market.tokens, ...(additional[id] ?? []).filter(token => !seen.has(token.address.toLowerCase()))];
}

export function stableDefault(id) {
  return markets[id]?.tokens.find(token => token.symbol === (Number(id) === 56 ? 'USDT' : 'USDC'));
}

export function assetByAddress(id, address) {
  return presets[id]?.find(token => token.address.toLowerCase() === address?.toLowerCase());
}
