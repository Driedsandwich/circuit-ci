'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const n = require('../src/netlist');
const vectors = require('../spec/vectors.json');
const hexBytes = x => n.bytes(x.startsWith('0x') ? x : `0x${x}`);
function resolverFrom(refs) {
  const byKey = new Map(refs.map(r => [`${r.cpu.toLowerCase()}:${BigInt(r.id)}`, r]));
  const cache = new Map();
  return (cpu,cid) => {
    const k=`0x${Buffer.from(cpu).toString('hex')}:${BigInt(cid)}`.toLowerCase();
    if(cache.has(k)) return cache.get(k);
    const r=byKey.get(k); if(!r) return null;
    const c=n.checkWellFormed(hexBytes(r.netlist),r.nIn,r.nOut,resolverFrom(r.refs||[]));
    cache.set(k,c); return c;
  };
}
test('TAP-02 official valid vectors, malformed vectors, and packing', () => {
  assert.equal(vectors.format,'tap-netlist-vectors/1');
  for(const v of vectors.valid) {
    const c=n.checkWellFormed(hexBytes(v.netlist),v.nIn,v.nOut,resolverFrom(v.refs));
    assert.equal(c.nState,v.nState,`${v.name} nState`);
    assert.deepEqual(n.encode(n.decode(hexBytes(v.netlist),v.nIn)),hexBytes(v.netlist),`${v.name} roundtrip`);
    if(v.truthTable) for(const row of v.truthTable) {
      const actual=n.evaluate(c,new Uint8Array(0),hexBytes(row.inputs)).outputs;
      assert.deepEqual(actual,hexBytes(row.outputs),`${v.name} input ${row.inputs}`);
    }
    if(v.beats) for(const row of v.beats) {
      const got=n.evaluate(c,hexBytes(row.state),hexBytes(row.inputs));
      assert.deepEqual(got.state,hexBytes(row.newState),`${v.name} state ${row.state} input ${row.inputs}`);
      assert.deepEqual(got.outputs,hexBytes(row.outputs),`${v.name} outputs ${row.state} input ${row.inputs}`);
    }
  }
  for(const v of vectors.illFormed) assert.throws(() => n.checkWellFormed(hexBytes(v.netlist),v.nIn,v.nOut,resolverFrom(v.refs)), n.IllFormed, v.name);
  const refVector=vectors.valid.find(v=>v.name==='ref_with_state');
  const refBytes=n.checkWellFormed(hexBytes(refVector.netlist),refVector.nIn,refVector.nOut,(_cpu,cid)=>BigInt(cid)===1n?hexBytes(refVector.refs[0].netlist):null);
  assert.equal(refBytes.nState,refVector.nState,'byte-returning REF resolver');
  const nand = vectors.valid.find(v=>v.name==='nand');
  const c=n.checkWellFormed(hexBytes(nand.netlist),nand.nIn,nand.nOut);
  for(const row of vectors.packingEdgeCases.cases) assert.deepEqual(n.evaluate(c,new Uint8Array(0),hexBytes(row.inputs)).outputs,hexBytes(row.outputs),row.case);
  const pop=vectors.valid.find(v=>v.name==='popcount8_3151');
  const bytes=hexBytes(fs.readFileSync(path.join(__dirname,'../spec/popcount8_3151.hex'),'utf8').trim());
  assert.deepEqual(bytes,hexBytes(pop.netlist));
  const circuit=n.checkWellFormed(bytes,8,4);
  assert.equal(circuit.elements.filter(e=>e.op===n.NAND).length,55);
  for(let x=0;x<256;x++) {
    const out=n.evaluate(circuit,new Uint8Array(0),Uint8Array.of(x)).outputs;
    let pc=0; for(let b=x;b;b&=b-1) pc++;
    assert.equal(out[0],pc,`popcount input ${x}`);
  }
});
