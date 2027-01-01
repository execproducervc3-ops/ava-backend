// Intent watch (stage 1): works out what each WhatsApp message is FOR and keeps a tally. Watch only: nothing here changes a reply.
// It stores counts per day and per intent. No message text, no phone number, no user id is kept.
// A small model reads the message with a 2 second limit; if it is slow, down or unsure, the message is counted as "unknown".
const INTENTS = {
  find_place: 'looking for a place, business, shop, service or something to buy nearby',
  food: 'food, restaurants, takeaway, menus, where to eat',
  price_check: 'what something costs, prices, fares, comparing prices',
  landed_cost: 'cost of importing or shipping goods, duty, VAT, customs, buying from abroad',
  transport: 'ferry, bus, taxi, flights, getting from A to B, schedules',
  events: 'events, parties, shows, carnival, things happening',
  plan_trip: 'planning a visit, itinerary, tourism, things to do',
  public_info: 'government or public services, documents, opening hours, health, schools, legal questions',
  news_info: 'news, weather, general facts about SVG',
  chat: 'greeting, thanks, small talk, testing AVA',
  other: 'none of the above',
};
const LABELS = Object.keys(INTENTS);
const STORE = 'ava-intents';
const MODEL = process.env.AVA_INTENT_MODEL || 'claude-haiku-5-5';
const TIMEOUT_MS = 2000;

const parse = raw => {
  const w = String(raw || '').toLowerCase().match(/[a-z_]+/g) || [];
  return w.find(x => LABELS.includes(x)) || null;
};

async function classify(text, fetchFn = global.fetch, key = process.env.ANTHROPIC_API_KEY) {
  if (!key || !text) return 'unknown';
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: MODEL, max_tokens: 12,
        system: 'You label a WhatsApp message sent to AVA, a guide to Saint Vincent and the Grenadines. Reply with ONE label only, nothing else. Labels:\n' +
          LABELS.map(l => `${l}: ${INTENTS[l]}`).join('\n'),
        messages: [{ role: 'user', content: String(text).slice(0, 400) }],
      }),
    });
    if (!res.ok) return 'unknown';
    const d = await res.json();
    return parse(d && d.content && d.content[0] && d.content[0].text) || 'unknown';
  } catch (e) { return 'unknown'; }
  finally { clearTimeout(t); }
}

// Counts one message. Never throws, never stores the text.
async function watch({ text, store, day, fetchFn, key = process.env.ANTHROPIC_API_KEY }) {
  try {
    if (!store || !text || !key || process.env.AVA_ENV === 'preview') return null;   // no key: nothing is counted (an all-unknown tally would be noise)
    const label = await classify(text, fetchFn, key);
    const k = 'day/' + day;
    let rec = null; try { rec = await store.get(k, { type: 'json' }); } catch (e) {}
    rec = rec || { day, total: 0, counts: {} };
    rec.total++; rec.counts[label] = (rec.counts[label] || 0) + 1;   // two messages at the same instant can lose a count; fine for a tally
    await store.setJSON(k, rec);
    return label;
  } catch (e) { console.error('intent watch failed', e && e.message); return null; }
}

module.exports = { INTENTS, LABELS, STORE, parse, classify, watch };
