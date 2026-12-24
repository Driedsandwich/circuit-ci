#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const n = require('../src/netlist');
const {
  parseTarget, openChain, loadCircuit, describeCircuit, evaluateVector,
  checkCircuit, validateSpec, snapshotCircuit, driftCheck,
} = require('../src/circuit-ci');

const usage = `Usage:
  node bin/circuit-ci.js info <processor> <id> [--json]
  node bin/circuit-ci.js eval <processor> <id> --input <0b...|0x...> [--state <0b...|0x...>] [--json]
  node bin/circuit-ci.js check <processor> <id> --spec <spec.json> [--local <file.hex>]
  node bin/circuit-ci.js snapshot <processor> <id> --out <file>
  node bin/circuit-ci.js drift <file>`;

const options = {
  info: ['json'],
  eval: ['input', 'state', 'json'],
  check: ['spec', 'local'],
  snapshot: ['out'],
};
const required = { eval: 'input', check: 'spec', snapshot: 'out' };

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command === 'drift') {
    if (rest.length !== 1 || !rest[0] || rest[0].startsWith('--')) throw new Error(usage);
    return { command, file: rest[0] };
  }
  if (!Object.hasOwn(options, command) || rest.length < 2) throw new Error(usage);
  const [processor, id, ...flags] = rest;
  const args = { command, ...parseTarget(processor, id) };
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i];
    const name = flag.slice(2);
    if (!flag.startsWith('--') || !options[command].includes(name) || Object.hasOwn(args, name)) {
      throw new Error(`unexpected option ${flag}\n${usage}`);
    }
    if (name === 'json') args.json = true;
    else {
      const value = flags[++i];
      if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value\n${usage}`);
      args[name] = value;
    }
  }
  if (required[command] && !args[required[command]]) throw new Error(usage);
  return args;
}

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

// In GitHub Actions, also emit workflow commands so failures appear as annotations on the run and the pull request.
const inActions = process.env.GITHUB_ACTIONS === 'true';
const escapeCommand = text => String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
function annotate(title, message) {
  if (inActions) console.log(`::error title=${escapeCommand(title).replace(/:/g, '%3A').replace(/,/g, '%2C')}::${escapeCommand(message)}`);
}

async function main(argv) {
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    console.log(usage);
    return 0;
  }
  const args = parseArgs(argv);
  if (args.command === 'drift') {
    const result = await driftCheck(readJson(args.file));
    console.log(`snapshot block: ${result.snapshotBlock ?? 'unknown'}, current block: ${result.currentBlock}`);
    if (result.note) console.log(`note: ${result.note}`);
    if (result.drift) {
      for (const change of result.changes) { console.log(`drift: ${change}`); annotate('circuit-ci drift', change); }
      return 1;
    }
    console.log(`no drift detected for ${result.processor}#${result.id} and ${result.refs} REF targets`);
    return 0;
  }

  let spec, localRaw;
  if (args.command === 'check') {
    spec = readJson(args.spec);
    validateSpec(spec, { allowTruth: true });
    if (args.local) localRaw = n.bytes(fs.readFileSync(args.local, 'utf8').trim());
  }

  const rpc = await openChain();
  if (args.command === 'snapshot') {
    const snapshot = await snapshotCircuit(rpc, args.processor, args.id);
    fs.writeFileSync(args.out, JSON.stringify(snapshot, null, 2) + '\n');
    console.log(`wrote ${args.out}`);
    return 0;
  }

  const top = await loadCircuit(rpc, args.processor, args.id);
  if (args.command === 'info') {
    console.log(JSON.stringify(describeCircuit(top), null, args.json ? undefined : 2));
    return 0;
  }
  if (args.command === 'eval') {
    const result = await evaluateVector(rpc, top, args.input, args.state);
    if (args.json) console.log(JSON.stringify(result));
    else {
      console.log(`onchain=${result.onchain} local=${result.local} match=${result.match}`);
      if (result.newState) console.log(`newState onchain=${result.newState.onchain} local=${result.newState.local}`);
    }
    return result.match ? 0 : 1;
  }

  const result = await checkCircuit(rpc, top, spec, { localRaw, allowTruth: true });
  for (const row of result.failures) {
    const step = row.step === undefined ? '' : ` step=${row.step}`;
    const state = row.newState ? ` newState(local=${row.newState.local},onchain=${row.newState.onchain})` : '';
    const line = `FAIL${step} input=${row.input} expected=${row.expected} local=${row.local} onchain=${row.onchain}${state}`;
    console.error(line);
    annotate(`circuit-ci check ${args.processor}#${args.id}`, line);
  }
  console.log(`${result.passed}/${result.total} cases passed${args.local ? ' (local netlist)' : ''}`);
  return result.match ? 0 : 1;
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
  console.error(error.message);
  process.exitCode = 2;
});
