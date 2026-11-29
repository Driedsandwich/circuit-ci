'use strict';

// Keccak-256 (legacy Keccak padding, as used by Ethereum selectors).
const MASK = (1n << 64n) - 1n;
const RC = [
  0x0000000000000001n,0x0000000000008082n,0x800000000000808an,0x8000000080008000n,
  0x000000000000808bn,0x0000000080000001n,0x8000000080008081n,0x8000000000008009n,
  0x000000000000008an,0x0000000000000088n,0x0000000080008009n,0x000000008000000an,
  0x000000008000808bn,0x800000000000008bn,0x8000000000008089n,0x8000000000008003n,
  0x8000000000008002n,0x8000000000000080n,0x000000000000800an,0x800000008000000an,
  0x8000000080008081n,0x8000000000008080n,0x0000000080000001n,0x8000000080008008n
];
const ROT = [0,1,62,28,27,36,44,6,55,20,3,10,43,25,39,41,45,15,21,8,18,2,61,56,14];
function permute(a) {
  for (const rc of RC) {
    const c = new Array(5), d = new Array(5);
    for (let x=0;x<5;x++) c[x]=a[x]^a[x+5]^a[x+10]^a[x+15]^a[x+20];
    for (let x=0;x<5;x++) d[x]=c[(x+4)%5]^rotl(c[(x+1)%5],1);
    for (let y=0;y<5;y++) for (let x=0;x<5;x++) a[x+5*y]=(a[x+5*y]^d[x])&MASK;
    const b=new Array(25).fill(0n);
    for (let y=0;y<5;y++) for (let x=0;x<5;x++) b[y+5*((2*x+3*y)%5)]=rotl(a[x+5*y],ROT[x+5*y]);
    for (let y=0;y<5;y++) for (let x=0;x<5;x++) a[x+5*y]=b[x+5*y]^((~b[(x+1)%5+5*y])&b[(x+2)%5+5*y]);
    a[0]^=rc;
  }
}
function rotl(x,n) { if (!n) return x; const s=BigInt(n); return ((x<<s)|(x>>(64n-s)))&MASK; }
function keccak256(input) {
  const data = typeof input === 'string' ? Buffer.from(input) : Buffer.from(input);
  const rate=136, padded=Buffer.alloc(Math.ceil((data.length+1)/rate)*rate || rate);
  data.copy(padded); padded[data.length]=0x01; padded[padded.length-1]|=0x80;
  const a=new Array(25).fill(0n);
  for(let off=0;off<padded.length;off+=rate){
    for(let i=0;i<rate;i++) a[i>>3]^=BigInt(padded[off+i])<<BigInt((i&7)*8);
    permute(a);
  }
  const out=Buffer.alloc(32);
  for(let i=0;i<32;i++) out[i]=Number((a[i>>3]>>BigInt((i&7)*8))&255n);
  return new Uint8Array(out);
}
function selector(signature) { return `0x${Buffer.from(keccak256(Buffer.from(signature))).subarray(0,4).toString('hex')}`; }
module.exports={keccak256,selector};
