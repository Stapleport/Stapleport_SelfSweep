const uint = value => typeof value === 'bigint' && value >= 0n;

export function calldataGas(data) {
  if (typeof data !== 'string' || !/^0x(?:[0-9a-f]{2})*$/i.test(data)) throw new TypeError('invalid_calldata');
  let cost = 0n;
  for (let i = 2; i < data.length; i += 2) cost += data.slice(i, i + 2) === '00' ? 4n : 16n;
  return cost;
}

export function leanQuote({ gas, gasPrice, unitPriceWei = gasPrice, extra = 0n, bufferX10 = 10, cap }) {
  if (![gas, gasPrice, unitPriceWei, extra, cap].every(uint) || !gasPrice || !unitPriceWei ||
      !(Number.isSafeInteger(bufferX10) || uint(bufferX10)) || bufferX10 <= 0) {
    throw new RangeError('invalid_lean_quote');
  }
  const feeUnits = (extra + gasPrice - 1n) / gasPrice;
  const wanted = ((gas + feeUnits) * unitPriceWei * BigInt(bufferX10) + 9n) / 10n;
  return wanted < cap ? wanted : cap;
}

export function isLeanCalldataCycle(previous, current, quote) {
  return Boolean(previous && current &&
    previous.advance < current.advance && previous.advance === quote(current.gas) &&
    previous.gas > current.gas && previous.extra === current.extra &&
    previous.gas - current.gas === calldataGas(previous.data) - calldataGas(current.data) &&
    quote(previous.gas) === current.advance);
}
