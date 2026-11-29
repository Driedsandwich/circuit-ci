import { readFileSync, renameSync, writeFileSync } from 'node:fs';

export function writeAtomic(file, contents) {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, contents);
  renameSync(temporary, file);
}

export function writeJson(file, value) {
  writeAtomic(file, JSON.stringify(value, null, 2) + '\n');
}

export function readJsonl(contents) {
  return contents.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
}

export function writeIndex(file, records) {
  // Keep each record on one line for readable diffs without inflating the feed.
  const rows = records.map(record => JSON.stringify(record));
  writeAtomic(file, '[\n' + rows.join(',\n') + '\n]\n');
}

export function summarize(records, meta) {
  return {
    chain: meta.chain,
    chainId: meta.chainId,
    factory: meta.factory,
    processors_at_start: meta.processors_at_start,
    processors_with_records: new Set(records.map(record => record.processor_index)).size,
    circuits: records.length,
    truth_tables: records.filter(record => Array.isArray(record.truth)).length,
    circuits_with_ref: records.filter(record => record.has_ref).length,
    stateful_circuits: records.filter(record => record.nState > 0).length,
    scan_block_number: meta.scan_block_number ?? null,
    scan_finished_at: new Date(meta.scan_finished_at).toISOString(),
    request_errors: meta.request_errors,
  };
}

export function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}
