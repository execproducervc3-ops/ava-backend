// Fuzz the barrel / forwarder (No entry) paperwork: a container of barrels and boxes worked by the agency, with random
// sequences of: set all / set ticked to No entry, switch back to IM4, Paid / Collected (set and clear), phone,
// "told it's ready", Customs result (good and bad values), start an ordinary entry on a waybill, delete a record from
// the Entries list, and stale page saves of the whole batch. Checked after every op against the server's own records:
//  - every No entry waybill points at a No entry record that points back at it (same batch, same waybill)
//  - the waybill's copy of Paid / Collected / phone / told / Customs equals the record's, and its status follows
//    Paid + Collected exactly (waiting, paid, owed, done)
//  - a waybill with money or goods moved (Paid or Collected) is never switched back to an entry
//  - a stale page save never undoes No entry or any of its ticks and details
//  - Customs results are only ever a rounded amount >= 0 (or blank) and C05 / C06 / C07 / C10 (or none)
//  - stats count every No entry record once, and only those; no record is left behind for a waybill that isn't No entry
// Then the printed papers: Bills of Sight and delivery notes for random waybills with hostile text, checked for
// escaping, page count, paid-only delivery notes and the WhatsApp number rules.
// Run: node tests/fuzz-barrels.js [ops] [seed]      (Postgres: node tests/run-in-pg.js tests/fuzz-barrels.js)
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'fuzz-barrels';
const OPS = +process.argv[2] || 3000; let seed = +process.argv[3] || 20261208;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = a => a[Math.floor(rnd() * a.length)];
const some = (a, p) => a.filter(() => rnd() < p);
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
if (!process.env.GL_STORE) { const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } }; }
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}) => { const r = await handler({ httpMethod: body === null ? 'GET' : 'POST', queryStringParameters: { action, ...q }, headers: { 'x-gl-pass': 'owner-test' }, body: JSON.stringify(body || {}) }); return { ...JSON.parse(r.body), http: r.statusCode }; };   // the reply's own "status" (e.g. ne-waiting) must not hide the HTTP code
let fails = 0; const bad = m => { if (fails++ < 15) console.log('FAIL', m); };
const neStatus = ne => ne.paid && ne.collected ? 'ne-done' : ne.paid ? 'ne-paid' : ne.collected ? 'ne-owed' : 'ne-waiting';
const same = (a, b) => JSON.stringify(a || {}) === JSON.stringify(b || {});
const NAMES = ['JOHN SMITH', 'MARY BROWN', "D'ANDRE O'NEIL", 'KEISHA LEWIS <b>', 'PETAL & SONS', 'CURTIS "C" MATTHEWS'];

(async () => {
  const N = 60;
  const houses = Array.from({ length: N }, (_, i) => ({ key: 'H' + (i + 1), line_number: i + 1, bol_reference: 'HBL-' + (1000 + i), master_bol: 'MBL-77', consignee: pick(NAMES) + ' ' + i,
    packages: 1 + Math.floor(rnd() * 3), package_code: pick(['BR', 'BX', 'CT', 'PK']), gross_kg: Math.round(rnd() * 900) / 10, description: pick(['PERSONAL EFFECTS', 'FOOD, CLOTHING', 'HOUSEHOLD GOODS', '<script>x</script>']), location_code: 'CMP' }));
  const s0 = await call('batchSave', { batch: { name: 'BARREL CONTAINER', manifestRef: '2026 412', flight: 'GEEST V88', houses } });
  const bid = s0.id; if (!bid) { console.log('FAIL could not save batch', JSON.stringify(s0)); process.exit(1); }
  let stale = await call('batchGet', null, { id: bid });   // a page copy that gets older and older
  const counts = {};
  const keys = () => houses.map(h => h.key);

  async function check(tag) {
    const b = await call('batchGet', null, { id: bid });
    const ids = new Set();
    for (const h of b.houses) {
      if (h.lane !== 'noentry') continue;
      if (!h.entryId) { bad(`${tag}: ${h.key} No entry without a record`); continue; }
      ids.add(h.entryId);
      const e = await call('get', null, { id: h.entryId });
      if (e.kind !== 'noentry' || e.lane !== 'noentry') bad(`${tag}: ${h.key} record is not No entry (${e.kind}/${e.lane})`);
      if (!e.batch || e.batch.id !== bid || e.batch.key !== h.key) bad(`${tag}: ${h.key} record points elsewhere ${JSON.stringify(e.batch)}`);
      if (!same(h.ne, e.ne)) bad(`${tag}: ${h.key} waybill copy differs from record ${JSON.stringify(h.ne)} vs ${JSON.stringify(e.ne)}`);
      if (h.status !== neStatus(e.ne || {}) || e.status !== h.status) bad(`${tag}: ${h.key} status ${h.status}/${e.status} vs ${neStatus(e.ne || {})}`);
      const c = (e.ne || {}).customs;
      if (c && !((c.assessed === null || (typeof c.assessed === 'number' && c.assessed >= 0 && Math.round(c.assessed * 100) === Math.round(c.assessed * 100 + 0))) && [null, 'C05', 'C06', 'C07', 'C10'].includes(c.concession))) bad(`${tag}: ${h.key} bad Customs result ${JSON.stringify(c)}`);
      if (c && c.assessed !== null && Math.abs(c.assessed * 100 - Math.round(c.assessed * 100)) > 1e-6) bad(`${tag}: ${h.key} unrounded ${c.assessed}`);
      if ((e.ne || {}).phone && /[^\d+ ()-]/.test(e.ne.phone)) bad(`${tag}: ${h.key} phone not cleaned ${e.ne.phone}`);
    }
    const st = await call('stats');
    if (st.noEntry !== ids.size) bad(`${tag}: stats count ${st.noEntry} No entry, waybills show ${ids.size}`);
    return b;
  }

  for (let i = 0; i < OPS; i++) {
    const cur = await call('batchGet', null, { id: bid });
    const ne = cur.houses.filter(h => h.lane === 'noentry'), not = cur.houses.filter(h => h.lane !== 'noentry');
    const r = rnd(); let op;
    if (r < 0.06) { op = 'all'; await call('noEntry', { batchId: bid, keys: keys(), on: true }); }
    else if (r < 0.16) { op = 'ticked'; await call('noEntry', { batchId: bid, keys: some(keys(), 0.15), on: true }); }
    else if (r < 0.24) {   // back to IM4: anything with money or goods moved must stay No entry
      op = 'back'; const pickd = some(ne, 0.2), moved = new Set(pickd.filter(h => h.ne && (h.ne.paid || h.ne.collected)).map(h => h.key));
      const res = await call('noEntry', { batchId: bid, keys: pickd.map(h => h.key), on: false });
      for (const h of res.batch ? res.batch.houses : []) if (moved.has(h.key) && h.lane !== 'noentry') bad(`back: ${h.key} with Paid/Collected was switched back`);
    }
    else if (r < 0.40 && ne.length) { op = 'paid'; const h = pick(ne); await call('noEntryMark', { id: h.entryId, paid: rnd() < 0.8 ? { amount: (Math.round(rnd() * 50000) / 100).toString(), method: pick(['Cash', 'Card']), receipt: 'R' + i } : null }); }
    else if (r < 0.50 && ne.length) { op = 'collected'; const h = pick(ne); await call('noEntryMark', { id: h.entryId, collected: rnd() < 0.8 ? { name: h.consignee } : null }); }
    else if (r < 0.58 && ne.length) { op = 'phone'; const h = pick(ne); await call('noEntryMark', { id: h.entryId, phone: pick(['456-1234', '1 784 456 1234', '+1 (784) 555-0101', 'call me <x>', '']), notified: rnd() < 0.7 ? { via: 'whatsapp' } : null }); }
    else if (r < 0.70 && ne.length) {   // Customs result, sometimes nonsense: a bad amount is refused and changes nothing
      op = 'customs'; const h = pick(ne), before = (await call('get', null, { id: h.entryId })).ne;
      const amt = pick(['85.456', '0', '', '12', 'abc', '-5', '1e9', '199.999']), conc = pick(['C05', 'c06', 'C07', 'C10', 'X99', '']);
      const clear = rnd() < 0.15;
      const res = clear ? await call('noEntryMark', { id: h.entryId, customs: null }) : await call('noEntryMark', { id: h.entryId, customs: { assessed: amt, concession: conc, bos: 'IMS4 ' + i } });
      if (!clear && ['abc', '-5', '1e9'].includes(amt) && res.http !== 400) bad(`customs: bad amount ${amt} accepted`);
      if (!clear && !['abc', '-5', '1e9'].includes(amt) && res.http !== 200) bad(`customs: good amount ${amt} refused`);
      if (clear && (await call('get', null, { id: h.entryId })).ne.customs) bad('customs: clearing left a result behind');
      if (res.http === 400 && !same((await call('get', null, { id: h.entryId })).ne, before)) bad('customs: refused change still changed the record');
    }
    else if (r < 0.76 && not.length) {   // an ordinary entry started on a waybill that needs a broker
      op = 'entry'; const h = pick(not);
      if (!h.entryId) await call('save', { entry: { draft: { invoice: { number: 'INV-' + i, buyer: { name: h.consignee }, lines: [{ description: 'goods', amount: 50, quantity: 1 }] }, items: [{ description: 'goods' }], transport: { kind: 'bl', number: h.bol_reference } }, batch: { id: bid, key: h.key, name: 'BARREL CONTAINER', bol: h.bol_reference }, batchStatus: 'invoice' } });
    }
    else if (r < 0.80 && ne.length) { op = 'delete'; const h = pick(ne); await call('deleteEntry', { id: h.entryId });
      const after = (await call('batchGet', null, { id: bid })).houses.find(x => x.key === h.key);
      if (after.lane || after.entryId || after.ne) bad(`delete: ${h.key} still No entry after its record was deleted`); }
    else {   // a stale page copy saved over the batch (sometimes with the ticks wiped in the page)
      op = 'stale'; const before = await call('batchGet', null, { id: bid });
      const copy = { ...stale, houses: stale.houses.map(h => rnd() < 0.3 ? { ...h, lane: undefined, ne: {} } : h) };
      await call('batchSave', { batch: copy });
      const after = await call('batchGet', null, { id: bid });
      for (const h of before.houses) { const a = after.houses.find(x => x.key === h.key);
        if (h.lane === 'noentry' && (!a || a.lane !== 'noentry' || !same(a.ne, h.ne) || a.entryId !== h.entryId)) bad(`stale: ${h.key} No entry or its details lost`); }
      if (rnd() < 0.3) stale = after;
    }
    counts[op] = (counts[op] || 0) + 1;
    if (i % 25 === 0 || i === OPS - 1) await check(`op ${i} ${op}`);
  }
  const fin = await check('final');

  // ---- the printed papers, built by the page's own functions
  const html = require('fs').readFileSync(require('path').join(__dirname, '../public/greenlane/index.html'), 'utf8');
  const src = html.split(/<script(?![^>]*src)[^>]*>/).slice(1).map(x => x.split('</script>')[0]).join('\n');
  const grab = re => { const m = src.match(re); if (!m) throw new Error('could not find ' + re); return m[0]; };
  const fnSrc = name => { const i = src.indexOf('function ' + name + '('); let d = 0, j = src.indexOf('{', i); for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}' && --d === 0) return src.slice(i, k + 1); } };
  const code = [grab(/const esc2 = [^\n]+/), fnSrc('printPage'), grab(/const neRef = [^\n]+/), grab(/const pkgs = [^\n]+/), fnSrc('docPack'), grab(/const r2row = [^\n]+/), grab(/const C20_MONTHS = [^\n]+/), grab(/const c20Ord = [^\n]+/), grab(/const houseIsAir = [^\n]+/), fnSrc('c20Port'), fnSrc('c20Page'), fnSrc('c20Doc'), fnSrc('pkgLines'), fnSrc('bosPage'), fnSrc('dnBody'), fnSrc('waNumber'), fnSrc('readyText')].join('\n');
  const P = new Function('WHO', 'B', code + '\nreturn { esc2, printPage, docPack, c20Doc, bosPage, dnBody, waNumber, readyText };');
  const WHO = { orgName: 'Agency <img src=x onerror=alert(1)>', name: 'John Smith' };
  const B = { ...fin, name: 'BARREL "12" <DEC>', flight: '<b>V88</b>' };
  const F = P(WHO, B);
  let docs = 0;
  for (let i = 0; i < 300; i++) {
    const list = some(B.houses, 0.1).map(h => ({ ...h, consignee: h.consignee + pick(['', ' <script>alert(1)</script>', ' "quoted"', " o'neil & co"]), marks: pick(['', '<b>BOLD</b>', 'JS & CO']) }));
    if (!list.length) continue;
    const bos = F.c20Doc('Bills of Sight', list.map(F.bosPage));
    // a waybill matched to a registered package prints the sender's checked list, not the manifest's one-line description
    if (list.length) { const h0 = list[0], withPkg = { ...h0, pkg: { id: 'ABC234', number: 'GL-ABC-234', kind: 'barrel', seal: 'S-1', weight: 85, items: [{ item: '<b>Rice</b>', qty: 20, unit: 'lb', value: 18 }, { item: 'Hair dryer', qty: 1, unit: 'each', addedBy: 'shipper' }] } };
      const pb = F.c20Doc('x', [F.bosPage(withPkg)]);
      if (!/1 BARREL SAID TO CONTAIN/.test(pb) || !/20 LB &lt;B&gt;RICE&lt;\/B&gt;/.test(pb) || !/HAIR DRYER \(FOUND BY SHIPPER\)/.test(pb) || !/GREEN LANE GL-ABC-234 · SEAL S-1 · 85 LB/.test(pb) || !/DECLARED VALUE US\$18\.00/.test(pb)) bad('papers: registered package contents missing from its Bill of Sight'); }
    if ((bos.match(/<section/g) || []).length !== list.length) bad(`papers: ${list.length} waybills gave ${(bos.match(/<section/g) || []).length} Bill of Sight pages`);
    if (/<script>alert|<img src=x|<b>BOLD|<b>V88|<DEC>/i.test(bos)) bad('papers: hostile text not escaped in a Bill of Sight');
    if ((bos.match(/FORM C\.20-CUSTOMS/g) || []).length !== list.length || (bos.match(/for Comptroller of Customs and Excise/g) || []).length !== list.length) bad('papers: Bill of Sight is not on Form C.20');
    for (const h of list) if (!bos.includes(F.esc2(String(h.bol_reference).toUpperCase()))) bad(`papers: Bill of Sight for ${h.key} lacks its waybill number`);
    const paid = list.filter(h => h.ne && h.ne.paid);
    if (paid.length) {
      const dn = F.docPack('Delivery note', paid.map(h => ({ title: 'Delivery note', sub: F.esc2(h.consignee), body: F.dnBody(h) })));
      if ((dn.match(/<section/g) || []).length !== paid.length) bad('papers: delivery note pages wrong');
      if (/<script>alert|<img src=x/.test(dn)) bad('papers: hostile text not escaped in a delivery note');
      for (const h of paid) if (!dn.includes('EC$' + Number(h.ne.paid.amount || 0).toFixed(2))) bad(`papers: delivery note for ${h.key} lacks the amount paid`);
    }
    for (const h of list) { const t = F.readyText(h); if (!t.includes(h.bol_reference) || /undefined|null/.test(t)) bad(`ready message wrong: ${t}`); }
    docs += 1;
  }
  const W = { '4561234': '17844561234', '1 784 456 1234': '17844561234', '784-456-1234': '17844561234', '+1 (784) 555-0101': '17845550101', '12': '', '': '', '44 20 7946 0958': '442079460958' };
  for (const [k, v] of Object.entries(W)) if (F.waNumber(k) !== v) bad(`WhatsApp number ${k} -> ${F.waNumber(k)}, expected ${v}`);

  const ne = fin.houses.filter(h => h.lane === 'noentry').length;
  console.log(`ops ${OPS} (${Object.entries(counts).map(([k, v]) => k + ' ' + v).join(', ')}) · ${ne}/${N} No entry at the end · ${docs} paper sets checked`);
  console.log(fails ? `${fails} FAILURES` : 'ALL INVARIANTS HELD');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });
