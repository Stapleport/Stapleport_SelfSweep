import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

function sandbox(t, label = 'normal') {
  const root = mkdtempSync(join(tmpdir(), 'selfsweep-sync-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'packages', 'selfsweep');
  const script = join(project, 'scripts', 'sync-registry.mjs');
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(new URL('../scripts/sync-registry.mjs', import.meta.url), script);

  const fixture = JSON.parse(readFileSync(new URL(`./fixtures/sync-${label}.json`, import.meta.url), 'utf8'));
  const input = join(root, 'custom-deployment.json');
  const target = join(root, 'test-registry.json');
  writeFileSync(input, JSON.stringify(fixture.all));
  writeFileSync(target, JSON.stringify(fixture.base));
  const read = () => readFileSync(target, 'utf8');
  function run(env = {}, args = []) {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd: project,
      encoding: 'utf8',
      env: { SELF_SWEEP_REGISTRY: target, ...env },
    });
    if (result.error) throw result.error;
    return result;
  }
  return { root, fixture, input, target, read, run };
}

test('sync-registry: explicit HARDHAT_ALL_JSON updates archived and default chains once, using the lean ABI', (t) => {
  const { fixture, input, read, run } = sandbox(t);
  const env = { HARDHAT_ALL_JSON: input };
  const first = run(env);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /chains=1,56,8453,31337,31339,31341,42161,78753,78756 /);
  assert.match(first.stdout, /ABI source: collectLean\/LeanCollect\/logicOf ABI taken from all\.json chain 56 Imputations bucket/);
  const updated = read();
  const registry = JSON.parse(updated);
  assert.equal(registry.chains['31337'].Imputations, fixture.all['31337'].Imputations.address);
  assert.equal(registry.chains['78756'].Imputations.toLowerCase(), '0xc8e7104416d30bd58782d373ec59b4d4066fc8f1');
  assert.equal(registry.chains['78756'].meta.rpc, 'https://rpc-test.stapleport.com');
  assert.equal(registry.chains['78753'].Imputations.toLowerCase(), '0x37ebcdf8a0ce6ff4352dfa624d5a089d07e66b5d');
  assert.equal(registry.chains['78753'].meta.rpc, 'https://rpc.stapleport.com');
  assert.deepEqual(registry.contracts.Imputations.abi, fixture.all['56'].Imputations.abi);
  for (const name of ['collectLean', 'LeanCollect', 'logicOf']) {
    assert.ok(registry.contracts.Imputations.abi.some((x) => x.name === name), `ABI missing ${name}`);
  }
  const second = run(env);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /changed: 0/);
  assert.match(second.stdout, /\(no changes\)/);
  assert.equal(read(), updated);
});

test('sync-registry: local deployment fallback excludes unarchived 31337 and yields to explicit input', (t) => {
  const { root, fixture, input, target, read, run } = sandbox(t);
  const fallback = join(root, 'Stapleport_hardhat', 'deployments', 'all.json');
  mkdirSync(dirname(fallback), { recursive: true });
  copyFileSync(input, fallback);
  fixture.base.chains = { '1': {} };
  writeFileSync(target, JSON.stringify(fixture.base));
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(Object.keys(JSON.parse(read()).chains), ['1', '56', '8453', '31339', '31341', '42161', '78753', '78756']);
  const before = read();
  const invalid = run({ HARDHAT_ALL_JSON: join(root, 'missing.json') });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /HARDHAT_ALL_JSON/);
  assert.equal(read(), before);
});

test('sync-registry: standalone checkout gives a setup hint without changing the registry', (t) => {
  const { read, run } = sandbox(t);
  const before = read();
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Set HARDHAT_ALL_JSON/);
  assert.doesNotMatch(result.stderr, /ENOENT|Stapleport_hardhat/);
  assert.equal(read(), before);
});

test('sync-registry: --from accepts a registry snapshot without a deployment export', (t) => {
  const { root, fixture, read, run } = sandbox(t);
  const snapshot = join(root, 'snapshot.json');
  fixture.base.chains['31337'].Imputations = fixture.all['31337'].Imputations.address;
  writeFileSync(snapshot, JSON.stringify(fixture.base));
  const result = run({}, ['--from', snapshot]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(read()), fixture.base);
});

for (const [label, expected] of [
  ['missing-bucket', /archived chain 1 is missing from all\.json/],
  ['missing-address', /Imputations address missing in all\.json for chain\(s\) 56/],
]) {
  test(`sync-registry: ${label} leaves the registry untouched`, (t) => {
    const { input, read, run } = sandbox(t, label);
    const before = read();
    const result = run({ HARDHAT_ALL_JSON: input, SELF_SWEEP_SYNC_CHAINS: '1,56' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
    assert.equal(read(), before);
  });
}
