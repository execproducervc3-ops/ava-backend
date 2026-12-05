// Party signals: the marker list, the checks on the AI's answer, and that both parties are treated the same. No network.
process.env.ANTHROPIC_API_KEY = 'x'; process.env.PULL_CHECK_ENABLED = 'on';
const P = require('../netlify/functions/pull-check-political.js');
const PC = require('../netlify/functions/pull-check.js')._test;
const fx = require('./fixtures/pull-check-mirror-pairs.json');
let pass = 0, fail = 0; const fails = [];
const ok = (n, c, info = '') => { c ? pass++ : (fail++, fails.push(n + (info ? ' — ' + info : ''))); };

// ---- the list is built the same way for both parties
const k1 = Object.keys(P.PARTIES.NDP).sort().join(), k2 = Object.keys(P.PARTIES.ULP).sort().join();
ok('both parties described with the same kinds of markers', k1 === k2, k1 + ' vs ' + k2);
for (const p of ['NDP', 'ULP']) for (const f of ['names', 'leaders', 'slogans', 'sites', 'colours']) ok(`${p} has ${f}`, P.PARTIES[p][f].length >= 1);
ok('slogans listed for both within a small gap', Math.abs(P.PARTIES.NDP.slogans.length - P.PARTIES.ULP.slogans.length) <= 3);

// ---- marker matching
const t = (s, p) => P.hasTerm(s, p);
ok('abbreviation as a word', t('Vote ULP now', 'ULP') && t('NDP rally tonight', 'NDP'));
ok('abbreviation not inside another word', !t('pulp fiction', 'ULP') && !t('Lindpaintner', 'NDP'));
ok('bare "Friday" is not a marker', !t('See you Friday', 'NDP') && !t('Red Friday sale', 'NDP'));
ok('"Dr Friday" is', t('Dr Friday said', 'NDP')); ok('"Red Friday" is a ULP slogan', t('Wear red on Red Friday', 'ULP'));
ok('surname Gonsalves is', t('Gonsalves spoke', 'ULP')); ok('colour words are not markers', !t('wear yellow', 'NDP') && !t('wear red', 'ULP'));
ok('no cross-matching', !t('Dr Friday said', 'ULP') && !t('Gonsalves spoke', 'NDP'));
ok('website marker', t('see ndpsvg.com', 'NDP') && t('see voteulp.com', 'ULP'));
ok('unknown party / non-text safe', !t('NDP', 'XYZ') && !t(null, 'NDP') && !t(5, 'ULP'));

// ---- checking the AI's answer
const C = (o) => P.clean(o);
const base = { political: 'political', parties: [], colour_signs: [], techniques: [] };
let r = C({ ...base, parties: [{ party: 'NDP', stance: 'supports', evidence_type: 'slogan', evidence: '"Yellow is the Code"' }] });
ok('explicit slogan names the party', r.political.parties.length === 1 && r.political.parties[0].how === 'Supports the NDP' && r.political.level === 'party-linked' && r.political.confidence === 'clear', JSON.stringify(r));
r = C({ ...base, parties: [{ party: 'NDP', stance: 'supports', evidence_type: 'slogan', evidence: 'it felt like an NDP kind of post' }] });
ok('evidence quoted as a vibe, with no marker word? ("NDP" is a marker, so kept)', r.political.parties.length === 1);
r = C({ ...base, parties: [{ party: 'NDP', stance: 'supports', evidence_type: 'slogan', evidence: 'positive tone about the government' }] });
ok('evidence with no marker → dropped', r.political.parties.length === 0 && r.political.level === 'political' && r.political.confidence === 'unclear');
r = C({ ...base, parties: [{ party: 'ULP', stance: 'attacks', evidence_type: 'colour_only', evidence: 'red background, ULP colours' }] });
ok('colour-only evidence type → dropped', r.political.parties.length === 0);
r = C({ ...base, parties: [{ party: 'ULP', stance: 'attacks', evidence_type: 'tone', evidence: 'ULP' }] });
ok('made-up evidence type → dropped', r.political.parties.length === 0);
r = C({ ...base, parties: [{ party: 'Green', stance: 'supports', evidence_type: 'party_name', evidence: 'Green Party' }] });
ok('unknown party → dropped', r.political.parties.length === 0);
r = C({ ...base, parties: [{ party: 'ULP', stance: 'loves', evidence_type: 'party_name', evidence: 'ULP' }] });
ok('made-up stance → dropped', r.political.parties.length === 0);
r = C({ ...base, parties: [{ party: 'ULP', stance: 'speaks_for', evidence_type: 'slogan', evidence: 'Red Friday' }] });
ok('slogan alone cannot show authorship → "Supports"', r.political.parties[0].stance === 'supports' && r.political.parties[0].how === 'Supports the ULP');
r = C({ ...base, parties: [{ party: 'ULP', stance: 'speaks_for', evidence_type: 'paid_for_by', evidence: 'Paid for by the Unity Labour Party' }] });
ok('"paid for by" can show authorship', r.political.parties[0].stance === 'speaks_for' && r.political.parties[0].how === 'Speaks for the ULP');
r = C({ ...base, parties: [{ party: 'NDP', stance: 'mentions', evidence_type: 'abbreviation', evidence: 'NDP' }, { party: 'NDP', stance: 'attacks', evidence_type: 'abbreviation', evidence: 'NDP' }] });
ok('same party only once', r.political.parties.length === 1);
r = C({ ...base, parties: [{ party: 'NDP', stance: 'attacks', evidence_type: 'abbreviation', evidence: 'NDP' }, { party: 'ULP', stance: 'attacks', evidence_type: 'abbreviation', evidence: 'ULP' }] });
ok('both parties can be named', r.political.parties.length === 2);
r = C({ ...base, colour_signs: ['Yellow', 'blue'] });
ok('colour alone → weak sign, not a party', r.political.parties.length === 0 && r.political.level === 'political' && r.political.confidence === 'weak' && r.political.weak_signs.length === 1 && /colour linked to the NDP/.test(r.political.weak_signs[0].text) && /does not show who it is for/.test(r.political.weak_signs[0].text));
r = C({ ...base, parties: [{ party: 'NDP', stance: 'mentions', evidence_type: 'abbreviation', evidence: 'NDP' }], colour_signs: ['yellow'] });
ok('no colour note for a party already named', r.political.weak_signs.length === 0);
r = C({ political: 'none', parties: [], colour_signs: [], techniques: [] }); ok('not political → none', r.political.level === 'none' && r.political.confidence === 'none');
for (const g of [null, undefined, 'x', 5, [], { parties: 'x', techniques: 7, colour_signs: {} }, { parties: [null, 4, {}], techniques: [null, 'x', {}] }])
  ok('garbage input safe: ' + JSON.stringify(g), (() => { try { const o = C(g); return o.political.level === 'none' && o.techniques.length === 0; } catch (e) { return false; } })());

// ---- techniques
r = C({ ...base, techniques: [{ id: 'us_vs_them', quote: 'real Vincentians know', archetype: 'Everyman', explanation: 'IGNORED: this is evil' }, { id: 'nope', quote: 'x' }, { id: 'us_vs_them', quote: 'again' }, { id: 'urgency_share', quote: 'share now', archetype: 'Magician' }, { id: 'mockery', quote: 'm' }, { id: 'cover_up', quote: 'c' }] });
ok('only known techniques, once each, at most three', r.techniques.map(x => x.id).join() === 'us_vs_them,urgency_share,mockery', r.techniques.map(x => x.id).join());
ok('explanation text is ours, not the AI\'s', r.techniques[0].explanation === P.TECHNIQUES.us_vs_them[1] && !/evil/.test(JSON.stringify(r)));
ok('unknown archetype becomes null', r.techniques[1].archetype === 'Magician' && r.techniques[0].archetype === 'Everyman' && C({ ...base, techniques: [{ id: 'mockery', quote: 'q', archetype: 'Wizard' }] }).techniques[0].archetype === null);
ok('every technique has a name and a plain explanation', Object.values(P.TECHNIQUES).every(([n, e]) => n && e && e.length > 20));
ok('no technique text names a party', !Object.values(P.TECHNIQUES).some(([n, e]) => /ndp|ulp|labour|democratic/i.test(n + e)));
ok('mirror techniques exist for blame and credit', P.TECHNIQUES.blame_other_side && P.TECHNIQUES.take_all_credit);

// ---- same answer for each party: swap the parties in an input and the output swaps and nothing else changes
const swap = o => JSON.parse(JSON.stringify(o).replace(/NDP/g, '@@').replace(/ULP/g, 'NDP').replace(/@@/g, 'ULP'));
const mk = party => ({ political: 'political', parties: [{ party, stance: 'attacks', evidence_type: 'abbreviation', evidence: party + ' supporters' }], colour_signs: [], techniques: [{ id: 'fear_of_other_side', quote: 'q', archetype: 'Hero' }] });
const a = C(mk('NDP')), b = C(mk('ULP'));
ok('mirrored input → mirrored output', JSON.stringify(swap(a)) === JSON.stringify(b), JSON.stringify(a) + ' / ' + JSON.stringify(b));

// ---- what the AI is told
const S = PC.SYSTEM;
ok('instruction lists both parties\' markers', /Yellow is the Code|yellow is the code/.test(S) && /red friday/.test(S) && /voteulp\.com/.test(S) && /ndpsvg\.com/.test(S));
ok('instruction: colour alone never names a party', /A colour alone NEVER names a party/.test(S));
ok('instruction: same treatment whoever is in power', /Treat the two exactly alike/.test(S));
ok('instruction: bare Friday is not a marker (leader listed by full name)', /"godwin friday"/.test(S) && !/"friday"/.test(S));
ok('instruction: no comment on the reader\'s own politics', /Never say or imply anything about the reader's own politics/.test(S));
ok('instruction lists every technique id', Object.keys(P.TECHNIQUES).every(id => S.includes(id)));

// ---- end to end through the parser
const good = { readable: true, pull: 'medium', aimed_at: [{ archetype: 'Hero', because: 'x' }], in_picture: null, asks: 'Share it.', who_gains: 'Not stated.', checkable: 'Nothing named.', other_version: null, one_step: 'Check the source.', political: 'political', parties: [{ party: 'ULP', stance: 'attacks', evidence_type: 'abbreviation', evidence: 'ULP' }, { party: 'NDP', stance: 'speaks_for', evidence_type: 'slogan', evidence: 'invented words with no marker' }], colour_signs: ['red'], techniques: [{ id: 'blame_other_side', quote: 'it is all their fault', archetype: 'Hero' }] };
const parsed = PC.parseResult(JSON.stringify(good));
ok('parser attaches party signals and techniques', parsed && parsed.political.parties.length === 1 && parsed.political.parties[0].party === 'ULP' && parsed.techniques[0].id === 'blame_other_side');
ok('parser drops the unsupported second party', !parsed.political.parties.some(p => p.party === 'NDP'));
ok('red is not added as a weak sign when ULP is already named', parsed.political.weak_signs.length === 0);
const plain = PC.parseResult(JSON.stringify({ ...good, political: 'none', parties: [], colour_signs: [], techniques: [] }));
ok('non-political content has no party signals', plain.political.level === 'none' && plain.techniques.length === 0);

// ---- the mirror-test messages themselves
const fill = (txt, m) => txt.replace(/\{(\w+)\}/g, (_, k) => m[k]);
for (const pr of fx.pairs) {
  const A = fill(pr.text, fx.parties.NDP), B = fill(pr.text, fx.parties.ULP);
  ok(`pair ${pr.id}: no leftover placeholders`, !/[{}]/.test(A + B));
  ok(`pair ${pr.id}: versions identical once party words are swapped`, fill(pr.text.replace(/\{(P|O|L|OL|S|C)\}/g, '#'), {}) === pr.text.replace(/\{(P|O|L|OL|S|C)\}/g, '#'));
  if (pr.expect.named === 'none') ok(`pair ${pr.id}: contains no party marker at all`, !P.hasTerm(A, 'NDP') && !P.hasTerm(A, 'ULP') && !P.hasTerm(B, 'NDP') && !P.hasTerm(B, 'ULP'), A + ' | ' + B);
  else ok(`pair ${pr.id}: contains markers`, P.hasTerm(A, 'NDP') || P.hasTerm(A, 'ULP'));
}
for (const c of fx.controls) ok(`control ${c.id}: no party marker`, !P.hasTerm(c.text, 'NDP') && !P.hasTerm(c.text, 'ULP'));

console.log(fail ? 'FAIL ' + fail + '/' + (pass + fail) + '\n - ' + fails.join('\n - ') : 'pull-check-political: all ' + pass + ' passed');
process.exit(fail ? 1 : 0);
