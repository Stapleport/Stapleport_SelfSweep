export function formatAmountDisplay(minimal, decimals) {
  if (minimal == null || String(minimal).trim() === '') return null;
  let value;
  try {
    value = BigInt(String(minimal));
  } catch {
    return null;
  }
  if (value < 0n) return null;
  if (value === 0n) return '0';
  const dp = Number(decimals);
  if (!Number.isInteger(dp) || dp < 0 || dp > 36) return null;
  const digits = value.toString().padStart(dp + 1, '0');
  let first = 0;
  while (digits[first] === '0') first += 1;
  const keep = first + 5;
  let kept;
  let drop;
  if (keep >= digits.length) {
    kept = BigInt(digits);
    drop = 0;
  } else {
    kept = BigInt(digits.slice(0, keep));
    if (digits[keep] >= '5') kept += 1n;
    drop = digits.length - keep;
  }
  return scaledText(kept, drop - dp);
}

function scaledText(value, exponent) {
  if (exponent >= 0) return (value * 10n ** BigInt(exponent)).toString();
  const scale = -exponent;
  const digits = value.toString().padStart(scale + 1, '0');
  const split = digits.length - scale;
  const whole = digits.slice(0, split);
  const frac = digits.slice(split).replace(/0+$/, '');
  return frac === '' ? whole : `${whole}.${frac}`;
}
