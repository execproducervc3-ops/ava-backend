// An invoice added to an entry has to be that customer's: its buyer is checked against the waybill's consignee.
// Run: node tests/invoice-owner.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const draft = (buyer, extra = {}) => ({ consigneeCode: 'C4276498', exchangeRate: 2.717, acks: {}, overrides: {},
  transport: { kind: 'awb', number: 'SPXT40211', consignee: 'Curtis Matthews', freight: 96.52 }, manifest: { bol_reference: 'SPXT40211', consignee: 'Curtis Matthews', departure_code: 'USMIA', location_code: 'AIRPT', packages: 1 },
  invoice: { number: 'AMZ-1', currency: 'USD', incoterm: 'FOB', seller: { name: 'AMAZON.COM', country: 'US' }, buyer, charges: {}, lines: [{ description: 'cosmetics', quantity: 1, amount: 40, origin: 'US' }], ...extra },
  items: [{ code: '33049900000' }] });
const stop = d => gl.prepare(d).checks.find(c => c.level === 'stop' && /made out to/.test(c.msg));
ok('another customer\'s invoice is stopped', !!stop(draft({ name: 'Kerwin Hadaway' })), '');
ok('…and says both names', /Kerwin Hadaway.*Curtis Matthews/.test((stop(draft({ name: 'Kerwin Hadaway' })) || {}).msg || ''));
ok('the right customer passes', !stop(draft({ name: 'CURTIS MATTHEWS' })));
ok('name the other way round passes', !stop(draft({ name: 'Matthews, Curtis A.' })));
ok('same surname, different person is stopped', !!stop(draft({ name: 'Keisha Matthews' })));
ok('forwarder address with the customer\'s name passes', !stop(draft({ name: 'Island Express Freight', address: 'Curtis Matthews, 8400 NW 25th St, Doral FL' })));
ok('waybill number on the invoice passes', !stop(draft({ name: 'Island Express Freight', account: 'SPXT40211' })));
ok('customer code on the invoice passes', !stop(draft({ name: 'C. M. Enterprises', account: 'C4276498' })));
ok('no buyer read: nothing to compare', !stop(draft({})));
const nd = draft({ name: 'Kerwin Hadaway' }); delete nd.manifest.consignee; delete nd.transport.consignee;
ok('no consignee on the waybill: nothing to compare', !stop(nd));
const ackd = draft({ name: 'Kerwin Hadaway' }); const s1 = stop(ackd); ackd.acks[s1.id] = true;
ok('the broker can say it is the right invoice', !stop(ackd) && gl.prepare(ackd).checks.some(c => c.id === s1.id && c.level !== 'stop'));
const other = draft({ name: 'Petal Daniel' }); other.acks[s1.id] = true;
ok('…which doesn\'t wave through a different wrong invoice', !!stop(other));
const two = draft({ name: 'Curtis Matthews' }, { parts: [{ number: 'A1', buyer: { name: 'Curtis Matthews' } }, { number: 'B2', buyer: { name: 'Glenroy Williams' } }] });
ok('several invoices: the odd one out is named', /Invoice B2 is made out to "Glenroy Williams"/.test((stop(two) || {}).msg || ''), JSON.stringify(stop(two)));
const ib = draft({ name: 'Curtis Matthews' }, { invoice_buyer: { name: 'Petal Daniel' } });
ok('an invoice put on a batch waybill is checked by who it is made out to', /made out to "Petal Daniel"/.test((stop(ib) || {}).msg || ''));
console.log(out.filter(l => l.startsWith('FAIL')).join('\n')); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
