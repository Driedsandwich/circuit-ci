'use strict';
const { selector } = require('./keccak');
const RPC_URL = 'https://rpc.xlayer.tech';
const FACTORY = '0x1f09DAeFA827f02CBb40967cc91b259763760761';
const BEACON_SLOT = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const word = n => BigInt(n).toString(16).padStart(64,'0');
const addressWord = a => { if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new TypeError(`invalid address ${a}`); return a.slice(2).toLowerCase().padStart(64,'0'); };
function decodeUint(hex, index=0) { const h=strip(hex); const p=index*64; if(h.length<p+64) throw new Error('short ABI uint response'); return BigInt(`0x${h.slice(p,p+64)}`); }
function strip(h) { if(typeof h!=='string'||!h.startsWith('0x')) throw new Error('invalid RPC hex result'); return h.slice(2); }
function decodeAddress(hex) {
  const h = strip(hex);
  if (!/^0{24}[0-9a-f]{40}$/i.test(h)) throw new Error('invalid address word');
  return `0x${h.slice(24).toLowerCase()}`;
}
function decodeBytes(hex, offsetWord=0) { const h=strip(hex); const off=Number(decodeUint(`0x${h}`,offsetWord)); const length=Number(decodeUint(`0x${h}`,off/32)); const start=(off/32+1)*64; if(!Number.isSafeInteger(length)||h.length<start+length*2) throw new Error('invalid ABI bytes response'); return Uint8Array.from(Buffer.from(h.slice(start,start+length*2),'hex')); }
function encodeBytesArg(data) { const b=Buffer.from(data); return word(64)+word(b.length)+b.toString('hex').padEnd(Math.ceil(b.length/32)*64,'0'); }
class XLayerClient {
  constructor({url=RPC_URL, fetchImpl=globalThis.fetch, block='latest', onError=()=>{}}={}) {
    this.url=url; this.fetchImpl=fetchImpl; this.block=block; this.onError=onError;
    this.lastStart=0; this.queue=Promise.resolve(); this.requestId=1;
  }
  async rpc(method, params=[]) {
    if (!['eth_call', 'eth_chainId', 'eth_blockNumber', 'eth_getStorageAt'].includes(method)) throw new Error(`read-only client rejects RPC method ${method}`);
    const run=async()=>{
      let last;
      for(let attempt=0;attempt<3;attempt++) {
        const now=Date.now(), wait=Math.max(0,250-(now-this.lastStart)); if(wait) await sleep(wait); this.lastStart=Date.now();
        try {
          const res=await this.fetchImpl(this.url,{
            method:'POST',headers:{'content-type':'application/json'},
            body:JSON.stringify({jsonrpc:'2.0',id:this.requestId++,method,params}),
            signal:AbortSignal.timeout(30_000),
          });
          if(!res.ok) throw new Error(`HTTP ${res.status}`);
          const body=await res.json();
          if(body.error) {
            const error=new Error(`RPC ${body.error.code}: ${body.error.message}`);
            error.reverted=method==='eth_call' && (body.error.code===3 || /execution reverted/i.test(body.error.message));
            throw error;
          }
          if(typeof body.result!=='string' || !/^0x[0-9a-f]*$/i.test(body.result)) throw new Error('invalid RPC hex result');
          return body.result;
        } catch(error) {
          if(error.reverted) throw error;
          this.onError(error, method);
          last=error;
          if(attempt<2) await sleep(250*2**attempt);
        }
      }
      throw last;
    };
    const pending=this.queue.then(run,run); this.queue=pending.catch(()=>{}); return pending;
  }
  async call(to,data,block=this.block) { return this.rpc('eth_call',[{to,data},block]); }
  async chainId() { return Number(await this.rpc('eth_chainId',[])); }
  async blockNumber() { return BigInt(await this.rpc('eth_blockNumber')); }
  async beacon(cpu,block=this.block) { return decodeAddress(await this.rpc('eth_getStorageAt',[cpu,BEACON_SLOT,block])); }
  async implementation(beacon,block=this.block) { return decodeAddress(await this.call(beacon,selector('implementation()'),block)); }
  async cpuCount() { return Number(decodeUint(await this.call(FACTORY,selector('cpuCount()')))); }
  async cpuAt(i) { const h=strip(await this.call(FACTORY,selector('cpuAt(uint256)')+word(i))); if(h.length<64) throw new Error('short cpuAt response'); return `0x${h.slice(24,64)}`; }
  async nextId(cpu) { return decodeUint(await this.call(cpu,selector('nextId()'))); }
  async circuitInfo(cpu,id,block=this.block) {
    const h=strip(await this.call(cpu,selector('circuitInfo(uint256)')+word(id),block));
    if(h.length<256) {
      const error=new Error('short circuitInfo response');
      error.noRecord=h.length===0;
      throw error;
    }
    return {nIn:Number(decodeUint(`0x${h}`,0)),nOut:Number(decodeUint(`0x${h}`,1)),nState:Number(decodeUint(`0x${h}`,2)),gateCount:Number(decodeUint(`0x${h}`,3))};
  }
  async netlist(cpu,id,block=this.block) { return decodeBytes(await this.call(cpu,selector('netlist(uint256)')+word(id),block)); }
  async evalOnChain(cpu,id,inputBytes) { return decodeBytes(await this.call(cpu,selector('eval(uint256,bytes)')+word(id)+encodeBytesArg(inputBytes))); }
  async stepOnChain(cpu,id,stateBytes,inputBytes) {
    const a=Buffer.from(stateBytes), b=Buffer.from(inputBytes), first=word(96), off2=96+32+Math.ceil(a.length/32)*32; const args=word(id)+first+word(off2)+word(a.length)+a.toString('hex').padEnd(Math.ceil(a.length/32)*64,'0')+word(b.length)+b.toString('hex').padEnd(Math.ceil(b.length/32)*64,'0');
    const h=await this.call(cpu,selector('step(uint256,bytes,bytes)')+args); return {state:decodeBytes(h,0),outputs:decodeBytes(h,1)};
  }
}
module.exports={XLayerClient,RPC_URL,FACTORY,decodeUint,decodeBytes,encodeBytesArg};
