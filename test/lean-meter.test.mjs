import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeFunctionData, parseAbi } from 'viem';
import { calldataGas, isLeanCalldataCycle, leanQuote } from '../src/portable/collect-kit/lean-meter.js';

const abi = parseAbi(['function collectLean(address,address,bytes32[],uint256,uint256,uint256)']);
const treasury = '0x' + '11'.repeat(20);
const token = '0x' + '22'.repeat(20);
const paths = ['0x' + 'ab'.repeat(32)];
const deadline = 1_800_000_180n;
const gasPrice = 50_000_000n;
const cap = 774_144n * gasPrice;
const quote = gas => leanQuote({ gas, gasPrice, cap, bufferX10: 12 });

function payload(advance, minOut = advance * 9950n / 10000n) {
  return encodeFunctionData({
    abi, functionName: 'collectLean', args: [treasury, token, paths, advance, minOut, deadline],
  });
}

function sample(low, high) {
  const measured = (basis, gas) => {
    const advance = quote(basis);
    return { advance, gas, data: payload(advance), extra: 0n };
  };
  return [measured(low, high), measured(high, low)];
}

test('calldata charges four gas for each zero byte and sixteen for every other byte', () => {
  assert.equal(calldataGas('0x'), 0n);
  assert.equal(calldataGas('0x00000000'), 16n);
  assert.equal(calldataGas('0xA00000fF01'), 56n);
  assert.equal(calldataGas('0x' + 'f0'.repeat(2048)), 32_768n);
  for (const raw of [null, '', '00', '0x0', '0xgg', '0x00 00']) assert.throws(() => calldataGas(raw));
});

test('merchant quotes use 1x, while the official bid rounds extra fee units and the safety factor up before capping', () => {
  const base = { gas: 200_001n, gasPrice: 3n, cap: 10_000_000n };
  assert.equal(leanQuote(base), 600_003n);
  assert.equal(leanQuote({ ...base, bufferX10: 12 }), 720_004n);
  assert.equal(leanQuote({ ...base, extra: 1n }), 600_006n);
  assert.equal(leanQuote({ ...base, extra: 3n }), 600_006n);
  assert.equal(leanQuote({ ...base, extra: 4n, unitPriceWei: 7n, bufferX10: 12n }), 1_680_026n);
  assert.equal(leanQuote({ ...base, cap: 599_999n }), 599_999n);
  assert.equal(leanQuote({ ...base, gas: 10n ** 30n, cap: 10n ** 40n }), 3n * 10n ** 30n);
  for (const change of [{ gas: -1n }, { gasPrice: 0n }, { cap: -1n }, { unitPriceWei: 0n },
    { extra: -1n }, { bufferX10: 0 }, { bufferX10: 1.1 }]) {
    assert.throws(() => leanQuote({ ...base, ...change }), /invalid_lean_quote/);
  }
});

test('BSC USDC 12 and 36 gas regressions select the high advance and high budget only in the matching direction', () => {
  for (const [low, high, advanceDelta] of [[440_548n, 440_560n, 0n], [419_804n, 419_840n, 12n]]) {
    const [previous, current] = sample(low, high);
    assert.equal(calldataGas(payload(previous.advance, 0n)) - calldataGas(payload(current.advance, 0n)), advanceDelta);
    assert.equal(calldataGas(previous.data) - calldataGas(current.data), high - low);
    assert.equal(isLeanCalldataCycle(undefined, current, quote), false);
    assert.equal(isLeanCalldataCycle(current, previous, quote), false);
    assert.equal(isLeanCalldataCycle(previous, current, quote), true);
    assert.equal(previous.gas, high);
    assert.equal(current.gas, low);
    assert.equal(current.advance, high * 60_000_000n);
    assert.equal(current.data, payload(quote(previous.gas)));
    assert.equal(isLeanCalldataCycle({ ...previous, extra: 1n }, current, quote), false);
    assert.equal(isLeanCalldataCycle({ ...previous, advance: previous.advance - 1n }, current, quote), false);
    assert.equal(isLeanCalldataCycle(previous, { ...current, advance: current.advance + 1n }, quote), false);
    assert.equal(isLeanCalldataCycle(previous, { ...current, data: previous.data }, quote), false);
  }
});

test('similar gas differences without the matching encoded byte costs never qualify', () => {
  for (const [low, high] of [[440_548n, 440_573n], [440_548n, 440_584n], [440_548n, 440_548n]]) {
    const [previous, current] = sample(low, high);
    assert.equal(isLeanCalldataCycle(previous, current, quote), false);
  }
});
