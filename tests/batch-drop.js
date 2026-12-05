// Dropping invoices on a batch: each document goes to the entry of the customer it belongs to.
// Run: node tests/batch-drop.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'drop-test';
const fs = require('fs'), path = require('path');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };

const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}) => { const r = await handler({ httpMethod: 'POST', queryStringParameters: { action, ...q }, headers: { 'x-gl-pass': 'owner-test' }, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const { matchDrop, nameScore } = require('../netlify/functions/greenlane-match.js');

// the page's own functions
const page = fs.readFileSync(path.join(__dirname, '../public/greenlane/index.html'), 'utf8');
const grab = re => { const m = page.match(re); if (!m) throw new Error('not found: ' + re); return m[0]; };
const src = [/const nkey = [^\n]*\n/, /const hasV = [^\n]*\n/, /const fillEmpty = [^\n]*\n/, /function partsOf\(I\) \{[\s\S]*?\n\}\n/, /function setParts\(I, P\) \{[\s\S]*?\n\}\n/,
  /const holdItems = [^\n]*\n/, /const NEW_ITEM = [^\n]*\n/, /const placeItems = [^\n]*\n/, /function addToDraft\(d, n, g, label\) \{[\s\S]*?\n\}\n/, /function removeGroup\(d, g\) \{[\s\S]*?\n\}\n/,
  /function merge\(reads\) \{[\s\S]*?\n\}\n/].map(grab).join('\n');
const P = new Function('LineAcks', src + ';return { addToDraft, removeGroup, merge, partsOf }')(require('../public/greenlane/line-acks.js'));

const houses = [
  { key: 'BQN2502', bol_reference: 'BQN2502', consignee: 'GIBSON BUILDING SUPPLIES LTD', consignee_code: 'C0002211', exporter: 'HOME DEPOT', gross_kg: 850 },
  { key: 'BQN2503', bol_reference: 'BQN2503', consignee: 'COREAS HAZELLS INC', consignee_code: 'C0001007', exporter: 'THE BEST BAKER', gross_kg: 2000 },
  { key: 'BQN2504', bol_reference: 'BQN2504', consignee: 'KINGSTOWN HARDWARE', exporter: '', gross_kg: 410 },
  { key: 'BQN2505', bol_reference: 'BQN2505', consignee: 'JOHN SMITH', gross_kg: 12 },
  { key: 'BQN2506', bol_reference: 'BQN2506', consignee: 'MARY SMITH', gross_kg: 30 },
  { key: 'BQN2507', bol_reference: 'BQN2507', consignee: 'PETER JAMES', gross_kg: 5 },
  { key: 'BQN2508', bol_reference: 'BQN2508', consignee: 'PETER JAMES', gross_kg: 40, invoice: 'A1' },
];
const invoice = (number, buyer, lines = [{ description: 'Item', quantity: 1, amount: 10 }], extra = {}) => ({ documents: [{ type: 'invoice' }], invoice: { number, buyer: { name: buyer }, seller: { name: extra.seller || 'SUPPLIER' }, lines, currency: 'USD', charges: {}, ...extra.inv } });

// --- names
ok('names agree in any order, without Ltd/Inc', nameScore('Smith, John A.', 'JOHN SMITH') > 0.95 && nameScore('Gibson Building Supplies', 'GIBSON BUILDING SUPPLIES LTD') > 0.95);
for (const [a, b, same] of [['K John', 'S JOHN', false], ['K John', 'KEVIN JOHN', true], ['J SMITH', 'MARY SMITH', false], ['JOHN B JOHN', 'JOHN JOHN', true], ['JOHN B JOHN', 'JOHN BROWNE', false], ['JENELLE B STRANGER', 'JENELLE BACCHUS', false], ['O. John', 'OTIS JOHN', true], ['JOHN A SMITH', 'JOHN SMITH', true], ['Peter James, P.O. Box 12', 'PETER JAMES', true]])
  ok(`initials: "${a}" ${same ? 'is' : 'is not'} "${b}"`, same ? nameScore(a, b) >= 0.95 : nameScore(a, b) < 0.95);
ok('different people with one shared name are not a match', nameScore('JOHN BROWN', 'JOHN SMITH') < nameScore('JOHN SMITH', 'JOHN SMITH') - 0.4);

// --- matching
{ const m = matchDrop([invoice('INV-77', 'Gibson Building Supplies')], houses).groups[0];
  ok('a customer name goes to its waybill', m.sure && m.house === 'BQN2502', JSON.stringify(m)); }
{ const r = invoice('SP-1', 'Someone Else'); r.invoice.references = ['BQN 2503'];
  const m = matchDrop([r], houses).groups[0];
  ok('the waybill number printed on the invoice wins over the name', m.sure && m.house === 'BQN2503', JSON.stringify(m)); }
{ const r = invoice('X-9', 'C. Hazells'); r.invoice.references = ['C0001007'];
  ok('the customer code places it', matchDrop([r], houses).groups[0].house === 'BQN2503'); }
{ const m = matchDrop([invoice('AMZ-1', 'Smith')], houses).groups[0];
  ok('a surname shared by two customers waits for the operator', !m.sure && !m.house && m.candidates.map(c => c.key).sort().join() === 'BQN2505,BQN2506', JSON.stringify(m)); }
{ const m = matchDrop([invoice('AMZ-2', 'Peter James')], houses).groups[0];
  ok('two waybills for one customer: still asks, the one waiting for its invoice first', !m.sure && m.candidates[0].key === 'BQN2507', JSON.stringify(m)); }
{ const m = matchDrop([invoice('Q-1', 'Nobody Known')], houses).groups[0];
  ok('an unknown customer is not guessed', !m.sure && !m.house && !m.candidates.length); }
{ // pages: 2 pages of one invoice (page 2 has no number or name), then another customer's invoice, a waybill page, an unreadable photo
  const reads = [invoice('HD-100', 'Gibson Building Supplies', [{ description: 'Cement', amount: 100 }]), { documents: [{ type: 'invoice' }], invoice: { lines: [{ description: 'Rebar', amount: 50 }], total: 170 } },
    invoice('K-5', 'Kingstown Hardware'), { documents: [{ type: 'asycuda_waybill' }], manifest: { bol_reference: 'BQN2599', consignee: 'NEW CUSTOMER' } }, null, invoice('HD-100', 'Gibson Building Supplies', [{ description: 'Paint', amount: 20 }])];
  const g = matchDrop(reads, houses).groups;
  const hd = g.find(x => x.label.includes('HD-100'));
  ok('pages of one invoice stay together, even dropped apart', hd && hd.pages.join() === '0,1,5' && hd.house === 'BQN2502', JSON.stringify(g.map(x => [x.pages, x.house])));
  ok('another customer\'s invoice is its own document', g.some(x => x.pages.join() === '2' && x.house === 'BQN2504'));
  ok('a waybill page adds a waybill instead', g.some(x => x.kind === 'waybill' && x.pages.join() === '3'));
  ok('an unreadable photo is reported', g.some(x => x.kind === 'unread' && x.pages.join() === '4')); }
{ const r = { documents: [{ type: 'permit' }], permits: [{ number: 'P-9', importer: 'Kingstown Hardware' }] };
  ok('a permit goes to its importer', matchDrop([r], houses).groups[0].house === 'BQN2504'); }

// --- adding to an entry keeps the broker's work
{ const d = { invoice: { number: 'A1', currency: 'USD', seller: { name: 'S1' }, buyer: { name: 'COREAS HAZELLS INC' }, charges: { external_freight: 10 }, lines: [{ description: 'Bread', amount: 24 }, { description: 'Cake', amount: 68 }] },
    items: [{ code: '19059090000', source: 'broker' }, { code: '19059090000', source: 'broker' }], transport: { number: 'BQN2503' }, manifest: { bol_reference: 'BQN2503' }, permits: [], documents: [] };
  const n1 = { invoice: { number: 'A1', lines: [{ description: 'Cheese', amount: 52 }], total: 144 } };
  P.addToDraft(d, n1, 'g1', 'page 2');
  ok('another page of the same invoice adds its lines to it', !d.invoice.parts && d.invoice.lines.map(l => l.description).join() === 'Bread,Cake,Cheese' && d.invoice.total === 144);
  ok('tariff lines already chosen are kept; the new line waits for a suggestion', d.items[0].code === '19059090000' && d.items[1].code === '19059090000' && d.items[2].code === null);
  const n2 = { invoice: { number: 'B2', currency: 'USD', seller: { name: 'S2' }, charges: { other: 34 }, lines: [{ description: 'Apples', amount: 319 }, { description: 'Bananas', amount: 654 }] }, permits: [{ number: 'P1' }] };
  P.addToDraft(d, n2, 'g2', 'invoice B2');
  ok('a second invoice makes a consolidated entry, each with its own charges', d.invoice.parts.length === 2 && d.invoice.parts[0].charges.external_freight === 10 && d.invoice.parts[1].charges.other === 34 && d.invoice.number === 'A1 / B2');
  ok('lines know their invoice', d.invoice.lines.map(l => l.part).join() === '0,0,0,1,1');
  ok('tariff lines follow their invoice lines', d.items.length === 5 && d.items[0].code === '19059090000' && d.items[3].code === null && d.permits.length === 1);
  P.removeGroup(d, 'g2');
  ok('taking the wrong invoice back out leaves the entry as it was', !d.invoice.parts && d.invoice.number === 'A1' && d.invoice.lines.length === 3 && d.invoice.charges.external_freight === 10 && d.items.length === 3 && d.items[0].code === '19059090000' && !d.permits.length, JSON.stringify(d.invoice));
  P.removeGroup(d, 'g1');
  ok('and the extra page too', d.invoice.lines.map(l => l.description).join() === 'Bread,Cake' && d.items.length === 2); }
{ const d = { invoice: { number: '', lines: [], seller: {}, buyer: { name: 'KINGSTOWN HARDWARE' }, charges: {} }, items: [], manifest: { bol_reference: 'BQN2504' } };
  P.addToDraft(d, { invoice: { number: 'K-5', currency: 'USD', seller: { name: 'ACE' }, buyer: { name: 'Kingstown Hardware Ltd' }, charges: { external_freight: 5 }, lines: [{ description: 'Hammer', amount: 12 }] } }, 'g', 'K-5');
  ok('the first invoice fills an empty entry', d.invoice.number === 'K-5' && d.invoice.seller.name === 'ACE' && d.invoice.buyer.name === 'KINGSTOWN HARDWARE' && d.invoice.lines.length === 1 && !d.items.length);
  P.removeGroup(d, 'g');
  ok('and leaves it empty again when moved away', d.invoice.number === '' && !d.invoice.lines.length && !d.invoice.seller.name); }

(async () => {
  // --- through the server: the shared action, and an entry saved with its invoice marks the waybill "Invoice in"
  const r = await call('batchMatch', { reads: [invoice('INV-77', 'Gibson Building Supplies')], houses });
  ok('the server answers batchMatch', r.status === 200 && r.groups[0].house === 'BQN2502');
  const b = await call('batchSave', { batch: { name: 'T', manifestRef: '2026 38', houses: houses.map(h => ({ ...h, status: 'waiting' })) } });
  const e = await call('save', { entry: { draft: { invoice: { number: 'INV-77', lines: [] } }, status: 'draft', batch: { id: b.id, key: 'BQN2502' }, batchStatus: 'invoice' } });
  const got = await call('batchGet', null, { id: b.id }), h = got.houses.find(x => x.key === 'BQN2502');
  ok('the waybill shows "Invoice in" with its entry', h.status === 'invoice' && h.entryId === e.id && h.invoice === 'INV-77', JSON.stringify(h));
  const L = require('../netlify/functions/greenlane-local.js');
  ok('works offline too (shared action)', L.LOCAL_ACTIONS.includes('batchMatch'));

  // --- the forwarder account / suite number: whoever paid, the ship-to carries the customer's number
  { const H = [...houses.map(h => ({ ...h })), { key: 'SPXT40211', bol_reference: 'SPXT40211', consignee: 'CURTIS MATTHEWS', account: 'SPX 1234', gross_kg: 6 }, { key: 'SPXT40213', bol_reference: 'SPXT40213', consignee: 'KEISHA MATTHEWS', account: 'SPX 1250', gross_kg: 6 }];
    const mum = { documents: [{ type: 'invoice' }], invoice: { number: 'SH-88', buyer: { name: 'Veronica Daniel' }, ship_to: { name: 'Curtis Matthews', address: 'Island Express, Suite SPX-1234, Doral FL' }, seller: { name: 'SHEIN' }, lines: [{ description: 'dresses', quantity: 3, amount: 36 }] } };
    const g = matchDrop([mum], H).groups[0];
    ok('mother-bought invoice placed by the account on the ship-to', g.house === 'SPXT40211' && g.sure && /account number/.test(g.how), JSON.stringify(g));
    const bare = { documents: [{ type: 'invoice' }], invoice: { number: 'SH-89', buyer: { name: 'Veronica Daniel', account: '1250' }, seller: { name: 'SHEIN' }, lines: [{ description: 'shoes', quantity: 1, amount: 20 }] } };
    ok('…the number without its letters', matchDrop([bare], H).groups[0].house === 'SPXT40213');
    const none = { documents: [{ type: 'invoice' }], invoice: { number: 'SH-90', buyer: { name: 'Veronica Daniel' }, seller: { name: 'SHEIN' }, lines: [{ description: 'shoes', quantity: 1, amount: 20 }] } };
    ok('no account, no matching name: left for the broker', matchDrop([none], H).groups[0].house === null); }

  console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
