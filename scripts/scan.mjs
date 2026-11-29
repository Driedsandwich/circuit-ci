import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { FACTORY, RPC_URL, XLayerClient } from '../src/xlayer.js';
import circuitCi from '../src/circuit-ci.js';
import netlist from '../src/netlist.js';
import { readJsonl, summarize, writeAtomic, writeIndex, writeJson } from './index-data.mjs';

const functions = [
  [1, 1, 'NOT', a => 1 - a],
  [1, 1, 'BUFFER', a => a],
  [2, 1, 'AND', (a, b) => a & b],
  [2, 1, 'OR', (a, b) => a | b],
  [2, 1, 'XOR', (a, b) => a ^ b],
  [2, 1, 'NAND', (a, b) => 1 - (a & b)],
  [2, 1, 'NOR', (a, b) => 1 - (a | b)],
  [2, 1, 'XNOR', (a, b) => 1 - (a ^ b)],
  [2, 2, 'HALF_ADDER(sum,carry)', (a, b) => a + b],
  [3, 2, 'FULL_ADDER(sum,carry)', (a, b, c) => a + b + c],
  [4, 3, 'ADDER_2BIT(a=in0..1,b=in2..3,LSB first)', (a, b, c, d) => a + 2*b + c + 2*d],
];

const bits = (value, width) => Array.from({ length: width }, (_, i) => (value >> i) & 1);
const signatures = new Map(functions.map(([nIn, nOut, name, evaluate]) => {
  const truth = Array.from({ length: 2 ** nIn }, (_, i) => bits(evaluate(...bits(i, nIn)), nOut).join(''));
  return [JSON.stringify([nIn, nOut, truth]), name];
}));

function toIndexNumber(value) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new Error(`expected a safe unsigned integer, got ${value}`);
  return number;
}

async function readCircuit(rpc, processor, id) {
  let info;
  try {
    info = await rpc.circuitInfo(processor, id);
  } catch (error) {
    if (error.reverted || error.noRecord) return null;
    throw error;
  }
  if (Object.values(info).every(value => value === 0)) return null;
  const raw = await rpc.netlist(processor, id);
  return { info, raw, elements: netlist.decode(raw, info.nIn) };
}

const refsOf = elements => elements
  .filter(element => element.op === netlist.REF)
  .map(element => [circuitCi.asHex(element.cpu), toIndexNumber(element.cid)]);

function createResolver(rpc) {
  const cache = new Map();
  const resolving = new Set();

  async function resolve(processor, id, knownRecord) {
    const key = `${processor}:${id}`;
    if (cache.has(key)) return cache.get(key);
    if (resolving.has(key)) throw new netlist.IllFormed(`cyclic REF at ${key}`);
    resolving.add(key);
    try {
      const row = knownRecord ?? await readCircuit(rpc, processor, id);
      if (!row) throw new netlist.IllFormed(`unavailable REF target ${key}`);
      const targets = new Map();
      for (const [address, target] of refsOf(row.elements)) {
        targets.set(`${address}:${target}`, await resolve(address, target));
      }
      const circuit = netlist.checkWellFormed(row.raw, row.info.nIn, row.info.nOut,
        (address, target) => targets.get(`${circuitCi.asHex(address)}:${target}`));
      if (!knownRecord) cache.set(key, circuit);
      return circuit;
    } finally {
      resolving.delete(key);
    }
  }

  return resolve;
}

async function indexCircuit(processor, processor_index, circuit_id, row, resolve) {
  const { nIn, nOut, nState, gateCount: gates } = row.info;
  const ref_targets = refsOf(row.elements);
  const record = {
    nIn, nOut, nState, gates,
    netlist_len: row.raw.length,
    netlist_sha256: createHash('sha256').update(row.raw).digest('hex'),
    ref_targets,
    has_ref: ref_targets.length > 0,
    has_latch: row.elements.some(element => element.op === netlist.LATCH),
  };
  if (nState === 0 && nIn <= 6) {
    try {
      const circuit = await resolve(processor, circuit_id, row);
      if (circuit.nState !== nState) throw new netlist.IllFormed('local state size disagrees with circuitInfo');
      record.truth = Array.from({ length: 2 ** nIn }, (_, i) =>
        netlist.beat(circuit, [], bits(i, nIn))[1].join(''));
      record.name = signatures.get(JSON.stringify([nIn, nOut, record.truth])) ?? null;
    } catch (error) {
      if (!(error instanceof netlist.IllFormed)) throw error;
      console.warn(`No truth table for ${processor}/${circuit_id}: ${error.message}`);
    }
  }
  return { ...record, processor, processor_index, circuit_id };
}

async function main() {
  const { values } = parseArgs({ options: {
    start: { type: 'string', default: '0' },
    end: { type: 'string' },
    'out-dir': { type: 'string', default: 'data' },
    help: { type: 'boolean' },
  }});
  if (values.help) {
    console.log('Usage: node scripts/scan.mjs [--start INDEX] [--end EXCLUSIVE_INDEX] [--out-dir PATH]');
    return;
  }

  const start = toIndexNumber(values.start);
  const end = values.end === undefined ? null : toIndexNumber(values.end);
  if (end !== null && end <= start) throw new Error('--end must be greater than --start');
  const directory = values['out-dir'];
  mkdirSync(directory, { recursive: true });
  const progress = join(directory, 'scan-progress.jsonl');
  const append = event => appendFileSync(progress, JSON.stringify(event) + '\n');

  let meta;
  let requestErrors = 0;
  const processors = new Map();
  const records = [];
  if (existsSync(progress)) {
    const contents = readFileSync(progress);
    const validLength = contents.lastIndexOf(10) + 1;
    if (validLength === 0) throw new Error(`Empty checkpoint at ${progress}`);
    const [header, ...events] = readJsonl(contents.subarray(0, validLength).toString('utf8'));
    meta = header;
    if (meta.start !== start || meta.end !== end) throw new Error('Resume with the original processor range');
    if (validLength !== contents.length) truncateSync(progress, validLength);
    requestErrors = meta.request_errors;
    for (const event of events) {
      if (event.type === 'rpc_error') requestErrors++;
      if (event.type === 'processor') processors.set(event.index, event);
      if (event.type === 'circuit') {
        processors.get(event.index).last_id = event.id;
        if (event.record) records.push(event.record);
      }
    }
  }

  const rpc = new XLayerClient({ onError(error, method) {
    requestErrors++;
    if (meta) append({ type: 'rpc_error' });
    console.warn(`${method}: ${error.message}`);
  }});
  const chainId = await rpc.chainId();
  if (chainId !== 196) throw new Error(`Expected X Layer (196), got chain ID ${chainId}`);
  if (!meta) {
    const block = await rpc.blockNumber();
    rpc.block = `0x${block.toString(16)}`;
    const count = await rpc.cpuCount();
    if (start > count || (end !== null && end > count)) throw new Error(`Processor range exceeds factory count ${count}`);
    meta = {
      chain: 'X Layer', chainId, rpc: RPC_URL, factory: FACTORY,
      scan_block_number: toIndexNumber(block), scan_started_at: new Date().toISOString(),
      start, end, processors_at_start: count, request_errors: requestErrors,
    };
    writeAtomic(progress, JSON.stringify(meta) + '\n');
  }
  rpc.block = `0x${meta.scan_block_number.toString(16)}`;
  const stop = end ?? meta.processors_at_start;
  console.log(`Scanning processor indices [${start}, ${stop}) at block ${meta.scan_block_number}`);
  const resolve = createResolver(rpc);

  for (let index = start; index < stop; index++) {
    let processor = processors.get(index);
    if (!processor) {
      const address = await rpc.cpuAt(index);
      const next_id = toIndexNumber(await rpc.nextId(address));
      processor = { type: 'processor', index, address, next_id, last_id: -1 };
      append(processor);
      processors.set(index, processor);
    }
    const { address, next_id, last_id } = processor;
    console.log(`Processor ${index} ${address}: resuming at ID ${last_id + 1}, nextId ${next_id}`);
    for (let id = last_id + 1; id < next_id; id++) {
      const row = await readCircuit(rpc, address, id);
      const record = row ? await indexCircuit(address, index, id, row, resolve) : null;
      append({ type: 'circuit', index, id, record });
      if (record) records.push(record);
      if (id % 100 === 0 && id !== 0) console.log(`  Read through ID ${id}; ${records.length} records so far`);
    }
  }

  const finished = {
    ...meta,
    scan_finished_at: new Date().toISOString(),
    circuits_with_records: records.length,
    request_errors: requestErrors,
    processors: [...processors.values()].map(({ index, address }) =>
      ({ processor_index: index, processor: address })),
  };
  writeAtomic(join(directory, 'index.jsonl'), records.map(row => JSON.stringify(row) + '\n').join(''));
  writeIndex(join(directory, 'index.json'), records);
  writeJson(join(directory, 'summary.json'), summarize(records, finished));
  writeJson(join(directory, 'scan_meta.json'), finished);
  rmSync(progress);
  console.log(`Wrote ${records.length} circuits with ${requestErrors} request errors`);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
