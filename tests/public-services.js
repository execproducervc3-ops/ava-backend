// The bundled public-service phone numbers: every entry is complete, and plain questions find the right office.
// Run: node tests/public-services.js
const assert = require('assert');
const core = require('../netlify/functions/public-services-core.js');
const { searchPublicServices, DATA } = core;
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const names = (q, i) => searchPublicServices(q, i).results.map((r) => r.name);

ok('321 entries', DATA.entries.length === 321 && DATA.count === 321);
ok('every entry has name, phone, category, island', DATA.entries.every((e) => e.name && e.phone && e.category && e.island));
ok('every phone has digits', DATA.entries.every((e) => /\d{3}-?\d{3,4}|^\d{3}( or |$)/.test(e.phone)));
ok('ids unique', new Set(DATA.entries.map((e) => e.id)).size === 321);
ok('NEMO found by acronym', names('NEMO')[0].includes('NEMO'), names('NEMO').join('|'));
ok('NEMO by what it does', names('disaster management office')[0].includes('NEMO'), names('disaster management office').join('|'));
ok('Customs in Bequia', names('customs bequia')[0] === 'Customs & Excise, Bequia (sea port)', names('customs bequia').join('|'));
ok('police station Georgetown only that one', names('police station Georgetown').length === 1 && names('police station Georgetown')[0] === 'Police Station, Georgetown', names('police station Georgetown').join('|'));
ok('ambulance gives emergency first', names('ambulance')[0].startsWith('Emergency'), names('ambulance').join('|'));
ok('999 gives emergency', names('999')[0].startsWith('Emergency'), names('999').join('|'));
ok('water authority', names('water authority')[0].includes('CWSA'), names('water authority').join('|'));
ok('electricity Union Island', names('electricity', 'Union Island')[0] === 'VINLEC, Union Island', names('electricity', 'Union Island').join('|'));
ok('tax office', names('tax')[0].startsWith('Inland Revenue'), names('tax').join('|'));
ok('company registry finds CIPO', names('company registry')[0].includes('CIPO'), names('company registry').join('|'));
ok("what's the number for the passport office", names("what's the number for the passport office")[0].startsWith('Passport'), names("what's the number for the passport office").join('|'));
ok('JF Mitchell on Bequia', DATA.entries.find((e) => e.name.startsWith('J.F. Mitchell')).island === 'Bequia');
ok('licensing office is found, on Grenville Street', /Licensing Office/.test(names('licensing office')[0] || '') && names("driver's licence office").some((n) => /Licensing Office/.test(n)) && !DATA.entries.some((e) => /Halifax Street/.test(e.location) && /^Inland Revenue Department \(Comptroller\)/.test(e.name)));
ok('missingStarters compares ids, not counts', (() => { const some = DATA.entries.slice(0, 5); const manual = Array.from({ length: 400 }, (_, i) => ({ id: 'x' + i })); return core.missingStarters(some).length === DATA.entries.length - 5 && core.missingStarters(DATA.entries).length === 0 && core.missingStarters(manual.concat(DATA.entries.filter((e) => e.id !== 'ps322'))).map((e) => e.id).join() === 'ps322'; })());
ok('result cap is 8', searchPublicServices('police').results.length === 8 && searchPublicServices('police').total > 8);
ok('nonsense finds nothing', searchPublicServices('zzzqqq').results.length === 0);
ok('empty query is handled', searchPublicServices('what is the number').results.length === 0);
ok('no residential-style entries', DATA.entries.every((e) => !/residen|home phone/i.test(e.name)));

// The live list: the table when it has rows, bundled numbers otherwise; hidden and wrong rows never used.
const fake = (res) => ({ from: () => ({ select: () => ({ limit: async () => res }) }) });
const row = (o) => ({ id: 'r' + Math.random(), island: 'Saint Vincent', location: null, note: null, aliases: [], status: 'active', checked: 'to_check', category: 'Government', ...o });
(async () => {
  core.resetCache();
  let r = await core.lookup('nemo', null, fake({ data: [row({ name: 'NEMO test office', phone: '111-1111', aliases: ['nemo'] }), row({ name: 'NEMO hidden', phone: '222-2222', aliases: ['nemo'], status: 'hidden' }), row({ name: 'NEMO wrong', phone: '333-3333', aliases: ['nemo'], checked: 'wrong' })], error: null }));
  ok('table rows replace the bundled numbers', r.results.length === 1 && r.results[0].phone === '111-1111', JSON.stringify(r.results.map((x) => x.name)));
  core.resetCache();
  r = await core.lookup('nemo', null, fake({ data: null, error: { message: 'relation "public_services" does not exist' } }));
  ok('missing table falls back to the bundled numbers', r.results.length && r.results[0].name.includes('NEMO'));
  core.resetCache();
  r = await core.lookup('nemo', null, fake({ data: [], error: null }));
  ok('empty table falls back to the bundled numbers', r.results.length && r.results[0].name.includes('NEMO'));
  core.resetCache();
  r = await core.lookup('nemo', null, { from: () => { throw new Error('network'); } });
  ok('a thrown error falls back too', r.results.length && r.results[0].name.includes('NEMO'));
  const txt = core.describeForModel(searchPublicServices('police station Georgetown'));
  ok('model text has the number and the rules', txt.includes('458-6229') && /Never invent/.test(txt) && /999 or 911/.test(txt));
  ok('no-match text says not to guess', /Do not guess/.test(core.describeForModel(searchPublicServices('zzzqqq'))));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
