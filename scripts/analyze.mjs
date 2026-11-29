import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { readJson, readJsonl, summarize, writeAtomic, writeIndex, writeJson } from './index-data.mjs';

const circuitKey = (processor, id) => `${processor.toLowerCase()}/${id}`;
const recordKey = row => circuitKey(row.processor, row.circuit_id);
const byRegistration = (a, b) => a.processor_index - b.processor_index || a.circuit_id - b.circuit_id;
const isSmall = rows => rows.every(row => row.gates <= 4);

function collect(groups, key, value) {
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(value);
}

export function analyze(input, roster = []) {
  const records = [...input].sort(byRegistration);
  const order = new Map(records.map((row, index) => [recordKey(row), index]));
  const byKey = (a, b) => (order.get(a) ?? records.length) - (order.get(b) ?? records.length) ||
    (a < b ? -1 : Number(a > b));
  const bySize = (a, b) => b.size - a.size || byKey(a.first_seen, b.first_seen);

  const byDigest = new Map();
  const byFunction = new Map();
  const incoming = new Map(records.map(row => [recordKey(row), []]));
  const processorStats = new Map();

  function getProcessor({ processor, processor_index }) {
    if (!processorStats.has(processor_index)) {
      processorStats.set(processor_index, {
        processor: processor.toLowerCase(), processor_index,
        circuits: 0, first_seen: 0, later_identical_bytes: 0,
      });
    }
    return processorStats.get(processor_index);
  }

  roster.forEach(getProcessor);
  for (const row of records) {
    const key = recordKey(row);
    const stats = getProcessor(row);
    stats.circuits++;
    if (byDigest.has(row.netlist_sha256)) stats.later_identical_bytes++;
    else stats.first_seen++;

    collect(byDigest, row.netlist_sha256, row);
    if (Array.isArray(row.truth)) {
      collect(byFunction, JSON.stringify([row.nIn, row.nOut, row.truth]), row);
    }

    const targets = new Set(row.ref_targets.map(([processor, id]) => circuitKey(processor, id)));
    for (const target of targets) collect(incoming, target, key);
  }

  const identical_bytes = [...byDigest].filter(([, rows]) => rows.length > 1).map(([netlist_sha256, rows]) => ({
    netlist_sha256,
    size: rows.length,
    first_seen: recordKey(rows[0]),
    standard_small_gates: isSmall(rows),
    members: rows.map(recordKey),
  })).sort(bySize);

  const same_function = [];
  for (const rows of byFunction.values()) {
    const designs = new Map();
    for (const row of rows) collect(designs, row.netlist_sha256, recordKey(row));
    if (designs.size < 2) continue;
    const [{ nIn, nOut, truth, name }] = rows;
    same_function.push({
      nIn, nOut, truth, name: name ?? null,
      size: rows.length,
      first_seen: recordKey(rows[0]),
      standard_small_gates: isSmall(rows),
      designs: [...designs].map(([netlist_sha256, members]) => ({ netlist_sha256, members })),
    });
  }
  same_function.sort(bySize);

  const dependents = Object.fromEntries([...incoming.keys()].sort(byKey).map(key => [key, incoming.get(key)]));
  const most_referenced = Object.entries(dependents)
    .filter(([, members]) => members.length > 0)
    .map(([circuit, members]) => ({ circuit, count: members.length }))
    .sort((a, b) => b.count - a.count || byKey(a.circuit, b.circuit))
    .slice(0, 50);

  return {
    identical_bytes,
    same_function,
    dependents,
    most_referenced,
    processors: [...processorStats.values()].sort((a, b) => a.processor_index - b.processor_index),
  };
}

function main() {
  const { values } = parseArgs({ options: {
    'data-dir': { type: 'string', default: 'data' },
    publish: { type: 'boolean' },
  }});
  const directory = values['data-dir'];
  const records = readJsonl(readFileSync(join(directory, 'index.jsonl'), 'utf8')).sort(byRegistration);
  const meta = readJson(join(directory, 'scan_meta.json'));
  const clusters = analyze(records, meta.processors);
  const summary = {
    ...summarize(records, meta),
    unique_netlists: clusters.processors.reduce((sum, row) => sum + row.first_seen, 0),
    identical_bytes_groups: clusters.identical_bytes.length,
    standard_small_gate_groups: clusters.identical_bytes.filter(group => group.standard_small_gates).length,
    same_function_groups: clusters.same_function.length,
    referenced_circuits: Object.values(clusters.dependents).filter(list => list.length > 0).length,
    ref_edges: Object.values(clusters.dependents).reduce((sum, list) => sum + list.length, 0),
  };

  writeIndex(join(directory, 'index.json'), records);
  writeJson(join(directory, 'summary.json'), summary);
  writeJson(join(directory, 'clusters.json'), clusters);
  if (values.publish) {
    const published = 'docs/data';
    mkdirSync(published, { recursive: true });
    for (const file of ['index.json', 'summary.json', 'clusters.json', 'scan_meta.json']) {
      writeAtomic(join(published, file), readFileSync(join(directory, file)));
    }
  }
  console.log(JSON.stringify(summary, null, 2));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main();
}
