// Does an invoice belong to this shipment? Goods belong to the account holder on the waybill, not to whoever paid, so a
// different name on the invoice is only noted. It stops when the invoice points to another shipment: another waybill's
// number or customer code is on it, it's made out to another customer on the same manifest, or it's already on another entry.
// Run: node tests/invoice-owner.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const OTHERS = [{ bol: 'SPXT40212', consignee: 'Petal Daniel', code: 'C7221440', account: 'SPX 2290' }, { bol: 'SPXT40213', consignee: 'Keisha Matthews', code: 'C6821540' }];
const draft = (buyer, extra = {}, o = {}) => ({ consigneeCode: 'C4276498', exchangeRate: 2.717, acks: {}, overrides: {}, _others: OTHERS,
  transport: { kind: 'awb', number: 'SPXT40211', consignee: 'Curtis Matthews', freight: 96.52 }, manifest: { bol_reference: 'SPXT40211', consignee: 'Curtis Matthews', departure_code: 'USMIA', location_code: 'AIRPT', packages: 1 },
  invoice: { number: 'AMZ-1', currency: 'USD', incoterm: 'FOB', seller: { name: 'AMAZON.COM', country: 'US' }, buyer, charges: {}, lines: [{ description: 'cosmetics', quantity: 1, amount: 40, origin: 'US' }], ...extra },
  items: [{ code: '33049900000' }], ...o });
const P = d => gl.prepare(d).checks, stop = d => P(d).find(c => c.level === 'stop' && /^invwho-/.test(c.id || '')), note = d => P(d).find(c => c.level === 'ok' && /account holder/.test(c.msg));

ok('a relative or another account name is only noted', !stop(draft({ name: 'Marlene Joseph' })) && /made out to Marlene Joseph; the goods are entered for the account holder, Curtis Matthews \(C4276498\)/.test((note(draft({ name: 'Marlene Joseph' })) || {}).msg || ''));
ok('the account holder\'s own name: no note', !stop(draft({ name: 'CURTIS MATTHEWS' })) && !note(draft({ name: 'Matthews, Curtis' })));
ok('made out to another customer on the manifest: asked', /made out to "Petal Daniel", who has waybill SPXT40212 on this manifest; this waybill is Curtis Matthews's/.test((stop(draft({ name: 'Petal Daniel' })) || {}).msg || ''));
ok('…a shared surname with another customer on it too', !!stop(draft({ name: 'Keisha Matthews' })));
ok('another waybill\'s number on the invoice: asked', /shows waybill SPXT40212, which is Petal Daniel's waybill/.test((stop(draft({ name: 'Island Express Freight', address: 'SPXT40212 8400 NW 25th St Doral' })) || {}).msg || ''));
ok('another customer\'s code on the invoice: asked', /customer code of Keisha Matthews/.test((stop(draft({ name: 'Island Express Freight', account: 'C6821540' })) || {}).msg || ''));
ok('this waybill on the invoice settles it, whatever the name', !stop(draft({ name: 'Petal Daniel', account: 'SPXT40211' })));
ok('this customer\'s code on the invoice settles it', !stop(draft({ name: 'Petal Daniel', account: 'C4276498' })));
ok('already on another entry: asked', /already on the entry for Petal Daniel \(waybill SPXT40212\)/.test((stop(draft({ name: 'Curtis Matthews' }, {}, { _dupes: [{ id: 'x', invoice: 'AMZ-1', importer: 'Petal Daniel', waybill: 'SPXT40212' }] })) || {}).msg || ''));
ok('…found among several invoice numbers', !!stop(draft({ name: 'Curtis Matthews' }, {}, { _dupes: [{ id: 'x', invoice: 'Z-9 / AMZ-1', importer: 'Petal Daniel' }] })));
const single = draft({ name: 'Petal Daniel' }); delete single._others;
ok('a single entry (no manifest list): a different name is only noted', !stop(single) && !!note(single));
const nd = draft({ name: 'Petal Daniel' }); delete nd.manifest.consignee; delete nd.transport.consignee;
ok('no consignee on the waybill: still caught by the manifest list', !!stop(nd));
const ackd = draft({ name: 'Petal Daniel' }), s1 = stop(ackd); ackd.acks[s1.id] = true;
ok('the broker can say it belongs here', !stop(ackd) && P(ackd).some(c => c.id === s1.id && c.level === 'ok'));
const other = draft({ name: 'Keisha Matthews' }); other.acks[s1.id] = true;
ok('…which doesn\'t wave through a different one', !!stop(other));
ok('who the invoice is made out to is checked on a batch entry', !!stop(draft({ name: 'Curtis Matthews' }, { invoice_buyer: { name: 'Petal Daniel' } })));
const two = draft({ name: 'Curtis Matthews' }, { parts: [{ number: 'A1', buyer: { name: 'Marlene Joseph' } }, { number: 'B2', buyer: { name: 'Petal Daniel' } }] });
const st2 = P(two).filter(c => c.level === 'stop' && /^invwho-/.test(c.id || ''));
ok('several invoices: only the one pointing elsewhere is asked about', st2.length === 1 && /Invoice B2/.test(st2[0].msg) && st2[0].about && st2[0].about.invoice === 'B2', JSON.stringify(st2.map(c => c.msg)));
const acctD = (buyer, extra) => { const d = draft(buyer, extra); d.manifest.account = 'SPX 1234'; return d; };
ok('mother buys, ships to the customer\'s suite: settled by the account number', !stop(acctD({ name: 'Petal Daniel' }, { ship_to: { name: 'Curtis Matthews', address: 'Island Express, Suite SPX-1234, 8400 NW 25th St, Doral FL' } })));
ok('…the suite number written without its letters', !stop(acctD({ name: 'Petal Daniel' }, { ship_to: { address: 'Suite 1234, Doral FL' } })));
ok('another customer\'s account on the invoice: asked', /shows account SPX 2290 of Petal Daniel/.test((stop(draft({ name: 'Marlene Joseph' }, { ship_to: { address: 'Island Express, SPX2290, Doral FL' } })) || {}).msg || ''));
console.log(out.filter(l => l.startsWith('FAIL')).join('\n')); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
