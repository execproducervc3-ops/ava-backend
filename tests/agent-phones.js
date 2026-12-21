// The phone-number agent: finds numbers people asked for, gaps and changes, and leaves DRAFTS only.
// It never writes to the live phone numbers table; approving does (publishPhoneNumber).
// Run: node tests/agent-phones.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.ANTHROPIC_API_KEY ||= 'k';
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const sp = require.resolve('@supabase/supabase-js');
require.cache[sp] = { id: sp, filename: sp, loaded: true, exports: { createClient: () => ({ from: () => ({}) }) } };
const A = require('../netlify/functions/agent-phones-core.js');

// ---- a tiny in-memory database
function makeDb(tables, opts = {}) {
  const writes = [];
  const T = (n) => (tables[n] ||= []);
  const key = (n, r) => n === 'agent_drafts' ? r.agent + '|' + r.subject : r.id;
  return { writes, from(name) {
    const missing = opts.missing && opts.missing.includes(name);
    const err = { error: { message: `relation "${name}" does not exist` } };
    return {
      select() {
        const f = []; let lim = 1e9;
        const q = {
          eq(c, v) { f.push([c, v]); return q; }, limit(n) { lim = n; return q; },
          maybeSingle: async () => missing ? err : { data: T(name).filter((r) => f.every(([c, v]) => r[c] === v))[0] || null, error: null },
          then: (res) => res(missing ? err : { data: T(name).filter((r) => f.every(([c, v]) => r[c] === v)).slice(0, lim), error: null }),
        };
        return q;
      },
      async upsert(rows, o = {}) {
        if (missing) return err; writes.push([name, 'upsert']);
        for (const r of [].concat(rows)) { const i = T(name).findIndex((x) => key(name, x) === key(name, r)); if (i >= 0) { if (!o.ignoreDuplicates) T(name)[i] = { ...T(name)[i], ...r }; } else T(name).push({ ...r }); }
        return { error: null };
      },
      async insert(r) { if (missing) return err; writes.push([name, 'insert']); T(name).push({ ...r }); return { error: null }; },
      update(patch) { return { eq: async (c, v) => { if (missing) return err; writes.push([name, 'update']); T(name).filter((r) => r[c] === v).forEach((r) => Object.assign(r, patch)); return { error: null }; } }; },
    };
  } };
}

(async () => {
  // ---- phone text
  ok('clean: (784) 456 1234', A.cleanPhone('(784) 456 1234') === '456-1234');
  ok('clean: +1 784-456-1234', A.cleanPhone('+1 784-456-1234') === '456-1234');
  ok('clean: 4561234', A.cleanPhone('4561234') === '456-1234');
  ok('clean: extension', A.cleanPhone('456-1111 extension 300') === '456-1111 ext. 300');
  ok('valid: several numbers and an extension', A.validPhone('456-2975; 458-6366; 456-1111 ext. 550') && A.validPhone('457-3784 or 411') === false && A.validPhone('999 or 911'));
  ok('invalid: words, short, long', !A.validPhone('call me') && !A.validPhone('456-12') && !A.validPhone('4561-2345'));

  // ---- what counts as a usable finding
  const good = { name: 'General Post Office', location: 'Halifax Street, Kingstown', island: 'Saint Vincent', category: 'Government', phone: '456-1234', sources: ['https://www.gov.vc/post'], quote: 'General Post Office, Kingstown: 456-1234' };
  ok('a good finding is accepted and marked official', A.validateNumber(good) && A.validateNumber(good).official === true);
  ok('a number that is not in its quote is refused', A.validateNumber({ ...good, quote: 'General Post Office: 456-9999' }) === null);
  ok('no source is refused', A.validateNumber({ ...good, sources: [] }) === null);
  ok('no quote is refused', A.validateNumber({ ...good, quote: '' }) === null);
  ok('a made-up category is refused', A.validateNumber({ ...good, category: 'Casino' }) === null);
  ok('a non-gov.vc source is allowed but not official', A.validateNumber({ ...good, sources: ['https://example.com/x'] }).official === false);

  // ---- a run
  const tables = {
    unanswered_queries: [
      { query_text: 'phone number: post office', category_guess: 'public_service_phone', resolved: false },
      { query_text: 'phone number: post office', category_guess: 'public_service_phone', resolved: false },
      { query_text: 'best roti in Bequia', category_guess: 'directory', resolved: false },
    ],
    agent_drafts: [], public_services: [],
  };
  const db = makeDb(tables, { missing: ['public_services'] });   // table not set up yet: bundled numbers are used
  const asked = [];
  const research = async (t) => {
    asked.push(t.kind + ':' + (t.text || t.label || t.entry.id));
    if (t.kind === 'miss') return { found: true, entries: [good], notes: 'official page' };
    if (t.kind === 'wanted') return { found: false, notes: 'nothing found' };
    if (t.entry.id === 'ps002') return { found: true, entries: [{ name: 'Police Headquarters', island: 'Saint Vincent', category: 'Police', phone: '457-1999', sources: ['https://police.gov.vc/contact'], quote: 'Police Headquarters 457-1999' }] };
    return { found: false };
  };
  let s = await A.runPhoneNumbers({ limit: 4, recheckCount: 2, db, research });
  ok('researched four, in order: asked-for first, then a gap, then two re-checks', JSON.stringify(asked) === JSON.stringify(['miss:post office', 'wanted:Licensing Authority / Traffic Department (driver\'s licences)', 'recheck:ps001', 'recheck:ps002']) || JSON.stringify(asked) === JSON.stringify(['miss:post office', 'wanted:National Insurance Services (NIS)', 'recheck:ps001', 'recheck:ps002']), asked.join(' | '));
  const drafts = tables.agent_drafts.filter((r) => r.status === 'pending');
  const add = drafts.find((d) => d.payload.action === 'add'), chg = drafts.find((d) => d.payload.action === 'change');
  ok('an add draft for the number people asked for', add && add.payload.phone === '456-1234' && add.payload.asked_count === 2 && add.payload.resolve_gap_text === 'phone number: post office', JSON.stringify(drafts.map((d) => d.subject)));
  ok('a change draft for a re-checked number that moved', chg && chg.payload.existing_id === 'ps002' && chg.payload.current_phone === '457-1211' && chg.payload.phone === '457-1999', JSON.stringify(chg));
  ok('drafts carry sources and the quoted line', drafts.every((d) => d.payload.sources.length && d.payload.quote));
  ok('drafts are on an allowed agent name', drafts.every((d) => d.agent === 'gap_research'));
  ok('the agent never wrote to the live phone numbers table', !db.writes.some((w) => w[0] === 'public_services'));
  ok('asked and wanted items are remembered as closed rows', tables.agent_drafts.some((r) => r.subject === 'asked:postoffice' && r.status === 'rejected') && tables.agent_drafts.some((r) => /^wanted:/.test(r.subject) && r.status === 'rejected'));
  ok('the best roti question was not touched', !asked.some((a) => /roti/.test(a)));
  ok('summary counts', s.researched === 4 && s.drafts === 2, JSON.stringify(s));

  s = await A.runPhoneNumbers({ db, research });
  ok('a second run inside the cool-down does nothing', s.locked === true && s.researched === 0);
  asked.length = 0;
  s = await A.runPhoneNumbers({ db, research, force: true, limit: 4, recheckCount: 2 });
  ok('nothing asked-for is raised twice; the re-check moves on', !asked.some((a) => /post office/.test(a)) && asked.includes('recheck:ps003') && asked.includes('recheck:ps004'), asked.join(' | '));
  ok('no duplicate drafts', new Set(tables.agent_drafts.map((r) => r.subject)).size === tables.agent_drafts.length);

  // a number we already hold under another name is not drafted again; a quote that does not hold the number is dropped
  const t2 = { unanswered_queries: [{ query_text: 'phone number: nemo', category_guess: 'public_service_phone', resolved: false }, { query_text: 'phone number: disaster', category_guess: 'public_service_phone', resolved: false }], agent_drafts: [] };
  const db2 = makeDb(t2, { missing: ['public_services'] });
  const r2 = async (t) => t.text === 'nemo'
    ? { found: true, entries: [{ name: 'Disaster office', island: 'Saint Vincent', category: 'Emergency', phone: '456-2975', sources: ['https://nemo.gov.vc'], quote: 'tel 456-2975' }] }
    : { found: true, entries: [{ name: 'Some office', island: 'Saint Vincent', category: 'Government', phone: '456-7777', sources: ['https://x.gov.vc'], quote: 'tel 456-1111' }] };
  s = await A.runPhoneNumbers({ limit: 2, recheckCount: 0, db: db2, research: r2 });
  ok('a number already held (NEMO) is not drafted again', !t2.agent_drafts.some((r) => r.status === 'pending' && /4562975/.test(r.subject)), JSON.stringify(t2.agent_drafts.map((r) => r.subject)));
  ok('a number missing from its quote is dropped', !t2.agent_drafts.some((r) => r.status === 'pending'), JSON.stringify(s));

  // an error in research does not stop the run
  const t3 = { unanswered_queries: [{ query_text: 'phone number: alpha', category_guess: 'public_service_phone', resolved: false }], agent_drafts: [] };
  s = await A.runPhoneNumbers({ limit: 1, recheckCount: 0, db: makeDb(t3, { missing: ['public_services'] }), research: async () => { throw new Error('search down'); } });
  ok('a failed search is recorded and the run finishes', s.errors.length === 1 && s.researched === 0, JSON.stringify(s));

  // ---- approving
  const live = { public_services: [{ id: 'ps002', name: 'Police Headquarters (PBX operator)', phone: '457-1211', checked: 'verified' }] };
  const ldb = makeDb(live);
  let r = await A.publishPhoneNumber(ldb, add.payload, { name: 'General Post Office, Kingstown' });
  ok('approving an add inserts a To check row with your edits', r.published === 1 && live.public_services.length === 2 && live.public_services[1].name === 'General Post Office, Kingstown' && live.public_services[1].checked === 'to_check' && String(live.public_services[1].id).startsWith('x'), JSON.stringify(live));
  r = await A.publishPhoneNumber(ldb, chg.payload, { phone: '457-1999' });
  ok('approving a change updates the number and resets it to To check', r.published === 1 && live.public_services[0].phone === '457-1999' && live.public_services[0].checked === 'to_check');
  r = await A.publishPhoneNumber(ldb, add.payload, { phone: 'not a number' });
  ok('an edited-bad number is refused', r.status === 400);
  r = await A.publishPhoneNumber(makeDb({}, { missing: ['public_services'] }), add.payload, {});
  ok('no table gives a clear 409', r.status === 409 && /public-services\.sql/.test(r.error), JSON.stringify(r));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed:', e.stack); process.exit(1); });
