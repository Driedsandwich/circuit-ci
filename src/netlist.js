'use strict';

const NAND = 0x00, LATCH = 0x01, REF = 0x02;
const MAX_SIGNALS = 1 << 24;
const MAX_PINS = 1 << 16;
const MAX_GATES = 0xffffffff;

class IllFormed extends Error {
  constructor(message) { super(message); this.name = 'IllFormed'; }
}

function bytes(value) {
  if (value instanceof Uint8Array) return value;
  if (Buffer.isBuffer(value)) return new Uint8Array(value);
  if (typeof value === 'string') {
    const hex = value.startsWith('0x') ? value.slice(2) : value;
    if (!/^(?:[0-9a-fA-F]{2})*$/.test(hex)) throw new TypeError('expected even-length hex bytes');
    return Uint8Array.from(Buffer.from(hex, 'hex'));
  }
  throw new TypeError('expected Uint8Array or hex string');
}

function decode(data, nIn) {
  data = bytes(data);
  let p = 0, next = 2 + nIn;
  const elements = [];
  const take = n => {
    if (p + n > data.length) throw new IllFormed(`truncated record at byte ${p}`);
    const out = data.slice(p, p + n); p += n; return out;
  };
  const u24 = () => { const b = take(3); return (b[0] * 0x10000) + (b[1] << 8) + b[2]; };
  while (p < data.length) {
    const at = p, op = take(1)[0];
    let ins, cpu = new Uint8Array(0), cid = 0n, nOut = 1;
    if (op === NAND) ins = [u24(), u24()];
    else if (op === LATCH) ins = [u24()];
    else if (op === REF) {
      cpu = take(20); let b = take(8); cid = 0n;
      for (const v of b) cid = (cid << 8n) | BigInt(v);
      const counts = take(2); nOut = counts[1]; ins = Array.from({ length: counts[0] }, u24);
    } else throw new IllFormed(`unknown opcode 0x${op.toString(16).padStart(2, '0')} at byte ${at}`);
    elements.push({ op, ins, cpu, cid, nOut, firstOut: next });
    next += nOut;
  }
  return elements;
}

function encode(elements) {
  const out = [];
  const push24 = n => {
    if (!Number.isInteger(n) || n < 0 || n >= 1 << 24) throw new RangeError('u24 out of range');
    out.push((n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  };
  for (const e of elements) {
    out.push(e.op);
    if (e.op === REF) {
      const cpu = bytes(e.cpu); if (cpu.length !== 20) throw new RangeError('REF cpu must be 20 bytes');
      out.push(...cpu);
      let cid = BigInt(e.cid);
      if (cid < 0n || cid >= (1n << 64n)) throw new RangeError('REF id out of u64 range');
      for (let i = 7; i >= 0; i--) out.push(Number((cid >> BigInt(i * 8)) & 255n));
      if (e.ins.length > 255 || e.nOut < 0 || e.nOut > 255) throw new RangeError('REF pin counts out of range');
      out.push(e.ins.length, e.nOut);
    } else if (e.op !== NAND && e.op !== LATCH) throw new IllFormed(`unknown opcode ${e.op}`);
    for (const s of e.ins) push24(s);
  }
  return Uint8Array.from(out);
}

function checkWellFormed(data, nIn, nOut, resolve) {
  if (!Number.isInteger(nIn) || !Number.isInteger(nOut)) throw new IllFormed('nIn/nOut out of range');
  const elements = decode(data, nIn);
  const nSignals = 2 + nIn + elements.reduce((s, e) => s + e.nOut, 0);
  if (nSignals > MAX_SIGNALS) throw new IllFormed('more than 2^24 signals');
  if (!(0 <= nIn && nIn <= MAX_PINS && 1 <= nOut && nOut <= MAX_PINS)) throw new IllFormed('nIn/nOut out of range');
  if (nSignals - 2 - nIn < nOut) throw new IllFormed('too few signals for outputs');
  const circuit = { nIn, nOut, elements, nSignals, subs: new Map(), nState: 0, nGates: 0, stateBase: [] };
  for (const e of elements) {
    for (const s of e.ins) {
      const limit = e.op === LATCH ? nSignals : e.firstOut;
      if (s >= limit) throw new IllFormed(`signal ${s} referenced by element at ${e.firstOut} is not available`);
    }
    circuit.stateBase.push(circuit.nState);
    if (e.op === LATCH) circuit.nState++;
    else if (e.op === REF) {
      if (typeof resolve !== 'function') throw new IllFormed('REF without a resolver');
      let sub = resolve(e.cpu, e.cid);
      if (!sub) throw new IllFormed('REF target is not a circuit of a registered processor');
      // Byte-returning resolvers can use the REF's declared arity; metadata-bearing
      // resolvers (such as the RPC client) also allow the target's dimensions to be checked.
      if (sub instanceof Uint8Array || Buffer.isBuffer(sub) || typeof sub === 'string') {
        sub = checkWellFormed(sub, e.ins.length, e.nOut, resolve);
      } else if (sub.bytes !== undefined && !sub.elements) {
        if (sub.nIn !== e.ins.length || sub.nOut !== e.nOut) throw new IllFormed('REF arity does not match the target circuit');
        sub = checkWellFormed(sub.bytes, sub.nIn, sub.nOut, resolve);
      }
      if (sub.nIn !== e.ins.length || sub.nOut !== e.nOut) throw new IllFormed('REF arity does not match the target circuit');
      if (sub.nState > MAX_SIGNALS) throw new IllFormed('REF size');
      circuit.subs.set(refKey(e.cpu, e.cid), sub);
      circuit.nState += sub.nState; circuit.nGates += sub.nGates;
    }
  }
  circuit.nGates += elements.filter(e => e.op !== REF).length;
  if (circuit.nState > MAX_SIGNALS || circuit.nGates > MAX_GATES) throw new IllFormed('size overflow');
  return circuit;
}
function refKey(cpu, cid) { return `${Buffer.from(bytes(cpu)).toString('hex')}:${BigInt(cid).toString()}`; }

function beat(circuit, state, inputs) {
  if (state.length !== circuit.nState || inputs.length !== circuit.nIn) throw new RangeError('beat requires exactly nState state bits and nIn input bits');
  const signals = [0, 1, ...inputs], newState = state.slice();
  circuit.elements.forEach((e, i) => {
    const base = circuit.stateBase[i];
    if (e.op === NAND) signals.push(1 - (signals[e.ins[0]] & signals[e.ins[1]]));
    else if (e.op === LATCH) signals.push(state[base]);
    else {
      const sub = circuit.subs.get(refKey(e.cpu, e.cid));
      if (!sub) throw new IllFormed(`unresolved REF ${refKey(e.cpu, e.cid)}`);
      const [ns, outs] = beat(sub, state.slice(base, base + sub.nState), e.ins.map(s => signals[s]));
      newState.splice(base, sub.nState, ...ns); signals.push(...outs);
    }
  });
  circuit.elements.forEach((e, i) => { if (e.op === LATCH) newState[circuit.stateBase[i]] = signals[e.ins[0]]; });
  return [newState, signals.slice(signals.length - circuit.nOut)];
}
function pack(bits) {
  const out = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((v, i) => { if (v) out[i >> 3] |= 1 << (i & 7); });
  return out;
}
function unpack(data, n) {
  data = bytes(data);
  return Array.from({ length: n }, (_, i) => (data[i >> 3] || 0) >> (i & 7) & 1);
}
function evaluate(circuit, stateBytes, inputBytes) {
  const [newState, outputs] = beat(circuit, unpack(stateBytes, circuit.nState), unpack(inputBytes, circuit.nIn));
  return { state: pack(newState), outputs: pack(outputs), stateBits: newState, outputBits: outputs };
}
module.exports = { NAND, LATCH, REF, IllFormed, decode, encode, checkWellFormed, beat, pack, unpack, evaluate, bytes, refKey };
