const NATIVE_ADDRESS = '0x0000000000000000000000000000000000000000';
const NATIVE_SENTINELS = new Set(['', '0x0', 'native', NATIVE_ADDRESS.toLowerCase()]);

export function isNativeToken({ native, token } = {}) {
  if (native === true) return true;
  return NATIVE_SENTINELS.has(String(token ?? '').trim().toLowerCase());
}

function positiveAmount(amountMinimal) {
  const amount = String(amountMinimal ?? '').trim();
  if (!/^\d+$/.test(amount)) return null;
  try {
    return BigInt(amount) > 0n ? amount : null;
  } catch {
    return null;
  }
}

export function eip681Uri({ address, chainId, token, amountMinimal, native } = {}) {
  const wallet = String(address ?? '').trim();
  if (!wallet) return '';
  const id = String(chainId ?? '').trim();
  const at = /^\d+$/.test(id) ? `@${id}` : '';
  const amount = positiveAmount(amountMinimal);
  if (isNativeToken({ native, token })) {
    return `ethereum:${wallet}${at}${amount ? `?value=${amount}` : ''}`;
  }
  const contract = String(token).trim();
  return `ethereum:${contract}${at}/transfer?address=${wallet}&uint256=${amount ?? '0'}`;
}
