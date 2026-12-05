// Party signals for the Pull Check. Names a party ONLY from explicit markers, and checks the AI's answer against this list.
// A colour alone never names a party. Both parties are described with the same kinds of markers, on purpose.
// STATUS: DRAFT markers, from the parties' own public materials as reported in the news (sources in comments). Owner approves before relying on them.
// As of December 2026: the NDP forms the government (PM Godwin Friday, since 28 Nov 2025); the ULP is the opposition (Ralph Gonsalves). Update when that changes.

const PARTIES = {
  NDP: {
    label: 'the NDP', full: 'New Democratic Party',
    names: ['new democratic party', 'ndp'],                                  // abbreviation is matched as a whole word
    leaders: ['godwin friday', 'dr friday', 'dr. friday', 'pm friday', 'prime minister friday'], // Friday has led the NDP since 2016; bare "Friday" is NOT a marker (it is also a day)
    slogans: ['together we win', 'yellow is the code', 'all ah we', 'one people, one vincy, one country'], // 2025 slogans (Wikipedia, Searchlight); the last is the 2020 theme
    sites: ['ndpsvg.com'],
    colours: ['yellow'],                                                      // "the colour of the NDP" (Searchlight, 28 Nov 2025). Weak sign only.
  },
  ULP: {
    label: 'the ULP', full: 'Unity Labour Party',
    names: ['unity labour party', 'unity labour', 'ulp'],
    leaders: ['ralph gonsalves', 'dr gonsalves', 'dr. gonsalves', 'pm gonsalves', 'comrade ralph', 'camillo gonsalves', 'gonsalves'], // surname is distinctive in this setting; both Gonsalves in politics are ULP
    slogans: ['a future of promise', 'a journey of progress', 'red friday', 'red lime', 'labour warriors', 'come home rally', 'contract with the people'], // 2025 manifesto and rallies (Searchlight, St Vincent Times); "wear red" omitted as too generic
    sites: ['voteulp.com'],
    colours: ['red'],                                                         // "Red Friday, the ULP colour" (Searchlight, 28 Mar 2025). Weak sign only.
  },
};

const STANCES = { speaks_for: 'Speaks for', supports: 'Supports', attacks: 'Attacks', mentions: 'Mentions' };
const EVIDENCE_TYPES = ['party_name', 'abbreviation', 'leader_name', 'slogan', 'logo', 'paid_for_by', 'website', 'hashtag'];
const OFFICIAL_TYPES = ['paid_for_by', 'logo', 'website']; // only these can show a message comes from the party itself

// What each technique means. The words are fixed here so every party and every message gets the same explanation.
const TECHNIQUES = {
  us_vs_them: ['Us against them', 'Splits people into a good group and a bad group so you pick a side before you think.'],
  fear_of_other_side: ['Fear of the other side winning', 'Makes you afraid of what happens if the other side gets power, so you act out of fear.'],
  outrage_no_source: ['Outrage without a source', 'Tries to make you angry without giving you anything you can check.'],
  leader_worship: ['Leader as saviour', 'Presents one person as the answer to everything, or as beyond criticism.'],
  mockery: ['Laugh at them', 'Uses jokes or insults so you feel contempt for a group instead of weighing what it says.'],
  urgency_share: ['Share it now', 'Pushes you to pass it on before you have time to check it.'],
  bandwagon: ['Everyone knows', 'Says everyone already agrees, so disagreeing feels like being left out.'],
  selective_stats: ['Selected numbers', 'Shows only the figures that help one side, or leaves out the context.'],
  nostalgia: ['Back to the good old days', 'Points to a better past so the present feels like a loss.'],
  victimhood: ['We are being wronged', 'Presents your group as under attack to build anger and loyalty.'],
  loyalty_test: ['Prove you are one of us', 'Treats agreeing or sharing as proof of loyalty.'],
  dehumanising: ['Treating people as less than people', 'Uses words or pictures that make a group seem less than human.'],
  cover_up: ['They are hiding it', 'Claims a hidden truth without showing it.'],
  fake_authority: ['Borrowed authority', 'Leans on a famous name, an expert or an official look without anything you can check.'],
  blame_other_side: ['One-sided blame', 'Puts the blame for a complicated problem on one side only.'],
  take_all_credit: ['Taking all the credit', 'Claims all the credit for good things and ignores everyone else\'s part.'],
  whataboutism: ['What about them?', 'Answers a criticism by pointing at the other side instead of answering it.'],
};
const ARCHETYPES = ['Innocent', 'Everyman', 'Hero', 'Caregiver', 'Explorer', 'Rebel', 'Lover', 'Creator', 'Jester', 'Sage', 'Magician', 'Ruler'];

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const termRe = t => new RegExp('(^|[^a-z0-9])' + esc(t) + '(?![a-z0-9])', 'i'); // whole-word match, so "ulp" is not found inside "pulp"
const hasTerm = (text, party) => {
  const p = PARTIES[party]; if (!p || typeof text !== 'string') return false;
  return [...p.names, ...p.leaders, ...p.slogans, ...p.sites].some(t => termRe(t).test(text));
};
const clip = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');

// The part of the instruction that lists the markers and the rules for using them.
function promptBlock() {
  const list = k => { const p = PARTIES[k]; return `${p.full} (${k}): names ${p.names.map(x => '"' + x + '"').join(', ')}; leaders ${p.leaders.filter(x => !/^(dr|pm|prime)/.test(x)).map(x => '"' + x + '"').join(', ')}; slogans ${p.slogans.map(x => '"' + x + '"').join(', ')}; sites ${p.sites.join(', ')}; colour ${p.colours.join(', ')} (a weak sign only)`; };
  return `
Party signals. Politics in St Vincent and the Grenadines is deeply divided between two parties. As of December 2026 the NDP forms the government and the ULP is the opposition. Treat the two exactly alike. Whoever is in power, describe the same technique in the same words with the same caution.
Party markers (the only things that count as evidence):
- ${list('NDP')}
- ${list('ULP')}
Rules for "parties":
- Name a party ONLY when the content itself shows one of these markers: the party's name or abbreviation, its leader by name, its slogan, its logo, its website, a hashtag of it, or "paid for by" it. Put the marker in "evidence" in a few words, and say which kind in "evidence_type".
- A colour alone NEVER names a party. If all you see is red or yellow, leave "parties" empty and list the colour in "colour_signs".
- Naming a leader does not show who the content is FOR. Use "stance": "speaks_for" only if the content comes from the party itself (its logo, website or "paid for by"); "supports" if it praises or backs the party or its leader; "attacks" if it criticises or mocks the party or its leader; "mentions" if it just refers to it.
- Do not guess a party from tone, topic or who you think wrote it. If unsure, leave "parties" empty. Set "political" to "political" if it is about politics, government or elections without naming a party, "none" if it is not political.
- Never say or imply anything about the reader's own politics.
Techniques: pick up to three that this content actually uses, by id, each with a short "quote" or description showing it and the "archetype" it presses on. Use only these ids: ${Object.keys(TECHNIQUES).join(', ')}. If none fits, return an empty list. Do not stretch a technique to fit.`;
}

// Turn the AI's answer into the shape we show. Drops anything that fails the checks.
function clean(j) {
  const out = { political: { level: 'none', parties: [], weak_signs: [], confidence: 'none' }, techniques: [] };
  if (!j || typeof j !== 'object') return out;
  const seen = new Set();
  for (const e of (Array.isArray(j.parties) ? j.parties : []).slice(0, 4)) {
    if (!e || !PARTIES[e.party] || seen.has(e.party)) continue;
    if (!EVIDENCE_TYPES.includes(e.evidence_type) || !STANCES[e.stance]) continue;  // colour_only and made-up kinds fall out here
    const evidence = clip(e.evidence, 120);
    if (!evidence || !hasTerm(evidence, e.party)) continue;                          // the quoted evidence must really contain one of the party's markers
    let stance = e.stance;
    if (stance === 'speaks_for' && !OFFICIAL_TYPES.includes(e.evidence_type)) stance = 'supports'; // a name or slogan alone doesn't prove who wrote it
    seen.add(e.party);
    out.political.parties.push({ party: e.party, stance, how: `${STANCES[stance]} ${PARTIES[e.party].label}`, evidence_type: e.evidence_type, evidence });
  }
  const weak = [];
  for (const c of (Array.isArray(j.colour_signs) ? j.colour_signs : []).slice(0, 4)) {
    const k = Object.keys(PARTIES).find(p => PARTIES[p].colours.includes(String(c).toLowerCase().trim()));
    if (k && !seen.has(k) && !weak.some(w => w.party === k)) weak.push({ party: k, text: `Uses ${PARTIES[k].colours[0]}, a colour linked to ${PARTIES[k].label}. On its own that does not show who it is for.` });
  }
  out.political.weak_signs = weak;
  if (out.political.parties.length) { out.political.level = 'party-linked'; out.political.confidence = 'clear'; }
  else { out.political.level = j.political === 'political' || weak.length ? 'political' : 'none'; out.political.confidence = weak.length ? 'weak' : (out.political.level === 'political' ? 'unclear' : 'none'); }
  const used = new Set();
  for (const t of (Array.isArray(j.techniques) ? j.techniques : [])) {
    if (out.techniques.length >= 3) break;
    if (!t || !TECHNIQUES[t.id] || used.has(t.id)) continue;
    used.add(t.id);
    out.techniques.push({ id: t.id, name: TECHNIQUES[t.id][0], explanation: TECHNIQUES[t.id][1], quote: clip(t.quote, 160), archetype: ARCHETYPES.includes(t.archetype) ? t.archetype : null });
  }
  return out;
}

module.exports = { PARTIES, TECHNIQUES, STANCES, EVIDENCE_TYPES, OFFICIAL_TYPES, hasTerm, promptBlock, clean };
