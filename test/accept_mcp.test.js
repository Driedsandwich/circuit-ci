'use strict';
// Acceptance test (written by the maintainer, not the implementer). Do not edit.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const MCP = path.join(__dirname, '..', 'bin', 'circuit-ci-mcp.js');
const offline = process.env.CIRCUIT_CI_OFFLINE === '1';

function session(msgs) {
  const r = spawnSync(process.execPath, [MCP], {
    input: msgs.map((m) => JSON.stringify(m)).join('\n') + '\n',
    encoding: 'utf8',
    timeout: 180000,
  });
  const lines = r.stdout.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  return { r, lines };
}
const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'accept', version: '0' } } };
const INITED = { jsonrpc: '2.0', method: 'notifications/initialized' };

test('mcp: initialize advertises tools; tools/list has the five tools with object schemas', () => {
  const { lines } = session([INIT, INITED, { jsonrpc: '2.0', id: 2, method: 'tools/list' }]);
  const init = lines.find((l) => l.id === 1);
  assert.ok(init && init.result && init.result.capabilities && init.result.capabilities.tools, JSON.stringify(init));
  assert.ok(init.result.serverInfo && init.result.serverInfo.name);
  const list = lines.find((l) => l.id === 2);
  const names = list.result.tools.map((t) => t.name);
  for (const n of ['circuit_info', 'check_circuit', 'evaluate_netlist', 'snapshot_circuit', 'drift_check']) assert.ok(names.includes(n), n);
  for (const t of list.result.tools) assert.equal(t.inputSchema && t.inputSchema.type, 'object', t.name);
  // no notification may produce a response
  assert.equal(lines.filter((l) => l.id === undefined).length, 0);
});

test('mcp: evaluate_netlist reproduces the official NAND vector offline', () => {
  const vectors = require('../spec/vectors.json');
  const nand = vectors.valid.find((v) => v.name === 'nand');
  const calls = nand.truthTable.map((row, i) => ({
    jsonrpc: '2.0', id: 10 + i, method: 'tools/call',
    params: { name: 'evaluate_netlist', arguments: { netlist: nand.netlist, nIn: nand.nIn, nOut: nand.nOut, inputs: '0x' + row.inputs } },
  }));
  const { lines } = session([INIT, INITED, ...calls]);
  nand.truthTable.forEach((row, i) => {
    const res = lines.find((l) => l.id === 10 + i);
    assert.ok(res && res.result && !res.result.isError, JSON.stringify(res));
    const payload = JSON.parse(res.result.content[0].text);
    assert.equal(payload.outputs, '0x' + row.outputs, 'row ' + row.inputs);
  });
});

test('mcp: bad arguments return isError, not a crash', () => {
  const { r, lines } = session([INIT, INITED, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'evaluate_netlist', arguments: { netlist: 'zz', nIn: 2, nOut: 1, inputs: '0x00' } } }]);
  const res = lines.find((l) => l.id === 3);
  assert.ok(res, r.stderr);
  assert.ok((res.result && res.result.isError === true) || res.error, JSON.stringify(res));
});

test('mcp: circuit_info reads X Layer', { skip: offline && 'offline' }, () => {
  const { lines } = session([INIT, INITED, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'circuit_info', arguments: { processor: '0x3219771f4934e4b93e06f971fb491b3b472ef089', id: '1' } } }]);
  const res = lines.find((l) => l.id === 4);
  const payload = JSON.parse(res.result.content[0].text);
  assert.equal(payload.nIn, 8);
  assert.equal(payload.nOut, 2);
});
