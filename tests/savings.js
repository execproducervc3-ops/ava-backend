// Savings check: each legal saving is worked out by re-running the duty with it applied, and never offers a tariff line
// the classification didn't find plausible. Run: node tests/savings.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'sv-test';
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}) => { const r = await handler({ httpMethod: 'POST', queryStringParameters: { action, ...q }, headers: { 'x-gl-pass': 'owner-test' }, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const r2 = x => Math.round(x * 100) / 100;
const base = (lines, items, extra = {}) => ({ invoice: { number: 'S-1', date: '2026-11-20', currency: 'USD', incoterm: 'FOB', seller: { name: 'SUPPLIER', country: 'US' }, buyer: { name: 'TEST IMPORTER LTD' }, charges: {}, lines, ...(extra.inv || {}) },
  transport: { kind: 'awb', number: 'BQN2504', from: 'Aguadilla', pieces: 3, gross_kg: 410, freight: 310 }, manifest: { manifest_ref: '2026 38', bol_reference: 'BQN2504', packages: 3, package_code: 'PK', gross_kg: 410, location_code: 'AIACS', bol_nature: '23' },
  consigneeCode: 'C0000001', exchangeRate: 2.717, acks: {}, overrides: extra.overrides || {}, items, ...(extra.d || {}) });
const L = (desc, amount, origin) => ({ description: desc, quantity: 1, unit: 'EA', unit_price: amount, amount, origin });

(async () => {
  // CARICOM origin: the saving is exactly what claiming it takes off
  let d = base([L('Claw hammer', 216, 'TT'), L('Screwdriver set', 40, 'CN')], [{ code: '82052000000' }, { code: '82054000000' }]);
  let s = gl.savings(d), o = s.items.find(x => x.kind === 'origin');
  const d2 = JSON.parse(JSON.stringify(d)); d2.acks.pref0 = true;
  ok('CARICOM line: saving offered, with the certificate needed', o && o.line === 0 && /certificate/i.test(o.needs));
  ok('CARICOM saving equals the duty claiming it takes off', o && Math.abs(o.save - r2(gl.prepare(d).assessment.totalDue - gl.prepare(d2).assessment.totalDue)) < 0.01, o && o.save);
  ok('non-CARICOM line: no origin saving', !s.items.some(x => x.kind === 'origin' && x.line === 1));
  ok('once claimed, it is not offered again', !gl.savings(d2).items.some(x => x.kind === 'origin' && x.line === 0));
  // EU goods: EPA rate
  d = base([L('Breeding goats', 500, 'FR')], [{ code: '01022930000' }]);
  o = gl.savings(d).items.find(x => x.kind === 'origin');
  ok('EU line with an EPA rate: offered with EUR.1', o && /EUR\.1/.test(o.needs) && o.save > 0);
  // borderline goods: only the classification's own alternative, only when it is cheaper
  d = base([L('Horses', 1000, 'US')], [{ code: '01012990000', alternative: '01012100000', alt_reason: 'Pure-bred breeding animals if the papers show it' }]);
  o = gl.savings(d).items.find(x => x.kind === 'alternative');
  ok('a cheaper plausible alternative is offered, with its reason, needing the broker\'s own reason', o && o.save > 0 && /Pure-bred/.test(o.detail) && o.needsReason);
  d = base([L('Horses', 1000, 'US')], [{ code: '01012100000', alternative: '01012990000' }]);
  ok('a dearer alternative is not offered', !gl.savings(d).items.some(x => x.kind === 'alternative'));
  d = base([L('Horses', 1000, 'US')], [{ code: '01012990000' }]);
  ok('no alternative from the classification: no lower line suggested', !gl.savings(d).items.some(x => x.kind === 'alternative'));
  // valuation: an unexplained gap below the lines is offered as a discount
  d = base([L('Claw hammer', 216, 'CN'), L('Screwdriver set', 40, 'CN')], [{ code: '82052000000' }, { code: '82054000000' }], { inv: { total: 236 } });
  o = gl.savings(d).items.find(x => x.kind === 'discount');
  ok('invoice total below its lines: discount offered', o && o.apply.set[0][1] === 20 && o.save > 0);
  d.invoice.charges.discount = 20; ok('once the discount is in, it is not offered', !gl.savings(d).items.some(x => x.kind === 'discount'));
  // insurance estimated at 1%
  d = base([L('Claw hammer', 2160, 'CN')], [{ code: '82052000000' }]);
  o = gl.savings(d).items.find(x => x.kind === 'insurance');
  ok('1% insurance estimate: offered as "up to", asking for the premium paid', o && o.upTo && o.apply.fix && o.save > 0);
  d.overrides.insurance = 5; ok('premium declared: not offered', !gl.savings(d).items.some(x => x.kind === 'insurance'));
  // what the broker declined stays declined
  d = base([L('Claw hammer', 216, 'TT')], [{ code: '82052000000' }], { d: { savings: [{ id: 'origin0', status: 'declined' }] } });
  ok('a saving the broker declined is not offered again', !gl.savings(d).items.some(x => x.id === 'origin0'));
  // the total is the sum of what is offered
  d = base([L('Claw hammer', 216, 'TT'), L('Screwdriver set', 40, 'TT')], [{ code: '82052000000' }, { code: '82054000000' }], { inv: { total: 236 } });
  s = gl.savings(d); ok('total possible savings adds up', Math.abs(s.total - r2(s.items.reduce((a, x) => a + (x.save || 0), 0))) < 0.01 && s.items.length >= 3);
  // a concession this importer used before (through the server, which knows the importer)
  await call('procRemember', { importer: 'TEST IMPORTER LTD', code: '4000 211', ref: 'CAB-12' });
  const r = await call('savings', { draft: base([L('Claw hammer', 216, 'CN')], [{ code: '82052000000' }]) });
  ok('a concession this importer used before is pointed out', r.items.some(x => x.kind === 'concession' && /4000 211/.test(x.title) && x.apply.go === 'procedure'));
  const r0 = await call('savings', { draft: base([L('Claw hammer', 216, 'CN')], [{ code: '82052000000' }], { d: { procedure: { cpc: '4000', add: '211' } } }) });
  ok('not pointed out when the entry already has a procedure', !r0.items.some(x => x.kind === 'concession'));
  // a line that names several kinds of goods
  d = base([L('Kitchen pots, knives and plastic containers', 300, 'CN')], [{ code: '73239310000', alternative: '82119290000', alt_reason: 'Knives' }]);
  s = gl.savings(d); o = s.items.find(x => x.kind === 'mixed');
  ok('several kinds of goods on one line: split suggested, with the parts named', o && o.apply.split === 0 && o.apply.parts.length === 3 && /price of each kind/.test(o.needs));
  ok('...and not "move the whole line to the knives line"', !s.items.some(x => x.kind === 'alternative'));
  ok('...and its "up to" figure is not counted in the total', Math.abs(s.total - s.items.filter(x => x.kind !== 'mixed').reduce((a, x) => a + (x.save || 0), 0)) < 0.01 && o.save > 0);
  ok('"assorted" goods: split suggested', gl.savings(base([L('Assorted hardware', 300, 'CN')], [{ code: '82052000000' }])).items.some(x => x.kind === 'mixed'));
  ok('a retail set: no split (a set goes under one line)', !gl.savings(base([L('5-piece knife set', 300, 'CN')], [{ code: '82119100000' }])).items.some(x => x.kind === 'mixed'));
  ok('one kind of goods: no split', !gl.savings(base([L('Claw hammer', 300, 'CN')], [{ code: '82052000000' }])).items.some(x => x.kind === 'mixed'));
  ok('a line already split: not suggested again', !gl.savings(base([{ ...L('knives and forks', 70, 'CN'), split_from: 'Kitchen pots, knives and forks' }], [{ code: '82119100000' }])).items.some(x => x.kind === 'mixed'));
  ok('an unfinished entry gives no savings, without error', gl.savings(base([L('x', 1, 'TT')], [])).items.length === 0);
  console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
