#!/usr/bin/env node
'use strict';

const { createInterface } = require('node:readline');
const n = require('../src/netlist');
const {
  asHex, isObject, parseTarget, openChain, loadCircuit, describeCircuit,
  checkCircuit, validateSpec, snapshotCircuit, driftCheck,
} = require('../src/circuit-ci');

const PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = { name: 'circuit-ci', version: '1.0.0' };
const objectSchema = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const targetProperties = {
  processor: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' },
  id: { anyOf: [
    { type: 'string', pattern: '^(?:[0-9]+|0[xX][0-9a-fA-F]+)$' },
    { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  ] },
};
const targetRequired = ['processor', 'id'];
const byteString = { type: 'string', pattern: '^0x(?:[0-9a-fA-F]{2})*$' };
const vector = { type: 'string', pattern: '^(?:0[bB][01]+|0[xX][0-9a-fA-F]+)$' };
const rows = { type: 'array', items: objectSchema({ in: vector, out: vector }, ['in', 'out']) };

const tools = [
  {
    name: 'circuit_info',
    description: 'Read circuit metadata, element counts, netlist hash and direct REF targets from X Layer.',
    inputSchema: objectSchema(targetProperties, targetRequired),
    async run(args) {
      const { processor, id } = parseTarget(args.processor, args.id);
      return describeCircuit(await loadCircuit(await openChain(), processor, id));
    },
  },
  {
    name: 'check_circuit',
    description: 'Compare local and on-chain outputs to expected cases or a sequence starting at zero state.',
    inputSchema: {
      ...objectSchema({ ...targetProperties, cases: rows, sequence: rows }, targetRequired),
      anyOf: [{ required: ['cases'] }, { required: ['sequence'] }],
    },
    async run(args) {
      const { processor, id } = parseTarget(args.processor, args.id);
      validateSpec(args);
      const rpc = await openChain();
      return checkCircuit(rpc, await loadCircuit(rpc, processor, id), args);
    },
  },
  {
    name: 'evaluate_netlist',
    description: 'Evaluate a TAP-02 netlist without REF targets offline. Bytes are packed LSB-first.',
    inputSchema: objectSchema({
      netlist: byteString,
      nIn: { type: 'integer', minimum: 0, maximum: 65536 },
      nOut: { type: 'integer', minimum: 1, maximum: 65536 },
      inputs: byteString,
      state: byteString,
    }, ['netlist', 'nIn', 'nOut', 'inputs']),
    run(args) {
      const netlist = parseBytes(args.netlist, 'netlist');
      const inputs = parseBytes(args.inputs, 'inputs');
      const state = args.state === undefined ? new Uint8Array(0) : parseBytes(args.state, 'state');
      const circuit = n.checkWellFormed(netlist, args.nIn, args.nOut);
      const result = n.evaluate(circuit, state, inputs);
      return { outputs: asHex(result.outputs), newState: asHex(result.state) };
    },
  },
  {
    name: 'snapshot_circuit',
    description: 'Record the block, circuit metadata, netlist hashes, beacons and implementations for a circuit and its recursive REF targets.',
    inputSchema: objectSchema(targetProperties, targetRequired),
    async run(args) {
      const { processor, id } = parseTarget(args.processor, args.id);
      return snapshotCircuit(await openChain(), processor, id);
    },
  },
  {
    name: 'drift_check',
    description: 'Compare a snapshot to circuit metadata, netlist hashes, beacons and implementations at the latest X Layer block.',
    inputSchema: objectSchema({ snapshot: { type: 'object' } }, ['snapshot']),
    run(args) {
      return driftCheck(args.snapshot);
    },
  },
];

function parseBytes(value, name) {
  if (typeof value !== 'string' || !value.startsWith('0x')) throw new TypeError(`${name} must be 0x-prefixed hex bytes`);
  return n.bytes(value);
}

const toolResult = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

async function callTool(params) {
  try {
    if (!isObject(params)) throw new TypeError('tools/call params must be an object');
    const tool = tools.find(candidate => candidate.name === params.name);
    if (!tool) throw new Error(`unknown tool ${JSON.stringify(params.name)}`);
    const args = params.arguments;
    if (!isObject(args)) throw new TypeError('tool arguments must be an object');
    for (const key of Object.keys(args)) {
      if (!Object.hasOwn(tool.inputSchema.properties, key)) throw new TypeError(`unexpected argument ${key}`);
    }
    for (const key of tool.inputSchema.required) {
      if (!Object.hasOwn(args, key)) throw new TypeError(`missing argument ${key}`);
    }
    return toolResult(await tool.run(args));
  } catch (error) {
    return { ...toolResult({ error: error.message }), isError: true };
  }
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

async function handleLine(line) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return rpcError(null, -32700, 'Parse error');
  }
  if (!isObject(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string' ||
      (Object.hasOwn(request, 'id') && request.id !== null && !['number', 'string'].includes(typeof request.id))) {
    return rpcError(null, -32600, 'Invalid Request');
  }
  if (!Object.hasOwn(request, 'id') || request.method === 'notifications/initialized') return;
  const { id, method, params } = request;
  let result;
  switch (method) {
    case 'initialize':
      result = { protocolVersion: PROTOCOL_VERSION, serverInfo: SERVER_INFO, capabilities: { tools: {} } };
      break;
    case 'ping':
      result = {};
      break;
    case 'tools/list':
      result = { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
      break;
    case 'tools/call':
      result = await callTool(params);
      break;
    default:
      return rpcError(id, -32601, 'Method not found');
  }
  return { jsonrpc: '2.0', id, result };
}

async function main() {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    const response = await handleLine(line);
    if (response) process.stdout.write(JSON.stringify(response) + '\n');
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
