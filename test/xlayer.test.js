'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {XLayerClient}=require('../src/xlayer');

test('X Layer RPC client retries network failures and rejects write methods',async()=>{
 const methods=[];let attempts=0;
 const client=new XLayerClient({fetchImpl:async(_url,init)=>{const req=JSON.parse(init.body);methods.push(req.method);attempts++;if(attempts<3)throw Error('temporary network failure');return {ok:true,json:async()=>({result:'0xc4'})};}});
 assert.equal(await client.chainId(),196);
 assert.deepEqual(methods,['eth_chainId','eth_chainId','eth_chainId']);
 await assert.rejects(client.rpc('eth_sendRawTransaction',[]),/read-only client rejects/);
 assert.equal(methods.length,3,'write rejection must not make a request');
});

test('X Layer request starts are limited to four per second',async()=>{
 const starts=[];
 const client=new XLayerClient({fetchImpl:async(_url,init)=>{starts.push(Date.now());const req=JSON.parse(init.body);return {ok:true,json:async()=>({result:req.method==='eth_chainId'?'0xc4':'0x'})};}});
 await Promise.all(Array.from({length:5},()=>client.rpc('eth_chainId',[])));
 for(let i=1;i<starts.length;i++)assert.ok(starts[i]-starts[i-1]>=245,`request interval ${starts[i]-starts[i-1]}ms`);
});
