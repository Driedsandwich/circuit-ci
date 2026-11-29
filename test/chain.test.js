'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {XLayerClient}=require('../src/xlayer');
const n=require('../src/netlist');
const offline=process.env.CIRCUIT_CI_OFFLINE==='1';
const key=(cpu,id)=>`${cpu.toLowerCase()}:${BigInt(id)}`;
function randomBytes(seed,length) { let x=seed>>>0; const b=Buffer.alloc(Math.ceil(length/8)); for(let i=0;i<b.length;i++){x^=x<<13;x^=x>>>17;x^=x<<5;b[i]=x&255;} if(length%8)b[b.length-1]&=(1<<(length%8))-1; return b; }

test('X Layer newest processors match local TAP-02 evaluation', offline ? {skip:'CIRCUIT_CI_OFFLINE=1: network chain comparison disabled'} : {}, async t=>{
 const rpc=new XLayerClient();
 assert.equal(await rpc.chainId(),196,'RPC endpoint must be X Layer mainnet (196)');
 const count=await rpc.cpuCount();
 const cpus=[];
 for(let i=Math.max(0,count-12);i<count;i++) cpus.push(await rpc.cpuAt(i));
 const circuitCache=new Map(), resolving=new Map();
 // REF resolution needs async RPC, so recursively build a synchronous resolver after fetching the complete closure.
 async function loadResolved(cpu,id,knownInfo) {
  const k=key(cpu,id); if(circuitCache.has(k)) return circuitCache.get(k);
  if(resolving.has(k)) return resolving.get(k);
  const promise=(async()=>{
   const info=knownInfo||await rpc.circuitInfo(cpu,id), raw=await rpc.netlist(cpu,id), elements=n.decode(raw,info.nIn);
   const targets=new Map();
   for(const e of elements) if(e.op===n.REF) {const sub=await loadResolved(`0x${Buffer.from(e.cpu).toString('hex')}`,e.cid);targets.set(n.refKey(e.cpu,e.cid),sub.circuit);}
   const circuit=n.checkWellFormed(raw,info.nIn,info.nOut,(a,b)=>targets.get(n.refKey(a,b))||null);
   return {info,raw,circuit};
  })(); resolving.set(k,promise);
  try {const v=await promise;circuitCache.set(k,v);return v;} finally {resolving.delete(k);}
 }
 const rows=[];
 for(const cpu of cpus) {
  const next=Number(await rpc.nextId(cpu)); let accepted=0;
  for(let id=1;id<next && accepted<3;id++) {
   const info=await rpc.circuitInfo(cpu,id);
   if(info.nState!==0||info.nIn>10) continue;
   const {raw,circuit}=await loadResolved(cpu,id,info); accepted++;
   const inputs=info.nIn<=8?Array.from({length:1<<info.nIn},(_,x)=>{const b=Buffer.alloc(Math.ceil(info.nIn/8)); for(let j=0;j<info.nIn;j++) if((x>>j)&1)b[j>>3]|=1<<(j&7);return b;}):Array.from({length:64},(_,j)=>randomBytes((id*2654435761+j*2246822519+Number(BigInt(`0x${cpu.slice(-8)}`)) )>>>0,info.nIn));
   let mismatches=0;
   for(const input of inputs) {
    const local=n.evaluate(circuit,new Uint8Array(0),input).outputs;
    const onchain=await rpc.evalOnChain(cpu,id,input);
    if(!Buffer.from(local).equals(Buffer.from(onchain))) { mismatches++; console.error(`MISMATCH processor=${cpu} id=${id} input=0x${Buffer.from(input).toString('hex')} local=0x${Buffer.from(local).toString('hex')} chain=0x${Buffer.from(onchain).toString('hex')}`); }
   }
   rows.push({processor:cpu,id,nIn:info.nIn,nOut:info.nOut,gates:info.gateCount,inputs:inputs.length,mismatches});
   assert.equal(mismatches,0,`${cpu} circuit ${id}: ${mismatches} mismatches`);
  }
 }
 console.log('\nX Layer circuit comparison:');
 console.log('processor                                  id   nIn nOut gates inputs mismatches');
 for(const r of rows) console.log(`${r.processor.padEnd(42)} ${String(r.id).padStart(4)} ${String(r.nIn).padStart(4)} ${String(r.nOut).padStart(4)} ${String(r.gates).padStart(5)} ${String(r.inputs).padStart(6)} ${String(r.mismatches).padStart(10)}`);
 console.log(`Compared ${rows.length} circuits across ${cpus.length} newest processors (${count} processors registered).`);
 assert.equal(cpus.length,12,'factory has fewer than 12 processors');
 assert.ok(rows.length>0,'no eligible circuits were found');
});
