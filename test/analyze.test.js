'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('index analysis produces stable groups, REF counts, and processor totals', async () => {
  const { analyze } = await import('../scripts/analyze.mjs');
  const a = '0x' + 'a'.repeat(40);
  const b = '0x' + 'b'.repeat(40);
  const c = '0x' + 'c'.repeat(40);
  const outside = '0x' + 'd'.repeat(40);
  const a2 = `${a}/2`, a10 = `${a}/10`, b1 = `${b}/1`, b2 = `${b}/2`, d1 = `${outside}/1`;
  const truth = ['1', '0'];
  const x = '0'.repeat(64), y = '1'.repeat(64), z = '2'.repeat(64);
  const not = {
    nIn: 1, nOut: 1, truth, name: 'NOT', gates: 1, netlist_sha256: x, ref_targets: [],
  };
  const records = [
    { ...not, processor: b, processor_index: 1, circuit_id: 2,
      name: null, nOut: 2, truth: ['10', '00'], netlist_sha256: z, ref_targets: [[outside, 1]] },
    { ...not, processor: b, processor_index: 1, circuit_id: 1,
      gates: 5, netlist_sha256: y, ref_targets: [[a, 2], [a.toUpperCase(), 2], [a, 10]] },
    { ...not, processor: a, processor_index: 0, circuit_id: 10 },
    { ...not, processor: a, processor_index: 0, circuit_id: 2 },
  ];
  const roster = [{ processor: c, processor_index: 2 }];
  const result = analyze(records, roster);
  assert.equal(JSON.stringify(result), JSON.stringify(analyze([...records].reverse(), roster)));
  assert.deepEqual(result, {
    identical_bytes: [{ netlist_sha256: x, size: 2, first_seen: a2,
      standard_small_gates: true, members: [a2, a10] }],
    same_function: [{ nIn: 1, nOut: 1, truth, name: 'NOT', size: 3, first_seen: a2,
      standard_small_gates: false, designs: [
        { netlist_sha256: x, members: [a2, a10] },
        { netlist_sha256: y, members: [b1] },
      ] }],
    dependents: { [a2]: [b1], [a10]: [b1], [b1]: [], [b2]: [], [d1]: [b2] },
    most_referenced: [a2, a10, d1].map(circuit => ({ circuit, count: 1 })),
    processors: [
      { processor: a, processor_index: 0, circuits: 2, first_seen: 1, later_identical_bytes: 1 },
      { processor: b, processor_index: 1, circuits: 2, first_seen: 2, later_identical_bytes: 0 },
      { processor: c, processor_index: 2, circuits: 0, first_seen: 0, later_identical_bytes: 0 },
    ],
  });
});
