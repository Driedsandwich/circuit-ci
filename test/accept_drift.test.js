'use strict';
// Acceptance test (written by the maintainer, not the implementer). Do not edit.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const offline = process.env.CIRCUIT_CI_OFFLINE === '1';
const CLI = path.join(__dirname, '..', 'bin', 'circuit-ci.js');
const CPU = '0x3219771f4934e4b93e06f971fb491b3b472ef089';
const ID = '1';

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 180000 });
}

test('drift: fresh snapshot reports no drift (exit 0); one flipped hex digit reports drift (exit 1)', { skip: offline && 'offline' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cci-'));
  const snap = path.join(dir, 'snap.json');
  let r = run(['snapshot', CPU, ID, '--out', snap]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  r = run(['drift', snap]);
  assert.equal(r.status, 0, 'unchanged: ' + r.stdout + r.stderr);
  const txt = fs.readFileSync(snap, 'utf8');
  const m = txt.match(/[0-9a-f]{64}/);
  assert.ok(m, 'snapshot must contain at least one sha256 hex digest');
  const last = m[0].slice(-1);
  const flipped = m[0].slice(0, -1) + (last === '0' ? '1' : '0');
  fs.writeFileSync(snap, txt.replace(m[0], flipped));
  r = run(['drift', snap]);
  assert.equal(r.status, 1, 'mutated snapshot must exit 1: ' + r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /drift/i);
});

test('drift: unreadable snapshot is an error (exit 2), not "no drift"', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cci-'));
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, '{not json');
  const r = run(['drift', bad]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
});

test('check: wrong expected output fails with exit 1; correct expected output passes with exit 0', { skip: offline && 'offline' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cci-'));
  const info = run(['info', CPU, ID, '--json']);
  assert.equal(info.status, 0, info.stdout + info.stderr);
  const j = JSON.parse(info.stdout);
  assert.equal(j.nState, 0);
  const good = path.join(dir, 'good.json');
  const bad = path.join(dir, 'bad.json');
  // ask the tool for the on-chain output of input 0, then assert it back (good) and its complement (bad)
  const probe = run(['eval', CPU, ID, '--input', '0b' + '0'.repeat(j.nIn), '--json']);
  assert.equal(probe.status, 0, probe.stdout + probe.stderr);
  const out = JSON.parse(probe.stdout).onchain;
  assert.match(out, /^0b[01]+$/);
  const flippedOut = '0b' + out.slice(2).split('').map((c, i) => (i === out.length - 3 ? (c === '0' ? '1' : '0') : c)).join('');
  fs.writeFileSync(good, JSON.stringify({ cases: [{ in: '0b' + '0'.repeat(j.nIn), out }] }));
  fs.writeFileSync(bad, JSON.stringify({ cases: [{ in: '0b' + '0'.repeat(j.nIn), out: flippedOut }] }));
  let r = run(['check', CPU, ID, '--spec', good]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  r = run(['check', CPU, ID, '--spec', bad]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
});
