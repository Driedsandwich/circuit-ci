'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const offline = process.env.CIRCUIT_CI_OFFLINE === '1';
const cli = path.join(__dirname, '..', 'bin', 'circuit-ci.js');
const FULL_ADDER = '0xca6fa40e0b548aba9132f3f5050ee4c4c5eb7340';

test('--help prints the usage and exits 0; a missing command still exits 2', () => {
  for (const flag of ['--help', '-h']) {
    const run = spawnSync(process.execPath, [cli, flag], { encoding: 'utf8' });
    assert.equal(run.status, 0);
    assert.match(run.stdout, /^Usage:/);
  }
  assert.equal(spawnSync(process.execPath, [cli], { encoding: 'utf8' }).status, 2);
});

test('check emits GitHub annotations only inside GitHub Actions', offline ? { skip: 'CIRCUIT_CI_OFFLINE=1: network chain comparison disabled' } : {}, () => {
  // The spec is built here, not read from examples/, so editing the example cannot change this test.
  const cases = Array.from({ length: 8 }, (_, x) => {
    const ones = (x & 1) + ((x >> 1) & 1) + ((x >> 2) & 1);
    return { in: `0b${x.toString(2).padStart(3, '0')}`, out: `0b${(((ones >= 2) << 1) | (ones & 1)).toString(2).padStart(2, '0')}` };
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'circuit-ci-'));
  const good = path.join(dir, 'good.json');
  const file = path.join(dir, 'wrong.json');
  fs.writeFileSync(good, JSON.stringify({ cases }));
  fs.writeFileSync(file, JSON.stringify({ cases: cases.map(c => (c.in === '0b111' ? { in: c.in, out: '0b01' } : c)) }));
  const env = { ...process.env, GITHUB_ACTIONS: 'true' };
  const run = spawnSync(process.execPath, [cli, 'check', FULL_ADDER, '1', '--spec', file], { env, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^::error title=circuit-ci check 0xca6fa40e0b548aba9132f3f5050ee4c4c5eb7340#1::FAIL input=0b111 expected=0b01 local=0b11 onchain=0b11$/m);
  assert.match(run.stdout, /7\/8 cases passed/);
  const plain = spawnSync(process.execPath, [cli, 'check', FULL_ADDER, '1', '--spec', file], { env: { ...process.env, GITHUB_ACTIONS: '' }, encoding: 'utf8' });
  assert.equal(plain.status, 1);
  assert.doesNotMatch(plain.stdout, /::error/);
  const pass = spawnSync(process.execPath, [cli, 'check', FULL_ADDER, '1', '--spec', good], { env, encoding: 'utf8' });
  assert.equal(pass.status, 0);
  assert.doesNotMatch(pass.stdout, /::error/);
});
