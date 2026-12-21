// food-core.js: the "I'm hungry" flow for AVA on WhatsApp.
//
//   "I'm hungry"  ->  up to 3 places that are open now, each with one standout dish and its price.
//   Slot 1 is a labelled "Featured" paid spot (only if that place is open and relevant); slots 2 and 3
//   are AVA's own best matches, which are free and never depend on payment.
//   The person replies 1, 2 or 3 (or the name)  ->  that restaurant's menu picture, or, with no
//   picture, its top dishes and prices.
//
// Rules, kept in code:
//   - "Open now" comes only from hours the owner gave AVA (directory_listings.opening_hours). A place with
//     no hours is shown last, labelled "hours not confirmed", and is never eligible for the Featured spot.
//   - Featured is always labelled. Slots rotate between paying places (fewest shown today goes first).
//     Impressions (shown) and picks are counted per slot per day. AVA's own picks are not influenced by it.
//   - If there is nothing honest to show (no matching places on AVA), this returns null and the normal
//     AVA chat answers instead.
//   - Ordering is NOT built here. ORDERING_LIVE stays false until it is, and until then the reply says to call.
'use strict';

const ORDERING_LIVE = false;
const TZ_OFFSET_MIN = -240;                   // St Vincent is UTC-4 all year (no daylight saving)
const STATE_MINUTES = 30;                     // how long "which one?" stays open
const FOOD_CATEGORIES = ['restaurant', 'bakery', 'cafe'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// ------------------------------------------------------------------ time ---

function localParts(nowMs) {
  const d = new Date(nowMs + TZ_OFFSET_MIN * 60000);
  return { idx: d.getUTCDay(), min: d.getUTCHours() * 60 + d.getUTCMinutes(), date: d.toISOString().slice(0, 10) };
}

// opening_hours = { mon: [[480,1320]], tue: [...], sun: [] } in minutes after midnight; a close past 1440 runs into the next day.
// Returns true / false, or null when AVA does not know the hours.
function openNow(hours, nowMs) {
  if (!hours || typeof hours !== 'object') return null;
  const known = DAYS.filter(d => Array.isArray(hours[d]));
  if (!known.length) return null;
  const { idx, min } = localParts(nowMs);
  const today = hours[DAYS[idx]], yesterday = hours[DAYS[(idx + 6) % 7]];
  if (Array.isArray(today) && today.some(r => Array.isArray(r) && min >= r[0] && min < r[1])) return true;
  if (Array.isArray(yesterday) && yesterday.some(r => Array.isArray(r) && r[1] > 1440 && min < r[1] - 1440)) return true;
  return false;
}

// ----------------------------------------------------------- hours input ---

const DAY_WORDS = { sun: 0, sunday: 0, sundays: 0, mon: 1, monday: 1, mondays: 1, tue: 2, tues: 2, tuesday: 2, tuesdays: 2, wed: 3, weds: 3, wednesday: 3, wednesdays: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, thursdays: 4, fri: 5, friday: 5, fridays: 5, sat: 6, saturday: 6, saturdays: 6 };

function dayList(spec) {
  const s = spec.trim();
  if (/^(daily|every ?day|7 days|all days|everyday)$/.test(s)) return [0, 1, 2, 3, 4, 5, 6];
  if (/^weekdays?$/.test(s)) return [1, 2, 3, 4, 5];
  if (/^weekends?$/.test(s)) return [6, 0];
  const range = /^([a-z]+)\s*(?:-|–|to|through|thru)\s*([a-z]+)$/.exec(s);
  if (range && range[1] in DAY_WORDS && range[2] in DAY_WORDS) {
    const out = []; let a = DAY_WORDS[range[1]]; const b = DAY_WORDS[range[2]];
    for (let i = 0; i < 7; i++) { out.push(a); if (a === b) break; a = (a + 1) % 7; }
    return out;
  }
  const parts = s.split(/\s*(?:,|&|and|\+)\s*/).filter(Boolean);
  if (parts.length && parts.every(p => p in DAY_WORDS)) return [...new Set(parts.map(p => DAY_WORDS[p]))];
  return null;
}

function timeTok(s) {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/.exec(s.trim());
  if (!m) return /^noon$/.test(s.trim()) ? { h: 12, m: 0, mer: 'pm', plain: false } : /^midnight$/.test(s.trim()) ? { h: 0, m: 0, mer: 'am', plain: false } : null;
  const h = Number(m[1]), mm = m[2] ? Number(m[2]) : 0;
  if (h > 24 || mm > 59) return null;
  return { h, m: mm, mer: m[3] ? m[3][0] : null, plain: /^0\d/.test(m[1]) || h > 12 };
}

function resolveRange(a, b) {
  const ta = timeTok(a), tb = timeTok(b);
  if (!ta || !tb) return null;
  let mer1 = ta.mer, mer2 = tb.mer;
  if (!mer1 && !mer2) {
    if (!(ta.plain || tb.plain || ta.h === 0)) return null;                 // "8-10" is ambiguous: ask again
    mer1 = mer2 = 'h24';
  } else if (!mer1) {
    const h1 = ta.h % 12, h2 = tb.h % 12;
    mer1 = mer2 === 'p' ? (h1 <= h2 && ta.h !== 12 ? 'p' : 'a') : 'a';     // "6-10pm" is evening, "9-5pm" is 9am to 5pm
    if (mer2 === 'p' && ta.h <= 12 && tb.h < ta.h) mer1 = 'a';
  } else if (!mer2) {
    mer2 = mer1;
  }
  const mins = (t, mer) => mer === 'h24' ? (t.h % 24) * 60 + t.m : ((t.h % 12) + (mer === 'p' ? 12 : 0)) * 60 + t.m;
  const open = mins(ta, mer1);
  let close = mins(tb, mer2);
  if (tb.h === 24) close = 1440;
  if (close <= open) close += 1440;                                          // past midnight
  return [open, close];
}

const fmtMin = m => { const mm = m % 1440, h = Math.floor(mm / 60), n = mm % 60; const h12 = h % 12 || 12; return `${h12}${n ? ':' + String(n).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`; };
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// "Mon-Sat 8am-10pm, Sun closed"  ->  { hours, summary } or null when it cannot be read with confidence.
function parseHours(text) {
  const raw = String(text || '').toLowerCase().replace(/[–—]/g, '-').replace(/\./g, '').replace(/\s+/g, ' ').trim();
  if (!raw) return null;
  const hours = {};
  if (/^(24 ?\/ ?7|24 ?hours?|always open|open 24 hours)$/.test(raw)) { DAYS.forEach(d => { hours[d] = [[0, 1440]]; }); return { hours, summary: 'Open 24 hours, every day' }; }
  const segs = raw.split(/\s*[;\n]\s*|\s*,\s*(?=(?:mon|tue|wed|thu|fri|sat|sun|daily|weekday|weekend|every))/).filter(Boolean);
  for (const seg of segs) {
    const m = /^((?:daily|every ?day|7 days|all days|everyday|weekdays?|weekends?|(?:[a-z]+(?:\s*(?:-|to|through|thru)\s*[a-z]+)?(?:\s*(?:,|&|and|\+)\s*[a-z]+(?:\s*(?:-|to|through|thru)\s*[a-z]+)?)*)))\s*:?\s+(.+)$/.exec(seg);
    let days, rest;
    if (m && dayList(m[1])) { days = dayList(m[1]); rest = m[2]; }
    else if (segs.length === 1 && !/^[a-z]{3,}/.test(seg)) { days = [0, 1, 2, 3, 4, 5, 6]; rest = seg; }
    else if (segs.length === 1 && /^\d/.test(seg)) { days = [0, 1, 2, 3, 4, 5, 6]; rest = seg; }
    else return null;
    let ranges;
    if (/^closed$/.test(rest.trim())) ranges = [];
    else {
      ranges = [];
      for (const part of rest.split(/\s*(?:&|\+|\band\b|\/)\s*/).filter(Boolean)) {
        const t = /^(.+?)\s*(?:-|to|until|till)\s*(.+)$/.exec(part.trim());
        if (!t) return null;
        const r = resolveRange(t[1], t[2]);
        if (!r) return null;
        ranges.push(r);
      }
      if (!ranges.length) return null;
    }
    for (const d of days) hours[DAYS[d]] = ranges;
  }
  const missing = DAYS.filter(d => !(d in hours));
  if (missing.length === 7) return null;
  missing.forEach(d => { hours[d] = []; });                                  // days not mentioned count as closed
  const order = [1, 2, 3, 4, 5, 6, 0];
  const text2 = d => hours[DAYS[d]].length ? hours[DAYS[d]].map(r => `${fmtMin(r[0])}-${fmtMin(r[1])}`).join(' & ') : 'closed';
  const lines = []; let i = 0;
  while (i < order.length) {
    let j = i; while (j + 1 < order.length && text2(order[j + 1]) === text2(order[i])) j++;
    lines.push(`${i === j ? DAY_NAMES[order[i]] : DAY_NAMES[order[i]] + '-' + DAY_NAMES[order[j]]} ${text2(order[i])}`);
    i = j + 1;
  }
  return { hours, summary: lines.join(', ') };
}

// ---------------------------------------------------------------- intent ---

const HUNGRY = /\b(hungry|starving|famished|peckish)\b|\bsomething to eat\b|\bwhere (?:can|should|do) (?:i|we) (?:eat|get (?:some )?(?:food|lunch|dinner|breakfast|a bite))\b|\bwhere to eat\b|\bfood near\b|\bi (?:want|need|feel like) (?:some )?(?:food|a bite|to eat)\b|\bwhat(?:'s| is)? (?:good )?to eat\b|\bwhere(?:'s| is) (?:good )?(?:to )?eat\b/i;
const WISH = /\b(?:i(?:'m| am)? (?:feel(?:ing)? like|want|wanna|need|craving|would like|(?:'d|d) like|in the mood for|looking for)|feel(?:ing)? like|craving|in the mood for|any good|best|good (?:place|spot|spots|places) (?:for|to get)|where (?:can|do|should) (?:i|we) (?:get|find|buy)|got any|know (?:a|any) (?:good )?)\b/i;
const NOT_FOOD_ASK = /\b(?:buy|price|prices|cost|how much|market|grocery|groceries|supermarket|recipe|fresh|wholesale|ferry|bus|taxi|flight)\b/i;
const isHungry = t => {
  t = String(t || '');
  if (HUNGRY.test(t)) return true;
  if (NOT_FOOD_ASK.test(t)) return false;
  const a = parseAsk(t);
  if (!a.craving || !a.known) return false;   // only a dish or food we know starts the food flow: "I want garbage bags" is not a craving
  if (WISH.test(t)) return true;
  return !!a.place && t.length <= 60 && !t.includes('?');   // e.g. "burger in Kingstown"
};

const PLACES = ['kingstown', 'villa', 'calliaqua', 'arnos vale', 'layou', 'barrouallie', 'georgetown', 'chateaubelair', 'bequia', 'port elizabeth', 'canouan', 'mustique', 'union island', 'mayreau', 'questelles', 'sandy bay', 'cane garden', 'stubbs', 'diamond', 'rabacca', 'campden park', 'new montrose', 'indian bay', 'cumberland', 'biabou', 'mesopotamia', 'buccament', 'belair', 'ottley hall', 'murray heights', 'mckies hill'];
const CRAVINGS = ['chicken', 'fried chicken', 'roti', 'fish', 'seafood', 'lobster', 'pizza', 'burger', 'burgers', 'pasta', 'bake', 'bakes', 'bake and shark', 'shark', 'rice', 'curry', 'vegetarian', 'vegan', 'salad', 'sandwich', 'sandwiches', 'soup', 'breakfast', 'lunch', 'dinner', 'dessert', 'cake', 'ice cream', 'coffee', 'pastry', 'pastries', 'wings', 'steak', 'pork', 'goat', 'conch', 'callaloo', 'breadfruit', 'fries', 'sushi', 'chinese', 'noodles', 'fast food', 'doubles', 'wrap', 'wraps', 'bread', 'juice'];
const CRAVING_WORDS = new Set(CRAVINGS.join(' ').split(' '));
const STOP = new Set(['and', 'the', 'with', 'of', 'a', 'an', 'in', 'on', 'for', 'some', 'any', 'where', 'can', 'get', 'buy', 'eat', 'find', 'i', 'to']);
const stem = w => (w.length > 3 ? w.replace(/(es|s)$/, '') : w);
const tokens = s => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w && !STOP.has(w)).map(stem);

function parseAsk(text) {
  const t = String(text || '').toLowerCase().replace(/[^a-z0-9\s'-]/g, ' ').replace(/\s+/g, ' ');
  const out = {};
  const place = PLACES.filter(p => t.includes(p)).sort((a, b) => b.length - a.length)[0];
  if (place) out.place = place;
  const crave = CRAVINGS.filter(c => new RegExp(`\\b${c}\\b`).test(t)).sort((a, b) => b.length - a.length)[0];
  const phrase = /\b(?:craving|in the mood for|fancy|feel like|want some|want a|want)\s+([a-z ]{3,30})$/.exec(t.replace(/\b(in|near|around|at)\b.*$/, '').trim());
  if (crave) {
    out.craving = crave; out.known = true;
    // "chicken pasta" is one dish, not "chicken": when every word of the asked phrase is a food word we know, keep the whole phrase
    const words = phrase ? phrase[1].trim().split(' ') : [];
    if (words.length > 1 && words.every(w => CRAVING_WORDS.has(w))) out.craving = words.join(' ');
  }
  else if (phrase && !/^(food|something|to eat|a bite|eat)\b/.test(phrase[1].trim())) out.craving = phrase[1].trim();
  if (/\b(surprise me|anything|whatever|any food|don'?t mind)\b/.test(t)) out.surprise = true;
  return out;
}

// ------------------------------------------------------------- the menus ---

const DRINKS = /drink|beverage|juice|soda|beer|wine|rum|cocktail|smoothie|tea|coffee|liquor|spirit/i;
const FEATURE_SECTION = /special|popular|signature|best|chef|favou?rite|recommend/i;

function priceText(p) {
  const s = String(p == null ? '' : p).trim();
  if (!s) return '';
  if (/^ec/i.test(s)) return s.replace(/^ec\s*\$?/i, 'EC$');
  if (/^\$/.test(s)) return 'EC' + s;
  if (/^\d+(\.\d+)?$/.test(s)) return 'EC$' + s;
  return s;
}

function allItems(listing) {
  const out = [];
  for (const sec of (Array.isArray(listing.menu_items) ? listing.menu_items : [])) {
    for (const it of (sec && Array.isArray(sec.items) ? sec.items : [])) if (it && it.name) out.push({ ...it, section: sec.title || '' });
  }
  return out;
}

// How well a place's menu matches a craving: 3 exact dish name, 2 matching section, 1 mentioned in a note, 0 none.
function matchCraving(listing, craving) {
  const qt = tokens(craving);
  if (!qt.length) return { score: 0, item: null };
  let best = { score: 0, item: null };
  for (const sec of (Array.isArray(listing.menu_items) ? listing.menu_items : [])) {
    const secHit = qt.every(t => tokens(sec && sec.title).includes(t));
    for (const it of (sec && Array.isArray(sec.items) ? sec.items : [])) {
      if (!it || !it.name) continue;
      const nameT = tokens(it.name), noteT = tokens(it.note);
      let score = 0;
      if (qt.every(t => nameT.includes(t))) score = 3;
      else if (secHit) score = 2;
      else if (qt.every(t => nameT.includes(t) || noteT.includes(t))) score = 1;
      if (score > best.score) best = { score, item: { ...it, section: sec.title || '' } };
    }
  }
  return best;
}

function standout(listing, craving) {
  if (craving) { const m = matchCraving(listing, craving); if (m.item) return m.item; }
  const items = allItems(listing);
  if (!items.length) return null;
  const featured = items.find(i => FEATURE_SECTION.test(i.section));
  if (featured) return featured;
  return items.find(i => !DRINKS.test(i.section)) || items[0];
}

function topDishes(listing, n = 5) {
  const items = allItems(listing).filter(i => !DRINKS.test(i.section));
  const pool = items.length ? items : allItems(listing);
  const feat = pool.filter(i => FEATURE_SECTION.test(i.section));
  return [...feat, ...pool.filter(i => !feat.includes(i))].slice(0, n);
}

// ------------------------------------------------------------ composition ---

const NUM = ['1️⃣', '2️⃣', '3️⃣'];
const where = l => [l.parish, l.island].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ');

function placeText(l) { return `${l.address || ''} ${l.parish || ''} ${l.island || ''}`.toLowerCase(); }

// Chooses what to show. Pure: everything it needs is passed in, so it can be tested.
function choose({ listings, ask, nowMs, slots }) {
  const place = ask.place ? ask.place.toLowerCase() : null;
  let pool = listings.filter(l => (Array.isArray(l.menu_items) && l.menu_items.length) || l.menu_image_url);
  if (place) pool = pool.filter(l => placeText(l).includes(place) || (place === 'port elizabeth' && placeText(l).includes('bequia')));
  const withState = pool.map(l => ({ l, open: openNow(l.opening_hours, nowMs) }));
  const openOnes = withState.filter(x => x.open === true);
  const unknown = withState.filter(x => x.open === null);
  const closedCount = withState.filter(x => x.open === false).length;
  if (!openOnes.length && !unknown.length) return { none: true, closedCount, candidates: pool.length };

  const score = x => {
    const m = ask.craving ? matchCraving(x.l, ask.craving) : { score: 0 };
    return { ...x, m: m.score };
  };
  let scored = [...openOnes, ...unknown].map(score);
  let cravingMiss = false;
  if (ask.craving) {
    const hit = scored.filter(x => x.m > 0);
    if (hit.length) scored = hit; else cravingMiss = true;
  }
  const rank = (a, b) =>
    (b.open === true) - (a.open === true) || b.m - a.m ||
    (b.l.menu_image_url ? 1 : 0) - (a.l.menu_image_url ? 1 : 0) ||
    String(b.l.menu_updated_at || '').localeCompare(String(a.l.menu_updated_at || ''));
  scored.sort(rank);

  // Featured: a live slot whose place is open now, in the area, and (if asked) matches the craving. Fewest shown today first.
  let featured = null;
  const eligible = (slots || []).map(s => ({ s, x: scored.find(c => String(c.l.id) === String(s.listing_id) && c.open === true) })).filter(e => e.x);
  if (eligible.length) {
    eligible.sort((a, b) => (a.s.shown_today || 0) - (b.s.shown_today || 0) || Math.random() - 0.5);
    featured = { slot: eligible[0].s, x: eligible[0].x };
  }
  const rest = scored.filter(c => !featured || c !== featured.x).slice(0, featured ? 2 : 3);
  const picks = [...(featured ? [{ ...featured.x, featured: true, slotId: featured.slot.id }] : []), ...rest.map(x => ({ ...x, featured: false }))];
  return { picks, cravingMiss, unknownOnly: !openOnes.length };
}

function listText(res, ask) {
  const lines = [];
  if (res.cravingMiss) lines.push(`No menu on AVA lists ${ask.craving} right now. Here is what else is open:`);
  else lines.push(res.unknownOnly ? 'Here are some places on AVA. I do not have their hours yet, so call first:' : 'Hungry? Here is what is open now 🍽️');
  lines.push('');
  res.picks.forEach((p, i) => {
    const s = standout(p.l, ask.craving);
    const head = `${NUM[i]} ${p.featured ? '⭐ Featured · ' : ''}*${p.l.name}*${where(p.l) ? ' (' + where(p.l) + ')' : ''}${p.open === null ? ' _hours not confirmed_' : ''}`;
    lines.push(head);
    if (s) lines.push(`Try: ${s.name}${s.price ? ' — ' + priceText(s.price) : ''}`);
    lines.push('');
  });
  lines.push(res.picks.length === 1 ? 'Reply 1 to see the menu.' : `Reply ${res.picks.map((_, i) => i + 1).join(', ').replace(/, (\d)$/, ' or $1')} to see the menu.`);
  return lines.join('\n').trim();
}

function menuReply(l) {
  const head = `*${l.name}*${where(l) ? '\n' + where(l) : ''}${l.address ? '\n' + l.address : ''}`;
  const order = ORDERING_LIVE ? 'Want to order? Just tell me what you would like.' : (l.phone ? `To order, call ${l.phone}.` : 'Contact them directly to order.');
  if (l.menu_image_url) return { text: `${head}\n\nHere is their menu. ${order}`, mediaUrl: l.menu_image_url };
  const dishes = topDishes(l, 5);
  const lines = dishes.map(d => `• ${d.name}${d.price ? ' — ' + priceText(d.price) : ''}`);
  return { text: `${head}\n\nTop dishes:\n${lines.join('\n')}\n\n${order}`, mediaUrl: null };
}

// ----------------------------------------------------------------- picking ---

const ORD = { first: 0, one: 0, '1': 0, '1st': 0, second: 1, two: 1, '2': 1, '2nd': 1, third: 2, three: 2, '3': 2, '3rd': 2 };
function resolvePick(text, options) {
  const t = String(text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\b(number|option|the|please|pls|one please)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if (t in ORD && ORD[t] < options.length) return options[ORD[t]];
  const m = /^(?:go (?:with|for) )?(first|second|third|1|2|3)(?: one)?$/.exec(t);
  if (m && ORD[m[1]] < options.length) return options[ORD[m[1]]];
  const tt = tokens(t);
  if (tt.length) {
    const hit = options.filter(o => { const nt = tokens(o.name); return nt.length && (tt.every(w => nt.includes(w)) || nt.every(w => tt.includes(w))); });
    if (hit.length === 1) return hit[0];
  }
  return null;
}

// -------------------------------------------------------------------- flow ---

// db = { restaurants(), listing(id), slots(date), bump(slotId, date, shown, picked) }
// state is kept by the caller inside the person's WhatsApp chat memory (chat.food).
async function handle({ text, chat, db, nowMs = Date.now() }) {
  const t = String(text || '').trim();
  const prev = chat && chat.food && nowMs - (chat.food.at || 0) < STATE_MINUTES * 60000 ? chat.food : null;
  const { date } = localParts(nowMs);

  if (prev && prev.stage === 'shown') {
    const opt = resolvePick(t, prev.options || []);
    if (opt) {
      const l = await db.listing(opt.id);
      if (!l) return null;
      if (opt.slotId) await db.bump(opt.slotId, date, 0, 1).catch(() => {});
      const r = menuReply(l);
      return { reply: r.text, mediaUrl: r.mediaUrl, food: { ...prev, at: nowMs } };
    }
  }

  let ask = null, asked = false;
  if (isHungry(t)) ask = parseAsk(t);
  else if (prev && prev.stage === 'asked' && t.length <= 60 && !/\?/.test(t)) {
    const add = parseAsk(t);
    if (!add.place && !add.craving && !add.surprise && !/^(anywhere|anything|any|everywhere|not sure|idk)$/i.test(t)) return null;   // "thanks", "ok" and so on are not an answer
    ask = { ...(prev.ask || {}), ...add, ...(/^(anywhere|anything|any|everywhere|not sure|idk)$/i.test(t) ? { surprise: true } : {}) };
    asked = true;
  }
  if (!ask) return null;

  if (!asked && !ask.place && !ask.craving && !ask.surprise) {
    return { reply: 'Happy to help you find food 🍽️ Where are you, and what are you in the mood for? (Just tell me the area and I will surprise you.)',
      mediaUrl: null, food: { stage: 'asked', ask, at: nowMs } };
  }

  const listings = await db.restaurants();
  const slots = await db.slots(date).catch(() => []);
  const res = choose({ listings, ask, nowMs, slots });
  if (res.none) {
    if (res.candidates && res.closedCount) return { reply: `Nothing on AVA looks open right now${ask.place ? ' in ' + ask.place : ''}. Try again later, or tell me another area. 🦜`, mediaUrl: null, food: null };
    return null;                                                             // nothing honest to show: the normal AVA chat takes over
  }
  const reply = listText(res, ask);
  const feat = res.picks.find(p => p.featured);
  if (feat) await db.bump(feat.slotId, date, 1, 0).catch(() => {});
  return { reply, mediaUrl: null,
    food: { stage: 'shown', ask, at: nowMs, options: res.picks.map(p => ({ id: p.l.id, name: p.l.name, slotId: p.slotId || null })) } };
}

// ----------------------------------------------------------- the database ---

function makeDb(supabaseIn) {
  let supabase = supabaseIn;
  const client = () => supabase || (supabase = require('@supabase/supabase-js').createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY));
  const COLS = 'id, name, island, parish, address, phone, category, menu_items, menu_image_url, menu_updated_at, opening_hours';
  return {
    async restaurants() {
      let r = await client().from('directory_listings').select(COLS).eq('status', 'active').in('category', FOOD_CATEGORIES).not('menu_items', 'is', null).limit(500);
      if (r.error && /opening_hours/.test(r.error.message || '')) {          // the hours column is not added yet: carry on without hours
        r = await client().from('directory_listings').select(COLS.replace(', opening_hours', '')).eq('status', 'active').in('category', FOOD_CATEGORIES).not('menu_items', 'is', null).limit(500);
      }
      if (r.error) throw r.error;
      return r.data || [];
    },
    async listing(id) {
      const { data } = await client().from('directory_listings').select(COLS.replace(', opening_hours', '')).eq('id', id).maybeSingle();
      return data;
    },
    async slots(date) {
      const sb = client();
      const s = await sb.from('featured_food_slots').select('id, listing_id, starts_on, ends_on').eq('active', true);
      if (s.error) return [];
      const live = (s.data || []).filter(x => (!x.starts_on || x.starts_on <= date) && (!x.ends_on || x.ends_on >= date));
      if (!live.length) return [];
      const imp = await sb.from('featured_food_impressions').select('slot_id, shown').eq('day', date).in('slot_id', live.map(x => x.id));
      const shown = Object.fromEntries(((imp && imp.data) || []).map(r => [r.slot_id, r.shown]));
      return live.map(x => ({ ...x, shown_today: shown[x.id] || 0 }));
    },
    async bump(slotId, date, shown, picked) {
      const { error } = await client().rpc('bump_featured_food', { p_slot: slotId, p_day: date, p_shown: shown, p_picked: picked });
      if (error) console.error('featured impressions not counted:', error.message);
    },
  };
}

module.exports = { handle, makeDb, isHungry, parseAsk, parseHours, openNow, choose, listText, menuReply, resolvePick, standout, matchCraving, topDishes, priceText, localParts, ORDERING_LIVE };
