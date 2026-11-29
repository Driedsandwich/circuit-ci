'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { driftCheck, openChain, snapshotCircuit } = require('../src/circuit-ci');
const n = require('../src/netlist');
const { XLayerClient } = require('../src/xlayer');

const offline = process.env.CIRCUIT_CI_OFFLINE === '1';
const CPU = '0x4f3b708af365b8f339dd35a8985ffe06c2553400';
const REF_CPU = `0x${'22'.repeat(20)}`;
const BEACON = `0x${'ab'.repeat(20)}`;
const IMPLEMENTATION = `0x${'cd'.repeat(20)}`;
const OTHER_ADDRESS = `0x${'ef'.repeat(20)}`;
const INFO = { nIn: 2, nOut: 1, nState: 0, gateCount: 1 };
const nand = n.encode([{ op: n.NAND, ins: [2, 3] }]);
const ref = (cpu, cid) => n.encode([{ op: n.REF, cpu, cid, ins: [2, 3], nOut: 1 }]);

function fixtureRpc() {
  return {
    chainId: async () => 196,
    blockNumber: async () => 42n,
    circuitInfo: async () => INFO,
    netlist: async (_cpu, id) => id === '49' ? ref(REF_CPU, 48) : nand,
    beacon: async () => BEACON,
    implementation: async () => IMPLEMENTATION,
  };
}

test('snapshot pins the entire REF closure and shares beacon lookups', async () => {
  const word = value => BigInt(value).toString(16).padStart(64, '0');
  const addressWord = address => `0x${address.slice(2).padStart(64, '0')}`;
  const calls = [];
  const rpc = new XLayerClient({ block: 'pending', fetchImpl: async (_url, { body }) => {
    const { method, params } = JSON.parse(body);
    calls.push({ method, params });
    let result;
    if (method === 'eth_blockNumber') result = '0x2a';
    else if (method === 'eth_getStorageAt') result = addressWord(BEACON);
    else {
      const [{ data }] = params;
      if (data === '0x5c60da1b') result = addressWord(IMPLEMENTATION);
      else if (data.startsWith('0x084d60f1')) result = `0x${Object.values(INFO).map(word).join('')}`;
      else {
        assert.ok(data.startsWith('0x3fc4be56'));
        const id = Number(`0x${data.slice(10)}`);
        const raw = id === 49 ? ref(CPU, 48) : id === 48 ? ref(REF_CPU, 47) : nand;
        result = `0x${word(32)}${word(raw.length)}${Buffer.from(raw).toString('hex').padEnd(128, '0')}`;
      }
    }
    return { ok: true, json: async () => ({ result }) };
  } });

  const snapshot = await snapshotCircuit(rpc, CPU, '49');
  assert.equal(snapshot.block, 42);
  assert.deepEqual(snapshot.refs.map(({ processor, id }) => [processor, id]), [[CPU, '48'], [REF_CPU, '47']]);
  for (const row of [snapshot, ...snapshot.refs]) {
    assert.equal(row.beacon, BEACON);
    assert.equal(row.implementation, IMPLEMENTATION);
  }
  assert.equal(rpc.block, 'pending');
  assert.deepEqual(calls.shift(), { method: 'eth_blockNumber', params: [] });
  assert.equal(calls.length, 9);
  assert.ok(calls.every(({ params }) => params.at(-1) === '0x2a'));
  assert.deepEqual(calls.filter(({ method }) => method === 'eth_getStorageAt').map(({ params }) => params),
    [CPU, REF_CPU].map(cpu => [cpu, '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50', '0x2a']));
  assert.deepEqual(calls.filter(({ params }) => params[0].data === '0x5c60da1b').map(({ params }) => params),
    [[{ to: BEACON, data: '0x5c60da1b' }, '0x2a']]);
});

test('drift ignores block changes and address casing', async () => {
  const rpc = fixtureRpc();
  const snapshot = await snapshotCircuit(rpc, CPU, '49');
  snapshot.beacon = `0x${snapshot.beacon.slice(2).toUpperCase()}`;
  snapshot.refs[0].implementation = `0x${snapshot.refs[0].implementation.slice(2).toUpperCase()}`;
  rpc.blockNumber = async () => 43n;
  const result = await driftCheck(snapshot, rpc);
  assert.equal(result.drift, false);
  assert.deepEqual(result.changes, []);
  assert.equal(result.snapshotBlock, 42);
  assert.equal(result.currentBlock, 43);
});

test('drift reports changed beacons and implementations on the circuit and its REF target', async () => {
  const rpc = fixtureRpc();
  const snapshot = await snapshotCircuit(rpc, CPU, '49');
  for (const row of [snapshot, ...snapshot.refs]) {
    row.beacon = OTHER_ADDRESS;
    row.implementation = OTHER_ADDRESS;
  }
  const result = await driftCheck(snapshot, rpc);
  assert.equal(result.drift, true);
  assert.deepEqual(result.changes, [
    `circuit ${CPU}#49 beacon ${OTHER_ADDRESS} -> ${BEACON}`,
    `circuit ${CPU}#49 implementation ${OTHER_ADDRESS} -> ${IMPLEMENTATION}`,
    `REF ${REF_CPU}#48 beacon ${OTHER_ADDRESS} -> ${BEACON}`,
    `REF ${REF_CPU}#48 implementation ${OTHER_ADDRESS} -> ${IMPLEMENTATION}`,
  ]);
});

test('drift compares legacy snapshots and returns one implementation tracking note', async () => {
  const rpc = fixtureRpc();
  const snapshot = await snapshotCircuit(rpc, CPU, '49');
  snapshot.block = 'latest';
  for (const row of [snapshot, ...snapshot.refs]) {
    delete row.beacon;
    delete row.implementation;
  }
  delete rpc.beacon;
  delete rpc.implementation;
  const unchanged = await driftCheck(snapshot, rpc);
  assert.equal(unchanged.drift, false);
  assert.equal(unchanged.note, 'snapshot predates implementation tracking');
  assert.equal(unchanged.snapshotBlock, 'latest');
  assert.equal(unchanged.currentBlock, 42);

  snapshot.refs[0].circuitInfo = { ...INFO, gateCount: 2 };
  const changed = await driftCheck(snapshot, rpc);
  assert.equal(changed.drift, true);
  assert.equal(changed.note, unchanged.note);
  assert.deepEqual(changed.changes, [`REF ${REF_CPU}#48 circuitInfo.gateCount 2 -> 1`]);
});

test('X Layer snapshot records the block and beacon implementation for a deployed REF circuit', { skip: offline && 'offline' }, async () => {
  const snapshot = await snapshotCircuit(await openChain(), CPU, '49');
  assert.ok(Number.isSafeInteger(snapshot.block) && snapshot.block > 0);
  assert.ok(snapshot.refs.some(row => row.processor === CPU && row.id === '48'));
  for (const row of [snapshot, ...snapshot.refs]) {
    assert.match(row.beacon, /^0x[0-9a-f]{40}$/);
    assert.match(row.implementation, /^0x[0-9a-f]{40}$/);
  }
});
