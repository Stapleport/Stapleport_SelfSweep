// Node 22+, offline. A normalized project-funded BSC USDT test, no wallet identifiers.
import assert from 'node:assert/strict';

const units = 10n ** 18n;
function decimal(n) {
  return (n / units) + '.' + String(n % units).padStart(18, '0');
}
function reconcile({ due, paid, treasury, deductions, paymentGas, sweepGas }) {
  // BNB belongs to a separate ledger. Never subtract it from a USDT amount.
  for (const n of [due, paid, treasury, ...deductions, paymentGas, sweepGas]) {
    assert.ok(typeof n === 'bigint' && n >= 0n, 'nonnegative base units required');
  }
  assert.ok(due > 0n);
  const difference = deductions.reduce((sum, n) => sum + n, 0n);
  assert.equal(treasury + difference, paid, 'unexplained token movement');
  return { covered: paid >= due, treasury: decimal(treasury), difference: decimal(difference),
    paymentBNB: decimal(paymentGas), sweepBNB: decimal(sweepGas) };
}
const example = { due: units, paid: units, treasury: 989749614066254363n,
  deductions: [10250385933745637n], paymentGas: 2580150000000n, sweepGas: 16356350000000n };
const result = reconcile(example);
assert.equal(result.covered, true);
assert.equal(result.treasury, '0.989749614066254363');
assert.equal(result.difference, '0.010250385933745637');
assert.equal(reconcile({ ...example, due: 2n * units }).covered, false);
assert.throws(() => reconcile({ ...example, paid: 2n * units }), /unexplained/);
assert.throws(() => reconcile({ ...example, treasury: example.treasury - 1n }), /unexplained/);
assert.throws(() => reconcile({ ...example, paid: Number(units) }), /base units/);
console.table(result);
