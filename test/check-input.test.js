'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const processor = '0x' + '12'.repeat(20);

/**
 * @param {string} entry
 * @param {string[]} args
 * @param {{missing?: boolean, input?: string}} [options]
 */
function run(entry, args, { missing = false, input } = {}) {
  // A two-input circuit whose output copies its first input, or a missing record.
  const script = `
    const word = value => value.toString(16).padStart(64, '0');
    const bytes = hex => '0x' + word(32) + word(hex.length / 2) + hex.padEnd(64, '0');
    globalThis.fetch = async (_, { body }) => {
      const { method, params } = JSON.parse(body);
      const data = params[0]?.data;
      let result;
      if (method === 'eth_chainId') result = '0xc4';
      else if (method === 'eth_blockNumber') result = '0x2a';
      else if (method === 'eth_getStorageAt') result = '0x' + word(0);
      else if (data?.startsWith('0x084d60f1')) {
        result = '0x' + (${missing} ? [0, 0, 0, 0] : [2, 1, 0, 2]).map(word).join('');
      } else if (data?.startsWith('0x3fc4be56')) {
        result = bytes(${missing} ? '' : '0000000200000200000004000004');
      } else if (data?.startsWith('0x934d06ea')) {
        const args = data.slice(10);
        const inputByte = parseInt(args.slice(3 * 64, 3 * 64 + 2), 16);
        result = bytes(inputByte & 1 ? '01' : '00');
      } else throw new Error('Unexpected fixture call: ' + method);
      return { ok: true, json: async () => ({ result }) };
    };
    require(process.argv[1]);
  `;
  return spawnSync(process.execPath, ['-e', script, path.join(__dirname, '..', 'bin', entry), ...args],
    { encoding: 'utf8', timeout: 10000, input });
}

function temporaryFile(t, name, contents) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'circuit-ci-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, name);
  fs.writeFileSync(file, contents);
  return file;
}

test('rejects a check with no test rows in CLI and MCP', t => {
  const file = temporaryFile(t, 'spec.json', JSON.stringify({ cases: [] }));
  const check = run('circuit-ci.js', ['check', processor, '1', '--spec', file]);
  assert.equal(check.status, 2, check.stdout + check.stderr);
  assert.match(check.stderr, /at least one test row/);
  assert.doesNotMatch(check.stdout, /passed/);

  const request = { jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'check_circuit', arguments: { processor, id: 1, sequence: [] } } };
  const mcp = run('circuit-ci-mcp.js', [], { input: JSON.stringify(request) + '\n' });
  assert.equal(mcp.status, 0, mcp.stderr);
  assert.equal(JSON.parse(mcp.stdout).result.isError, true, mcp.stdout);
});

test('a truth expression can reverse its copy without changing the tested inputs', t => {
  const file = temporaryFile(t, 'spec.json', JSON.stringify({ truth: '[i.reverse()[0]]' }));
  const check = run('circuit-ci.js', ['check', processor, '1', '--spec', file]);
  assert.equal(check.status, 1, check.stdout + check.stderr);
  assert.match(check.stdout, /^2\/4 cases passed$/m);
  assert.match(check.stderr, /FAIL input=0b01 expected=0b0 local=0b1 onchain=0b1/);
});

test('snapshot keeps the previous file when the circuit record is missing', t => {
  const previous = 'previous snapshot\n';
  const file = temporaryFile(t, 'snapshot.json', previous);
  const snapshot = run('circuit-ci.js', ['snapshot', processor, '1', '--out', file], { missing: true });
  assert.equal(snapshot.status, 2, snapshot.stdout + snapshot.stderr);
  assert.match(snapshot.stderr, /missing or invalid circuit record/);
  assert.equal(fs.readFileSync(file, 'utf8'), previous);
});
