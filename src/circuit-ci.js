'use strict';

const { createHash } = require('node:crypto');
const n = require('./netlist');
const { XLayerClient } = require('./xlayer');

const CHAIN_ID = 196;
const INFO_FIELDS = ['nIn', 'nOut', 'nState', 'gateCount'];
const IMPLEMENTATION_FIELDS = ['beacon', 'implementation'];
const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;
const asHex = bytes => `0x${Buffer.from(bytes).toString('hex')}`;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const circuitKey = (processor, id) => `${processor.toLowerCase()}:${id}`;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function parseTarget(processor, id) {
  if (typeof processor !== 'string' || !/^0x[0-9a-f]{40}$/i.test(processor) || !processor.startsWith('0x')) {
    throw new TypeError('processor must be a 0x-prefixed address');
  }
  if (!(typeof id === 'string' && /^(?:[0-9]+|0x[0-9a-f]+)$/i.test(id)) &&
      !(typeof id === 'number' && Number.isSafeInteger(id) && id >= 0)) {
    throw new TypeError('id must be an unsigned integer string or safe integer');
  }
  const number = BigInt(id);
  if (number >= 1n << 256n) throw new RangeError('id exceeds uint256');
  return { processor, id: number.toString() };
}

async function readGraph(rpc, processor, id, blockTag) {
  const records = new Map();
  async function read(target) {
    const key = circuitKey(target.processor, target.id);
    if (records.has(key)) return records.get(key);
    const info = await rpc.circuitInfo(target.processor, target.id, blockTag);
    const raw = await rpc.netlist(target.processor, target.id, blockTag);
    const refs = n.decode(raw, info.nIn)
      .filter(e => e.op === n.REF)
      .map(e => ({ processor: asHex(e.cpu), id: e.cid.toString() }));
    const record = { ...target, info, raw, refs };
    records.set(key, record);
    for (const ref of refs) await read(ref);
    return record;
  }
  const top = await read(parseTarget(processor, id));
  return { top, records };
}

function resolveCircuit(record, records) {
  if (record.circuit) return record.circuit;
  if (record.resolving) throw new n.IllFormed(`cyclic REF at ${record.processor}#${record.id}`);
  record.resolving = true;
  try {
    record.circuit = n.checkWellFormed(record.raw, record.info.nIn, record.info.nOut, (cpu, id) =>
      resolveCircuit(records.get(circuitKey(asHex(cpu), id)), records));
    return record.circuit;
  } finally {
    record.resolving = false;
  }
}

async function openChain(rpc = new XLayerClient()) {
  const chainId = await rpc.chainId();
  if (chainId !== CHAIN_ID) throw new Error(`expected X Layer chainId ${CHAIN_ID}; got ${chainId}`);
  return rpc;
}

async function loadCircuit(rpc, processor, id) {
  const { top, records } = await readGraph(rpc, processor, id);
  return { ...top, circuit: resolveCircuit(top, records) };
}

function describeCircuit(top) {
  const elements = { NAND: 0, LATCH: 0, REF: 0 };
  const names = ['NAND', 'LATCH', 'REF'];
  for (const e of top.circuit.elements) elements[names[e.op]]++;
  return {
    processor: top.processor, id: top.id, chainId: CHAIN_ID, ...top.info,
    bytes: top.raw.length, elements, nSignals: top.circuit.nSignals,
    localState: top.circuit.nState, localGateCount: top.circuit.nGates,
    sha256: sha256(top.raw), refs: top.refs,
  };
}

function parseVector(text, width) {
  if (typeof text !== 'string' || !/^(?:0b[01]+|0x[0-9a-f]+)$/i.test(text)) {
    throw new TypeError(`invalid vector ${JSON.stringify(text)} (use 0b... or 0x...)`);
  }
  const value = BigInt(text);
  if (value >= 1n << BigInt(width)) throw new RangeError(`vector ${text} exceeds ${width} bits`);
  return Array.from({ length: width }, (_, i) => Number((value >> BigInt(i)) & 1n));
}

function bitsText(bits) {
  return `0b${bits.slice().reverse().join('') || '0'}`;
}

async function runOnChain(rpc, top, state, input) {
  if (top.info.nState) return rpc.stepOnChain(top.processor, top.id, state, input);
  return { outputs: await rpc.evalOnChain(top.processor, top.id, input), state };
}

async function evaluateVector(rpc, top, inputText, stateText) {
  const { nIn, nOut, nState } = top.info;
  const input = n.pack(parseVector(inputText, nIn));
  const state = stateText === undefined ? new Uint8Array(Math.ceil(nState / 8)) : n.pack(parseVector(stateText, nState));
  const local = n.evaluate(top.circuit, state, input);
  const remote = await runOnChain(rpc, top, state, input);
  const result = { onchain: bitsText(n.unpack(remote.outputs, nOut)), local: bitsText(local.outputBits) };
  result.match = result.onchain === result.local;
  if (nState) {
    result.newState = { onchain: bitsText(n.unpack(remote.state, nState)), local: bitsText(local.stateBits) };
    result.match &&= result.newState.onchain === result.newState.local;
  }
  return result;
}

function validateSpec(spec, { allowTruth = false } = {}) {
  if (!isObject(spec)) throw new TypeError('spec must be an object');
  const hasTruth = allowTruth && spec.truth !== undefined;
  if (hasTruth && typeof spec.truth !== 'string') throw new TypeError('truth must be a string');
  for (const name of ['cases', 'sequence']) {
    if (spec[name] === undefined || (name === 'cases' && hasTruth)) continue;
    if (!Array.isArray(spec[name]) || spec[name].some(row =>
      !isObject(row) || typeof row.in !== 'string' || typeof row.out !== 'string')) {
      throw new TypeError(`${name} must be an array of {in, out} vector strings`);
    }
  }
  if (!hasTruth && spec.cases === undefined && spec.sequence === undefined) {
    throw new TypeError(`spec must contain cases[] or sequence[]${allowTruth ? ' or truth' : ''}`);
  }
  if (!hasTruth && !spec.cases?.length && !spec.sequence?.length) {
    throw new TypeError('spec must contain at least one test row');
  }
}

function* truthCases(expression, nIn) {
  if (nIn > 20) throw new RangeError('truth tables are limited to nIn <= 20 by this CLI');
  const evaluate = new Function('i', `return (${expression});`);
  for (let value = 0; value < 2 ** nIn; value++) {
    const input = Array.from({ length: nIn }, (_, i) => (value >> i) & 1);
    const output = evaluate(input.slice());
    if (!Array.isArray(output) || Array.from(output).some(bit => bit !== 0 && bit !== 1)) {
      throw new TypeError('truth expression must return an array of 0/1 bits');
    }
    yield { input, output };
  }
}

function* explicitCases(rows, { nIn, nOut }) {
  for (const row of rows) yield { input: parseVector(row.in, nIn), output: parseVector(row.out, nOut) };
}

async function checkCircuit(rpc, top, spec, { localRaw, allowTruth = false } = {}) {
  validateSpec(spec, { allowTruth });
  const { nIn, nOut, nState } = top.info;
  // A local file uses the on-chain circuit's metadata and direct REF targets.
  const circuit = localRaw === undefined ? top.circuit :
    n.checkWellFormed(localRaw, nIn, nOut, (cpu, id) => top.circuit.subs.get(n.refKey(cpu, id)));
  const zeroState = new Uint8Array(Math.ceil(nState / 8));
  const cases = allowTruth && spec.truth !== undefined ?
    truthCases(spec.truth, nIn) : explicitCases(spec.cases ?? [], top.info);
  const result = { match: true, total: 0, passed: 0, failures: [] };

  async function checkRows(rows, sequence) {
    let localState = zeroState;
    let remoteState = zeroState;
    let index = 0;
    for (const { input, output } of rows) {
      if (input.length !== nIn || output.length !== nOut) throw new RangeError(`case ${index} has wrong vector width`);
      const packed = n.pack(input);
      const local = n.evaluate(circuit, localState, packed);
      const remote = await runOnChain(rpc, top, remoteState, packed);
      const expected = bitsText(output);
      const localText = bitsText(local.outputBits);
      const remoteText = bitsText(n.unpack(remote.outputs, nOut));
      const failure = { input: bitsText(input), expected, local: localText, onchain: remoteText };
      let match = localText === expected && remoteText === expected;
      if (sequence) {
        failure.step = index + 1;
        localState = local.state;
        remoteState = remote.state;
        if (nState) {
          const localNext = bitsText(local.stateBits);
          const remoteNext = bitsText(n.unpack(remoteState, nState));
          if (localNext !== remoteNext) {
            failure.newState = { local: localNext, onchain: remoteNext };
            match = false;
          }
        }
      }
      if (match) result.passed++;
      else result.failures.push(failure);
      result.total++;
      index++;
    }
  }

  await checkRows(cases, false);
  if (spec.sequence) await checkRows(explicitCases(spec.sequence, top.info), true);
  result.match = result.failures.length === 0;
  return result;
}

async function snapshotCircuit(rpc, processor, id, { trackImplementation = true, requireRecord = true } = {}) {
  const block = Number(await rpc.blockNumber());
  if (!Number.isSafeInteger(block) || block < 0) throw new Error('invalid RPC block number');
  const blockTag = `0x${block.toString(16)}`;
  const { records } = await readGraph(rpc, processor, id, blockTag);
  const beacons = new Map();
  const implementations = new Map();
  const rows = [];
  for (const record of records.values()) {
    if (requireRecord && (!record.raw.length || record.info.nOut === 0 ||
        INFO_FIELDS.some(field => !Number.isSafeInteger(record.info[field]) || record.info[field] < 0))) {
      throw new Error(`missing or invalid circuit record for ${record.processor}#${record.id}`);
    }
    const row = {
      processor: record.processor, id: record.id, circuitInfo: record.info, netlistSha256: sha256(record.raw),
    };
    if (trackImplementation) {
      const key = row.processor.toLowerCase();
      if (!beacons.has(key)) beacons.set(key, await rpc.beacon(row.processor, blockTag));
      const beacon = beacons.get(key);
      if (!implementations.has(beacon)) {
        implementations.set(beacon, beacon === ZERO_ADDRESS ? null : await rpc.implementation(beacon, blockTag));
      }
      row.beacon = beacon;
      row.implementation = implementations.get(beacon);
    }
    rows.push(row);
  }
  const [top, ...refs] = rows;
  return { chainId: CHAIN_ID, block, ...top, refs };
}

function validateSnapshot(snapshot) {
  function validateRecord(row, label) {
    if (!isObject(row)) throw new TypeError(`${label} must be an object`);
    const target = parseTarget(row.processor, row.id);
    if (typeof row.netlistSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(row.netlistSha256)) {
      throw new TypeError(`${label}.netlistSha256 must be a SHA-256 hex digest`);
    }
    if (!isObject(row.circuitInfo) || INFO_FIELDS.some(field =>
      !Number.isSafeInteger(row.circuitInfo[field]) || row.circuitInfo[field] < 0)) {
      throw new TypeError(`${label}.circuitInfo must contain ${INFO_FIELDS.join(', ')}`);
    }
    const record = { ...row, ...target, netlistSha256: row.netlistSha256.toLowerCase() };
    for (const field of IMPLEMENTATION_FIELDS) {
      const value = row[field];
      if (value === undefined || (field === 'implementation' && value === null && record.beacon === ZERO_ADDRESS)) continue;
      if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
        throw new TypeError(`${label}.${field} must be a 0x-prefixed address`);
      }
      record[field] = value.toLowerCase();
    }
    return record;
  }
  const top = validateRecord(snapshot, 'snapshot');
  if (!Number.isSafeInteger(top.chainId) || top.chainId < 0) throw new TypeError('invalid snapshot chainId');
  if (top.block !== undefined && top.block !== 'latest' && (!Number.isSafeInteger(top.block) || top.block < 0)) {
    throw new TypeError('snapshot block must be a nonnegative safe integer or latest');
  }
  if (!Array.isArray(top.refs)) throw new TypeError('snapshot.refs must be an array');
  const seen = new Set([circuitKey(top.processor, top.id)]);
  top.refs = top.refs.map(row => {
    const ref = validateRecord(row, 'REF');
    const key = circuitKey(ref.processor, ref.id);
    if (seen.has(key)) throw new TypeError(`duplicate snapshot REF ${ref.processor}#${ref.id}`);
    seen.add(key);
    return ref;
  });
  return top;
}

async function driftCheck(snapshot, rpc) {
  const expected = validateSnapshot(snapshot);
  const records = [expected, ...expected.refs];
  const trackImplementation = records.some(row => IMPLEMENTATION_FIELDS.some(field => row[field] !== undefined));
  const current = await snapshotCircuit(await openChain(rpc), expected.processor, expected.id, {
    trackImplementation, requireRecord: false,
  });
  const changes = [];
  function compare(label, field, before, after) {
    if (before !== after) changes.push(`${label} ${field} ${before} -> ${after}`);
  }
  function compareRecord(label, before, after) {
    compare(label, 'netlistSha256', before.netlistSha256, after.netlistSha256);
    for (const field of INFO_FIELDS) compare(label, `circuitInfo.${field}`, before.circuitInfo[field], after.circuitInfo[field]);
    for (const field of IMPLEMENTATION_FIELDS) {
      if (before[field] !== undefined) compare(label, field, before[field], after[field]);
    }
  }

  const label = `circuit ${expected.processor}#${expected.id}`;
  compare(label, 'chainId', expected.chainId, current.chainId);
  compareRecord(label, expected, current);
  const refs = new Map(current.refs.map(ref => [circuitKey(ref.processor, ref.id), ref]));
  for (const ref of expected.refs) {
    const key = circuitKey(ref.processor, ref.id);
    const refLabel = `REF ${ref.processor}#${ref.id}`;
    if (refs.has(key)) compareRecord(refLabel, ref, refs.get(key));
    else changes.push(`${refLabel} removed from refs`);
    refs.delete(key);
  }
  for (const ref of refs.values()) changes.push(`REF ${ref.processor}#${ref.id} added to refs`);
  const result = {
    drift: changes.length > 0, changes, processor: current.processor, id: current.id, refs: current.refs.length,
    snapshotBlock: expected.block ?? null, currentBlock: current.block,
  };
  if (!trackImplementation) result.note = 'snapshot predates implementation tracking';
  return result;
}

module.exports = {
  asHex, isObject, parseTarget, openChain, loadCircuit, describeCircuit,
  evaluateVector, checkCircuit, validateSpec, snapshotCircuit, driftCheck,
};
