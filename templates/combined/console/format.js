import { formatUnits } from 'viem';

export function fmtAmount(value, decimals = 18, maxFrac = 6) {
  if (value === null || value === undefined) return '—';
  let s = formatUnits(BigInt(value), decimals);
  const [i, f = ''] = s.split('.');
  const frac = f.slice(0, maxFrac).replace(/0+$/, '');
  return frac ? `${i}.${frac}` : i;
}

export function fmtNative(wei, maxFrac = 6) {
  return fmtAmount(wei, 18, maxFrac);
}

export function shortAddr(addr, head = 8, tail = 6) {
  if (!addr) return '—';
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`;
}

export function fmtTime(ms) {
  if (!ms) return '—';
  return new Date(Number(ms)).toLocaleString();
}
