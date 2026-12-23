const L = require('../netlify/functions/legal-core.js');
let ok = 0, bad = 0;
const t = (n, c) => { if (c) ok++; else { bad++; console.log('FAIL', n); } };
const names = q => L.lookup(q).hits.map(h => h.id);

t('criminal code by topic', names('What law covers theft?').includes('criminal-code'));
t('maintenance by topic', names('how do I get child support').includes('maintenance'));
t('chapter number', names('what is chapter 296').includes('national-insurance'));
t('cipo office', names('how do I register a business name').includes('cipo'));
t('land registry', names('where do I search a title deed').includes('land-registry'));
t('nothing for nonsense', names('best pizza in town').length === 0);
t('empty query', L.lookup('').hits.length === 0);

// unreviewed guides/procedures are never shown
const d = { entries: [
  { kind:'guide', id:'g1', title:'Tenancy guide', keywords:['tenant'], summary:'x', source_url:'u', reviewed:false },
  { kind:'procedure', id:'p1', title:'Filing guide', keywords:['filing'], summary:'x', source_url:'u' },
  { kind:'guide', id:'g2', title:'Rent guide', keywords:['rent'], summary:'x', source_url:'u', reviewed:true },
  { kind:'guide', id:'g3', title:'No source', keywords:['nosrc'], summary:'x', reviewed:true } ] };
t('unreviewed guide hidden', L.lookup('tenant', d).hits.length === 0);
t('procedure without review hidden', L.lookup('filing', d).hits.length === 0);
t('reviewed guide shown', L.lookup('rent', d).hits.length === 1);
t('reviewed but no source hidden', L.lookup('nosrc', d).hits.length === 0);

// every shipped entry has a source and a kind
const all = L.load().entries;
t('all entries have source', all.every(e => e.source_url && e.source_label && e.summary && e.title));
t('pending guides are invisible', all.filter(e => (e.kind === 'guide' || e.kind === 'procedure') && e.reviewed !== true).every(e => !L.visible(e)));
t('approved guide returned', names('how do I renew my driver licence').includes('g-driving-licence'));
t('rent', names('can my landlord evict me').includes('rent-laws'));
t('fired', names('I was fired while pregnant').includes('protection-of-employment'));
t('inheritance', names('who inherits when my father dies').includes('administration-of-estates'));
t('consumer act says commencement unconfirmed', /Whether and when it was proclaimed earlier is not confirmed/.test(L.load().entries.find(e => e.id === 'consumer-protection').summary));
t('visitor driving questions find a driving guide first', ['can a tourist drive in St Vincent with a rented car', 'I am visiting, can I use my US licence to drive', 'temporary driving permit for a visitor', 'do I need a licence to drive a rental car as a visitor'].every(q => ['g-driving-licence', 'g-visitor-driving-permit'].includes((L.lookup(q).hits[0] || {}).id)));
t('renting a house still finds the rent laws', (L.lookup('how do I rent a house').hits[0] || {}).id === 'rent-laws');
t('visitor driving permit guide is live and found first for visitor questions', (() => { const e = L.load().entries.find(x => x.id === 'g-visitor-driving-permit'); return e && e.reviewed === true && /EC\$125/.test(e.summary) && /Grenville Street/.test(e.summary) && /six months from the date of issue/.test(e.summary) && /457-1493/.test(e.summary) && /ird\.gov\.vc/.test(e.source_url) && /opposite the Methodist Church Hall/.test(e.summary) && ['where do I get a temporary driving permit as a visitor', 'can a tourist drive in St Vincent with a rented car', 'temporary driving permit for a visitor'].every(q => L.lookup(q).hits.some(h => h.id === 'g-visitor-driving-permit')); })());
t('IRD licence guides are drafts until reviewed, and the old guide no longer quotes the EC$50 learner fee', (() => { const ids = ['g-learner-permit','g-drivers-permit','g-additional-licence-classes','g-international-driving-permit','g-tutor-conductor-permits']; const es = L.load().entries; const old = es.find(x => x.id === 'g-driving-licence'); return ids.every(i => { const e = es.find(x => x.id === i); return e && e.reviewed === false && /ird\.gov\.vc/.test(e.source_url); }) && !/EC\$50/.test(old.summary) && /EC\$125/.test(es.find(x => x.id === 'g-learner-permit').summary); })());
t('unique ids', new Set(all.map(e => e.id)).size === all.length);

const m = L.describeForModel(L.lookup('maintenance act'));
t('rules present', /never legal advice/.test(m) && /does not hold the full text/.test(m));
t('no-hit tells model not to answer from knowledge', /do not answer the law from your own knowledge/.test(L.describeForModel({ hits: [] })));
console.log(bad ? bad + ' failed' : 'legal: all ' + ok + ' pass'); process.exit(bad ? 1 : 0);
