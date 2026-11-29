'use strict';
// Acceptance test (written by the maintainer, not the implementer). Do not edit.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

test('action.yml is a composite action that runs the CLI from the action path', () => {
  const y = fs.readFileSync(path.join(root, 'action.yml'), 'utf8');
  assert.match(y, /^name:/m);
  assert.match(y, /using:\s*['"]?composite/);
  assert.match(y, /GITHUB_ACTION_PATH/);
  assert.match(y, /bin\/circuit-ci\.js/);
  for (const input of ['processor', 'id', 'spec']) assert.match(y, new RegExp('^\\s{2}' + input + ':', 'm'), input);
});

test('no local paths or secrets in tracked text files', () => {
  const bad = /\/Users\/|PRIVATE KEY|mnemonic|seed phrase/i;
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    if (e.name === '.git' || e.name === 'node_modules') return [];
    const p = path.join(d, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
  const hits = walk(root).filter((p) => /\.(js|json|md|yml|yaml|txt)$/.test(p) && !p.endsWith('accept_action.test.js'))
    .filter((p) => bad.test(fs.readFileSync(p, 'utf8')));
  assert.deepEqual(hits.map((p) => path.relative(root, p)), []);
});

test('no transaction-sending code paths', () => {
  const src = ['src', 'bin'].flatMap((d) => fs.readdirSync(path.join(root, d)).map((f) => path.join(root, d, f)));
  const sending = src.filter((p) => /eth_sendRawTransaction|eth_sendTransaction|signTransaction/.test(fs.readFileSync(p, 'utf8')));
  assert.deepEqual(sending, []);
  const reading = src.filter((p) => /eth_call/.test(fs.readFileSync(p, 'utf8')));
  assert.ok(reading.length >= 1, 'control: read path must exist');
});
