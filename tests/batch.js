// Batch mode and several invoices per waybill (consolidated cargo).
// Checked against Swift Pac's sample (manifest 2026 38, waybill BQN2503, Vincy Aviation worksheet, Dec 2026).
// Run: node tests/batch.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'batch-test';
const fs = require('fs'), path = require('path');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };

// a stand-in for Netlify Blobs, so the real handler runs
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}, h = { 'x-gl-pass': 'owner-test' }) => { const r = await handler({ httpMethod: 'POST', queryStringParameters: { action, ...q }, headers: h, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };

// the page's merge(), taken from the page itself
const page = fs.readFileSync(path.join(__dirname, '../public/greenlane/index.html'), 'utf8');
const merge = new Function(page.match(/function merge\(reads\) \{[\s\S]*?\n\}\n/)[0] + ';return merge')();

const L = (d, q, a, o, kg, part) => ({ description: d, quantity: q, unit: 'EA', amount: a, unit_price: +(a / q).toFixed(2), origin: o, net_kg: kg, ...(part !== undefined ? { part } : {}) });
const sample = () => ({ invoice: { number: 'FAK 12200 / DOCK644', currency: 'USD', incoterm: 'FOB', seller: { name: 'THE BEST BAKER', country: 'US' }, buyer: { name: 'COREAS HAZELLS INC' }, charges: {},
    parts: [{ number: 'FAK 12200', date: '2023-12-21', currency: 'USD', charges: { external_freight: 36.88, internal_freight: 97.45 } }, { number: 'DOCK644', date: '2026-01-07', currency: 'USD', charges: { other: 34, internal_freight: 110 } }],
    lines: [L('Bread', 1, 24.43, 'US', 321, 0), L('French cake', 1, 67.91, 'FR', 170, 0), L('German cheese', 1, 52.11, 'DE', 200, 0), L('Apples', 5, 319, 'CN', 7.21, 1), L('Bananas', 218, 654, 'CN', 240.54, 1), L('Mangoes', 145, 290, 'CN', 175.62, 1)] },
  transport: { kind: 'awb', number: 'BQN2503', from: 'Aguadilla', pieces: 5, gross_kg: 2000, freight: 1220, carrier: 'AMERIJET', nationality: 'US' },
  manifest: { manifest_ref: '2026 38', bol_reference: 'BQN2503', packages: 5, package_code: 'CT', gross_kg: 2000, location_code: 'ARGYLE AIR CARGO SHED', consignee_code: 'C0001007', bol_nature: '23', marks: 'COREAS TRADING INC SVG' },
  permits: [{ number: 'TEST-P1', type: 'Import permit', goods: [] }], documents: [{ type: 'certificate' }],
  exchangeRate: 2.717, acks: {}, overrides: {},
  items: ['19059090000', '19059090000', '04069000900', '08081000000', '08039011000', '08045020000'].map(code => ({ code, source: 'broker', confidence: 1 })) });
const settle = d => { let p = gl.prepare(d); for (const c of p.checks) if (c.level === 'check' && c.ack) d.acks[c.id] = true; return gl.prepare(d); };

(async () => {
  // --- several invoices on one waybill: each invoice's charges on its own goods
  const d = sample(), p = settle(d);
  const vals = gl.foldParts(d).invoice.lines.map(l => l.amount), sheet = [47.15, 131.06, 100.57, 355.37, 728.57, 323.06];
  ok('item values match the broker worksheet', vals.every((v, i) => Math.abs(v - sheet[i]) < 0.005), vals.join(' '));
  ok('waybill freight used, invoice extras not counted twice', p.costs.externalFreight === 1220 && Math.abs(p.costs.inInvoice.insurance - 29.05) < 0.02 && p.costs.currency.insurance === 'XCD', JSON.stringify(p.costs));
  ok('C&F as the worksheet (2,905.78)', Math.abs(vals.reduce((s, v) => s + v, 0) + 1220 - 2905.78) < 0.01);
  ok('no stops on the sample', p.ready && p.stops === 0, p.checks.filter(c => c.level === 'stop').map(c => c.msg).join(' | '));
  ok('one IV05 per invoice in the XML', /FAK 12200[\s\S]*DOCK644/.test(p.xml) && (p.xml.match(/<Attached_document_code>IV05</g) || []).length === 2);
  ok('consignee code and shed name from the ASYCUDA waybill', /<Consignee_code>C0001007</.test(p.xml) && /<Location_of_goods>AIACS</.test(p.xml));
  ok('place of loading Aguadilla -> PRBQN', /<Code>PRBQN</.test(p.xml));
  ok('the broker is told how charges were handled', p.checks.some(c => c.level === 'ok' && /2 invoices on this waybill/.test(c.msg)));
  const mixed = sample(); mixed.invoice.parts[1].currency = 'EUR';
  ok('invoices in different currencies stop', gl.prepare(mixed).checks.some(c => c.level === 'stop' && /different currencies/.test(c.msg)));
  const single = sample(); delete single.invoice.parts; single.invoice.lines.forEach(l => delete l.part); single.invoice.charges = { other: 278.33 };
  ok('one invoice: charges shared over all lines as before', settle(single).ready && Math.abs(gl.foldParts(single).invoice.lines[0].amount - 24.43) < 0.005);
  // duty differs from spreading everything evenly, because cheese (5%) and fruit (40%) carry different extras
  ok('keeping charges per invoice changes the duty', Math.abs(settle(single).assessment.totalDue - p.assessment.totalDue) > 1);

  // --- the valuation worksheet, in the brokers' layout, from the same figures as the XML
  const esc = page.match(/const esc2 = [^\n]*\n/)[0], ws = page.match(/function worksheetHtml\(d, p\) \{[\s\S]*?\n\}\n/)[0];
  const sheetHtml = new Function('WHO', esc + ws + ';return worksheetHtml')({ orgName: 'Swift Test' })(d, p);
  for (const [lbl, v] of [['cost', '1,685.78'], ['freight', '1,220.00'], ['C&F', '2,905.78'], ['bread value', '47.15'], ['bananas value', '728.57'], ['total due', p.assessment.totalDue.toLocaleString('en-US', { minimumFractionDigits: 2 })]]) ok(`worksheet shows ${lbl} ${v}`, sheetHtml.includes(`>${v}<`));
  ok('worksheet HS codes in the dotted form', sheetHtml.includes('1905.90.90.000') && sheetHtml.includes('0803.90.11.000'));
  ok("worksheet carries the company's name", sheetHtml.includes('Swift Test — Valuation worksheet'));

  // --- reading: photos of two invoices stay two invoices, whatever order they were read in
  const inv1 = { invoice: { number: 'FAK 12200', currency: 'USD', seller: { name: 'THE BEST BAKER' }, lines: [L('Bread', 1, 24.43, 'US')], charges: { internal_freight: 97.45 } }, documents: [{ type: 'invoice' }] };
  const inv2 = { invoice: { number: 'DOCK644', currency: 'USD', seller: { name: 'DOLE FARMS' }, lines: [L('Apples', 5, 319, 'CN')], charges: { other: 34 } }, documents: [{ type: 'invoice' }] };
  const page2 = { invoice: { number: null, lines: [L('Mangoes', 145, 290, 'CN')], charges: { internal_freight: 110 } }, documents: [{ type: 'invoice' }] };
  const a = merge([inv1, inv2, page2].map(x => JSON.parse(JSON.stringify(x)))), b = merge([inv2, page2, inv1].map(x => JSON.parse(JSON.stringify(x))));
  ok('two invoices read as two', (a.invoice.parts || []).length === 2, JSON.stringify(a.invoice.parts));
  ok('second page joins its own invoice', a.invoice.lines.filter(l => l.part === a.invoice.parts.findIndex(x => x.number === 'DOCK644')).length === 2);
  ok('each invoice keeps its own charges', a.invoice.parts.find(x => x.number === 'DOCK644').charges.internal_freight === 110 && a.invoice.parts.find(x => x.number === 'FAK 12200').charges.internal_freight === 97.45);
  ok('reading order makes no difference', JSON.stringify(a.invoice) === JSON.stringify(b.invoice));
  const sameInv = merge([inv1, { ...JSON.parse(JSON.stringify(inv1)), invoice: { ...inv1.invoice, lines: [L('Cake', 1, 10, 'FR')], charges: {} } }]);
  ok('two pages of one invoice stay one invoice', !sameInv.invoice.parts && sameInv.invoice.lines.length === 2);

  // --- batches on the server
  const s1 = await call('batchSave', { batch: { name: 'FX877 · 2026 38', manifestRef: '2026 38', flight: 'FX877', houses: [{ key: 'BQN2502', bol_reference: 'BQN2502', consignee: 'GIBSON BUILDING SUPPLIES', status: 'waiting' }, { key: 'BQN2503', bol_reference: 'BQN2503', consignee: 'COREAS HAZELLS INC', consignee_code: 'C0001007', status: 'waiting' }] } });
  ok('batch saved', s1.status === 200 && s1.id);
  const e1 = await call('save', { entry: { draft: sample(), totalDue: p.assessment.totalDue, status: 'draft', batch: { id: s1.id, key: 'BQN2503' }, batchStatus: 'ready' } });
  const g1 = await call('batchGet', null, { id: s1.id }); const h3 = g1.houses.find(h => h.key === 'BQN2503');
  ok('saving an entry marks its waybill in the batch', h3.entryId === e1.id && h3.status === 'ready' && h3.totalDue === p.assessment.totalDue, JSON.stringify(h3));
  const s2 = await call('batchSave', { batch: { ...s1.batch, houses: s1.batch.houses } });   // an older copy of the batch, without the entry link
  ok('re-saving an older copy keeps the entry link', s2.batch.houses.find(h => h.key === 'BQN2503').entryId === e1.id);
  const x1 = await call('batchXml', { id: s1.id });
  ok('bulk XML: one file per started waybill', x1.files.length === 1 && x1.files[0].bol === 'BQN2503' && x1.files[0].ready && /<ASYCUDA/.test(x1.files[0].xml), JSON.stringify(x1.files.map(f => f.bol)));
  const lst = await call('batchList', {}); const row = lst.batches.find(b => b.id === s1.id);
  ok('batch list counts started and ready', row && row.houses === 2 && row.started === 1 && row.ready === 1, JSON.stringify(row));
  const logs = [...mem.keys()].filter(k => k.startsWith('log/') && k.includes('~export~'));
  ok('downloads are counted for the Monitor', logs.length === 1);
  // a company user only sees their own company's batches
  const A = require('../netlify/functions/greenlane-auth.js'); const st = gl.store(fakeStore); const owner = { email: 'owner', name: 'o', org: 'main', role: 'owner' };
  await A.createOrg(st, owner, { name: 'Batch Co' }); const u = await A.createUser(st, owner, { org: 'batch-co', email: 'b@batch.test', name: 'B' });
  const tok = (await call('signin', { email: 'b@batch.test', password: u.tempPassword }, {}, {})).token;
  const own = await call('signin', { email: 'someone@gmail.com', password: 'owner-test' }, {}, {});
  ok('admin password with an email typed: signs in as admin', own.status === 200 && own.owner === true && !own.token);
  const bad = await call('signin', { email: 'someone@gmail.com', password: 'not-it' }, {}, {});
  ok('wrong password with an email: still refused', bad.status === 401 && /Wrong email or password/.test(bad.error));
  ok('a company user still gets their own session', !!tok);
  await call('password', { old: u.tempPassword, new: 'batch-co-password' }, {}, { 'x-gl-session': tok });
  const other = await call('batchList', {}, {}, { 'x-gl-session': tok });
  ok("another company can't see the batch", other.status === 200 && other.batches.length === 0, JSON.stringify(other));
  const peek = await call('batchGet', null, { id: s1.id }, { 'x-gl-session': tok });
  ok("another company can't open it by id", !peek.houses);
  const del = await call('deleteEntry', { id: e1.id });
  const g2 = await call('batchGet', null, { id: s1.id }), h3b = g2.houses.find(h => h.key === 'BQN2503');
  ok('deleting an entry frees its waybill in the batch', del.ok && !h3b.entryId && h3b.status === 'waiting' && (await call('get', null, { id: e1.id })).error === 'not found', JSON.stringify(h3b));
  const e1b = await call('save', { entry: { draft: sample(), totalDue: 1, status: 'draft', batch: { id: s1.id, key: 'BQN2503' }, batchStatus: 'ready' } });
  ok("another company can't delete it", (await call('deleteEntry', { id: e1b.id }, {}, { 'x-gl-session': tok })).status === 404 && !!(await call('get', null, { id: e1b.id })).draft);
  await call('batchDelete', { id: s1.id });
  ok('batch deleted, with the entry made from it', !(await call('batchGet', null, { id: s1.id })).houses && !(await call('get', null, { id: e1b.id })).draft);

  console.log(out.join('\n')); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
