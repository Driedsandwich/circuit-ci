'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openChain, loadCircuit, asHex } = require('../src/circuit-ci');
const n = require('../src/netlist');

const offline = process.env.CIRCUIT_CI_OFFLINE === '1';
const REF_CPU = '0xcc42b53b967f341534f285010f4fff67107b958a'; // Factory index 436
const LATCH_CPU = '0x80bf3aa74171b3711b5946d9f39b84f464b4cc0b'; // Factory index 445

test('X Layer REF circuit matches local evaluation for 64 inputs', { skip: offline && 'offline' }, async t => {
  const rpc = await openChain();
  const { circuit, info } = await loadCircuit(rpc, REF_CPU, '5');
  assert.ok(circuit.elements.some(element => element.op === n.REF));
  assert.equal(info.nState, 0);
  assert.equal(circuit.nState, 0);
  assert.equal(info.nIn, 48);

  const zeroState = new Uint8Array(0);
  let seed = 0x9e3779b9;
  for (let i = 0; i < 64; i++) {
    const input = Uint8Array.from({ length: 6 }, (_, byte) => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return byte === 0 ? i * 37 & 255 : seed & 255;
    });
    const local = n.evaluate(circuit, zeroState, input);
    const remote = await rpc.evalOnChain(REF_CPU, '5', input);
    assert.deepEqual(local.outputs, remote, `REF input ${asHex(input)}`);
  }
  t.diagnostic(`${REF_CPU}#5: 64 inputs matched`);
});

test('X Layer LATCH circuit matches local steps for 64 inputs and a five-step sequence', { skip: offline && 'offline' }, async t => {
  const rpc = await openChain();
  const { circuit, info } = await loadCircuit(rpc, LATCH_CPU, '1');
  assert.ok(circuit.elements.some(element => element.op === n.LATCH));
  assert.equal(info.nState, 1);
  assert.equal(circuit.nState, info.nState);
  assert.equal(info.nIn, 6);

  function compare(local, remote, label) {
    assert.deepEqual(local.outputs, remote.outputs, `${label} outputs`);
    assert.deepEqual(local.state, remote.state, `${label} next state`);
  }

  for (let i = 0; i < 64; i++) {
    const input = Uint8Array.of(i);
    const state = Uint8Array.of(i & 1);
    const local = n.evaluate(circuit, state, input);
    const remote = await rpc.stepOnChain(LATCH_CPU, '1', state, input);
    compare(local, remote, `LATCH input ${asHex(input)} with state ${asHex(state)}`);
  }

  let localState = Uint8Array.of(0);
  let remoteState = Uint8Array.of(0);
  const seenStates = new Set([asHex(localState)]);
  const sequence = [0, 63, 21, 42, 63];
  for (const value of sequence) {
    const input = Uint8Array.of(value);
    const local = n.evaluate(circuit, localState, input);
    const remote = await rpc.stepOnChain(LATCH_CPU, '1', remoteState, input);
    compare(local, remote, `LATCH sequence input ${asHex(input)} with state ${asHex(localState)}`);
    localState = local.state;
    remoteState = remote.state;
    seenStates.add(asHex(localState));
  }
  assert.ok(seenStates.size > 1, 'the sequence should exercise a state change');
  t.diagnostic(`${LATCH_CPU}#1: 64 inputs and 5 sequence steps matched`);
});
