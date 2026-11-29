const $ = id => document.getElementById(id);
const number = new Intl.NumberFormat();
const format = value => number.format(value);
const keyOf = ({ processor, circuit_id }) => `${processor.toLowerCase()}/${circuit_id}`;
const targetKey = ([processor, id]) => `${processor.toLowerCase()}/${id}`;
const unnamed = 'Unlabelled function';

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

function pair(label, value, attributes) {
  return el('div', attributes, el('dt', {}, label), el('dd', {}, value));
}

function linkTo(key, label) {
  const [address, id] = key.split('/');
  return data.records.has(key) ?
    el('a', { href: `#/${key}`, class: 'address mono' }, label ?? `${address} / ${id}`) :
    el('span', { class: 'mono' }, label ?? `${address} / ${id} (outside this index)`);
}

function idLink(row) {
  const link = linkTo(keyOf(row), String(row.circuit_id));
  link.setAttribute('aria-label', `Circuit ${row.circuit_id} on processor ${row.processor}`);
  return link;
}

function table(caption, columns, rows) {
  const heading = el('tr', {}, ...columns.map(([name, numeric]) =>
    el('th', { scope: 'col', class: numeric ? 'numeric' : '' }, name)));
  const body = rows.map(cells => el('tr', {}, ...cells.map((cell, index) =>
    el('td', { class: columns[index][1] ? 'numeric' : '' }, cell))));
  return el('div', { class: 'table-scroll', tabindex: '0', role: 'region', 'aria-label': caption },
    el('table', {}, el('caption', {}, caption), el('thead', {}, heading), el('tbody', {}, ...body)));
}

function paginate(container, items, size, label, render, empty = 'No results found.') {
  container.replaceChildren();
  if (!items.length) {
    container.append(el('p', { class: 'empty', role: 'status' }, empty));
    return;
  }
  const content = el('div');
  const status = el('span', { role: 'status' });
  const previous = el('button', { type: 'button', 'aria-label': `Previous ${label}` }, 'Previous');
  const next = el('button', { type: 'button', 'aria-label': `Next ${label}` }, 'Next');
  const pager = el('div', { class: 'pager' }, status, el('div', { class: 'pager-buttons' }, previous, next));
  container.append(content, pager);
  let page = 0;

  function show() {
    const start = page * size;
    const end = Math.min(start + size, items.length);
    content.replaceChildren(...render(items.slice(start, end), start));
    status.textContent = `${format(start + 1)}–${format(end)} of ${format(items.length)} ${label}`;
    const focused = document.activeElement;
    previous.disabled = page === 0;
    next.disabled = end === items.length;
    if (focused === previous && previous.disabled) next.focus();
    if (focused === next && next.disabled) previous.focus();
  }

  previous.addEventListener('click', () => { page--; show(); });
  next.addEventListener('click', () => { page++; show(); });
  if (items.length <= size) pager.lastElementChild.hidden = true;
  show();
}

function circuitTable(rows, caption) {
  return table(caption, [['ID', true], ['Processor'], ['Function'], ['Gates', true], ['State bits', true]],
    rows.map(row => [idLink(row), el('span', { class: 'mono address' }, row.processor),
      row.name ?? '—', format(row.gates), format(row.nState)]));
}

function expandable(title, meta, render) {
  const body = el('div', { class: 'group-body' });
  const group = el('details', { class: 'group' }, el('summary', {},
    el('span', { class: 'group-title' }, title), el('span', { class: 'group-meta' }, meta)), body);
  group.addEventListener('toggle', () => {
    if (group.open && !body.hasChildNodes()) render(body);
  });
  return group;
}

function designGroup(group) {
  const title = group.name ?? `${group.nIn} inputs · ${group.nOut} outputs`;
  const meta = `${format(group.designs.length)} designs · ${format(group.size)} circuits`;
  return expandable(title, meta, body => {
    const designs = group.designs.map(({ members }) => {
      const gates = members.map(key => data.records.get(key).gates);
      return { first: members[0], size: members.length, min: Math.min(...gates), max: Math.max(...gates) };
    }).sort((a, b) => a.min - b.min || a.max - b.max);
    const list = el('div');
    const small = group.standard_small_gates ? ' Every circuit in this group has four gates or fewer.' : '';
    body.append(el('p', {}, 'Same function as circuit ', linkTo(group.first_seen), '.', small), list);
    paginate(list, designs, 12, 'designs', rows => [table('Distinct designs by gate count',
      [['Representative circuit'], ['Gates', true], ['Registrations', true]],
      rows.map(row => [linkTo(row.first), row.min === row.max ? format(row.min) : `${format(row.min)}–${format(row.max)}`,
        format(row.size)]))]);
  });
}

function identicalGroup(group) {
  const title = data.records.get(group.first_seen).name ?? 'Netlist ' + group.netlist_sha256.slice(0, 12);
  const meta = `${format(group.size)} circuits`;
  return expandable(title, meta, body => {
    const list = el('div');
    body.append(el('p', {}, 'Identical bytes as circuit ', linkTo(group.first_seen), '.'), list);
    paginate(list, group.members, 10, 'circuits', keys => [
      circuitTable(keys.map(key => data.records.get(key)), 'Registrations in order'),
    ]);
  });
}

function renderCatalog() {
  const query = $('query').value.trim().toLowerCase();
  const id = /^\d+$/.test(query) ? query.replace(/^0+(?=\d)/, '') : null;
  const rows = id !== null ? data.rows.filter(row => String(row.circuit_id) === id) :
    data.rows.filter(row => row.processor.toLowerCase().includes(query));
  paginate($('catalog-rows'), rows, 10, 'circuits', page => [circuitTable(page, 'Circuit search results')]);
}

function renderHome(summary, clusters) {
  const timestamp = summary.scan_finished_at.replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
  $('snapshot').append(
    pair('Completed', el('time', { datetime: summary.scan_finished_at }, timestamp)),
    pair('Chain ID', format(summary.chainId)),
    pair('Block', summary.scan_block_number === null ? 'Unavailable' : format(summary.scan_block_number)),
    pair('Reported request errors', format(summary.request_errors)),
  );
  $('metrics').append(pair('Circuits indexed', format(summary.circuits)),
    pair('Processors with records', format(summary.processors_with_records)),
    pair('Distinct netlists', format(summary.unique_netlists)),
    pair('Groups with the same function', format(summary.same_function_groups)));
  $('small-heading').textContent = `Standard small gates (${format(summary.standard_small_gate_groups)} groups)`;

  renderCatalog();
  paginate($('design-groups'), clusters.same_function, 6, 'function groups', rows => rows.map(designGroup));
  paginate($('identical-groups'), clusters.identical_bytes.filter(group => !group.standard_small_gates), 6,
    'netlist groups', rows => rows.map(identicalGroup));
  paginate($('small-groups'), clusters.identical_bytes.filter(group => group.standard_small_gates), 6,
    'small-gate groups', rows => rows.map(identicalGroup));
  paginate($('reference-rows'), clusters.most_referenced, 10, 'ranked circuits', (rows, offset) => [
    table('Ranked by distinct dependents', [['Rank', true], ['Circuit'], ['Function'], ['Dependents', true]],
      rows.map(({ circuit, count }, index) => [
        format(offset + index + 1), linkTo(circuit), data.records.get(circuit)?.name ?? '—', format(count),
      ])),
  ]);

  $('query').addEventListener('input', renderCatalog);
  $('search').addEventListener('submit', event => event.preventDefault());
  for (const id of ['catalog', 'designs', 'identical', 'references']) $(id).hidden = false;
  $('load-status').textContent = '';
}

function detailSection(title, ...children) {
  return el('section', { class: 'detail-section' }, el('h2', {}, title), ...children);
}

function relationList(keys, empty) {
  const container = el('div');
  paginate(container, keys, 10, 'circuits', rows => [
    el('ul', { class: 'relations' }, ...rows.map(key => el('li', {}, linkTo(key)))),
  ], empty);
  return container;
}

function command(text) {
  return el('pre', { tabindex: '0' }, el('code', {}, text));
}

function truthSection(row) {
  if (!row.truth) return null;
  const asInput = index => row.nIn ? index.toString(2).padStart(row.nIn, '0').split('').reverse().join('') : '—';
  const rows = row.truth.map((value, index) => [String(index), asInput(index), value]);
  return detailSection('Truth table', el('p', {}, 'Input and output columns show signal bits least significant first.'),
    table('Outputs by input index', [['Index', true], ['Input bits'], ['Output bits']],
      rows.map(([index, input, output]) => [index, el('code', {}, input), el('code', {}, output)])));
}

function checkSection(row) {
  const args = `${row.processor} ${row.circuit_id}`;
  const explanation = row.truth ?
    'Save the spec as spec.json in the repository root and run the commands from there.' :
    'Provide expected input and output vectors in spec.json and run the commands from the repository root.';
  const children = [el('p', {}, explanation)];
  if (row.truth) {
    const cases = row.truth.map((bits, index) => ({
      in: '0b' + index.toString(2).padStart(row.nIn, '0'),
      out: '0b' + bits.split('').reverse().join(''),
    }));
    const href = 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify({ cases }, null, 2) + '\n');
    children.push(el('a', { href, download: 'spec.json', class: 'button' }, 'Download truth-table spec'));
  }
  children.push(command(`node bin/circuit-ci.js check ${args} --spec spec.json`),
    el('h3', {}, 'Watch for drift'),
    command(`node bin/circuit-ci.js snapshot ${args} --out snapshot.json\nnode bin/circuit-ci.js drift snapshot.json`));
  return detailSection('Test and watch', ...children);
}

function renderDetail(key) {
  const row = data.records.get(key);
  const heading = el('h1', { tabindex: '-1' }, row ? `Circuit ${row.circuit_id}` : 'Circuit unavailable');
  const detail = $('detail');
  const back = el('a', { href: '#catalog' }, '← Back to catalog');
  detail.replaceChildren(back, heading);
  if (!row) {
    detail.append(el('p', {}, 'This address and circuit ID are outside the indexed snapshot.'));
    return heading;
  }

  const truth = truthSection(row);
  const stats = data.processors.get(row.processor_index);
  const bytes = data.identical.get(row.netlist_sha256);
  const same = data.equivalents.get(key)?.designs.find(design => design.netlist_sha256 !== row.netlist_sha256);
  const matching = [];
  if (bytes) {
    matching.push(bytes.first_seen === key ?
      el('li', {}, 'First seen in registration order. The group contains ', format(bytes.size), ' circuits.') :
      el('li', {}, 'Identical bytes as circuit ', linkTo(bytes.first_seen), '.'));
  }
  if (same) matching.push(el('li', {}, 'Same function as circuit ', linkTo(same.members[0]), ' with different bytes.'));

  detail.append(el('p', { class: 'identity mono' }, row.processor), detailSection('Circuit record',
    el('dl', { class: 'record' },
      pair('Function', row.name ?? '—'),
      pair('Processor index', format(row.processor_index)),
      pair('Inputs', format(row.nIn)),
      pair('Outputs', format(row.nOut)),
      pair('State bits', format(row.nState)),
      pair('Gates', format(row.gates)),
      pair('Netlist bytes', format(row.netlist_len)),
      pair('Direct REF / LATCH', `${row.has_ref ? 'Yes' : 'No'} / ${row.has_latch ? 'Yes' : 'No'}`),
      pair('Netlist SHA-256', el('code', {}, row.netlist_sha256), { class: 'wide' })),
    el('p', {}, `This processor has ${format(stats.circuits)} indexed circuits. ${format(stats.first_seen)} were first seen and ${format(stats.later_identical_bytes)} had bytes identical to an earlier circuit.`)),
    detailSection('REF targets', relationList([...new Set(row.ref_targets.map(targetKey))], 'This circuit has no direct REF targets.')),
    detailSection('Dependents', relationList(data.dependents[key], 'No indexed circuit directly references this circuit.')));
  if (matching.length) {
    detail.append(detailSection('Related circuits', el('ul', {}, ...matching),
      el('p', {}, 'Registration order is a proxy for “earlier” and does not prove authorship.')));
  }
  if (truth) detail.append(truth);
  detail.append(checkSection(row));
  return heading;
}

function route() {
  const fragment = window.location.hash;
  const detailMode = fragment.startsWith('#/') && fragment !== '#/';
  const wasDetail = !$('detail').hidden;
  $('home').hidden = detailMode;
  $('detail').hidden = !detailMode;
  if (detailMode) {
    const parts = /^#\/(0x[\da-f]{40})\/(\d+)$/i.exec(fragment);
    const key = parts ? `${parts[1].toLowerCase()}/${parts[2].replace(/^0+(?=\d)/, '')}` : '';
    const heading = renderDetail(key);
    document.title = `${heading.textContent} · TapeOut Circuit Index`;
    heading.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  } else {
    document.title = 'TapeOut Circuit Index · circuit-ci';
    const section = document.getElementById(fragment.slice(1));
    if (section) {
      section.scrollIntoView();
      if (wasDetail && section === $('catalog')) $('query').focus({ preventScroll: true });
    } else if (fragment === '#/') {
      window.scrollTo(0, 0);
      if (wasDetail) $('main').focus({ preventScroll: true });
    }
  }
}

const directory = new URL('../data/', import.meta.url);
async function read(file) {
  const response = await fetch(new URL(file, directory));
  if (!response.ok) throw new Error(`${file} returned HTTP ${response.status}`);
  return response.json();
}

let data;
try {
  const [rows, summary, clusters] = await Promise.all(['index.json', 'summary.json', 'clusters.json'].map(read));
  const equivalents = new Map();
  for (const group of clusters.same_function) {
    for (const design of group.designs) {
      for (const key of design.members) equivalents.set(key, group);
    }
  }
  data = {
    rows,
    records: new Map(rows.map(row => [keyOf(row), row])),
    processors: new Map(clusters.processors.map(row => [row.processor_index, row])),
    identical: new Map(clusters.identical_bytes.map(group => [group.netlist_sha256, group])),
    dependents: clusters.dependents,
    equivalents,
  };
  renderHome(summary, clusters);
  window.addEventListener('hashchange', route);
  route();
} catch (error) {
  $('load-status').textContent = 'The circuit data could not be loaded. Reload the page to try again.';
  console.error(error);
}
