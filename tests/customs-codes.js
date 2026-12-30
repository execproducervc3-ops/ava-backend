// A company's Customs codes: stored on the company, checked, only its admin (or the owner) can change them,
// and they flow into the degroupage file, which must still pass Customs' Awbolds-SVG.xsd.
// Run: node tests/customs-codes.js
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const A = require('../netlify/functions/greenlane-auth.js');
const MB = require('../public/greenlane/manifest-build.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map(), st = { get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, set: async (k, v) => mem.set(k, JSON.stringify(v)), list: async p => [...mem.keys()].filter(k => k.startsWith(p)) };

(async () => {
  await st.set('auth/org/swiftpac', { id: 'swiftpac', name: 'Swift Pac', plan: 'enterprise', active: true });
  await st.set('auth/org/other', { id: 'other', name: 'Other Forwarder', plan: 'enterprise', active: true });
  const owner = { role: 'owner', org: 'main' }, admin = { role: 'admin', org: 'swiftpac' }, broker = { role: 'broker', org: 'swiftpac' }, otherAdmin = { role: 'admin', org: 'other' };
  const codes = { consolidator: 'c0012345', declarant: 'd77', officeAir: 'vcaia', officeSea: 'VCKTN', shedAir: 'aiacs', shedSea: 'KTNCPA', originAir: 'mia', airlines: 'aa, b6 aa', iataFiler: 'SWP#01' };
  const r = await A.setCustomsCodes(st, admin, 'swiftpac', codes);
  ok('company admin saves their codes', r.ok, JSON.stringify(r));
  ok('codes are cleaned to upper case, airlines de-duplicated', r.ok && r.codes.consolidator === 'C0012345' && r.codes.shedAir === 'AIACS' && r.codes.airlines === 'AA, B6');
  ok('owner can save any company', (await A.setCustomsCodes(st, owner, 'other', { officeAir: 'VCAIA' })).ok);
  ok('a broker cannot change them', !!(await A.setCustomsCodes(st, broker, 'swiftpac', codes)).error);
  ok("another company's admin cannot change them", !!(await A.setCustomsCodes(st, otherAdmin, 'swiftpac', codes)).error);
  ok('a bad office code is refused', /5 letters/.test((await A.setCustomsCodes(st, admin, 'swiftpac', { officeAir: 'AIR' })).error || ''));
  ok('a bad airline code is refused', /2-character/.test((await A.setCustomsCodes(st, admin, 'swiftpac', { airlines: 'AAL' })).error || ''));
  ok('a too-long code is refused', /at most 17/.test((await A.setCustomsCodes(st, admin, 'swiftpac', { consolidator: 'X'.repeat(18) })).error || ''));
  const g = await A.getCustomsCodes(st, broker, 'swiftpac');
  ok('a broker can read their own company codes, not edit', g.ok && g.codes.consolidator === 'C0012345' && g.canEdit === false);
  ok("nobody else's company can be read by a company admin", !!(await A.getCustomsCodes(st, otherAdmin, 'swiftpac')).error);

  // into the degroupage, which still validates against Customs' schema
  const c = (await st.get('auth/org/swiftpac')).customs;
  const master = { office: c.officeAir, voyage: 'AA1234', date: '2026-12-30', reference: '001-12345675', loading: 'USMIA', unloading: 'VCAIA', shippingAgent: c.consolidator, company: c.consolidator, declarant: c.declarant, location: c.shedAir };
  const houses = [1, 2].map(i => ({ bol_reference: 'GLA' + i, line_number: i, kind: 'awb', consignee: 'JOHN SMITH', exporter: 'AMAZON.COM', departure_code: 'USMIA', package_code: 'BX', packages: 1, gross_kg: 2, description: 'CLOTHING' }));
  houses[1].location_code = 'BOND9';
  const x = MB.buildDegroupage(master, houses);
  ok('degroupage builds with the codes', x.ok, JSON.stringify(x.error || ''));
  ok('consolidator is the shipping agent on each house', (x.xml.match(/<Shipping_Agent_code>C0012345</g) || []).length === 2);
  ok("the company's air shed fills a house with none", /<Location_code>AIACS</.test(x.xml));
  ok("a house's own shed code wins", /<Location_code>BOND9</.test(x.xml));
  ok('company and declarant codes in the Authorize segment', (x.xml.match(/<Authorize>\s*<Company_code>C0012345<\/Company_code>\s*<Declarant_code>D77<\/Declarant_code>\s*<\/Authorize>/g) || []).length === 2);
  try {
    const f = path.join(os.tmpdir(), `cc-${Date.now()}.xml`); fs.writeFileSync(f, x.xml);
    cp.execSync(`xmllint --noout --schema ${JSON.stringify(path.join(__dirname, 'fixtures/Awbolds-SVG.xsd'))} ${JSON.stringify(f)}`, { stdio: 'pipe' }); fs.unlinkSync(f);
    ok("still validates against Customs' Awbolds-SVG.xsd", true);
  } catch (e) { ok("still validates against Customs' Awbolds-SVG.xsd", false, String(e.stderr || e.message).slice(0, 300)); }
  const none = MB.buildDegroupage({ ...master, company: '', declarant: '' }, houses);
  ok('no codes set: no Authorize segment at all', none.ok && !/<Authorize>/.test(none.xml));
  console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
