const assert = require('assert');
const f = require(require('path').join(__dirname, '../../netlify/functions/food-core.js'));
const NOW = Date.UTC(2026, 11, 19, 23, 0);        // Sat 19 Dec 2026, 19:00 in St Vincent (UTC-4)

// ---- hours parsing
const p = s => f.parseHours(s);
assert.strictEqual(p('Mon-Sat 8am-10pm, Sun closed').summary, 'Mon-Sat 8am-10pm, Sun closed');
assert.strictEqual(p('daily 9am-9pm').summary, 'Mon-Sun 9am-9pm');
assert.strictEqual(p('Mon-Fri 7:30am-4pm; Sat 8am-2pm; Sun closed').summary, 'Mon-Fri 7:30am-4pm, Sat 8am-2pm, Sun closed');
assert.strictEqual(p('Mon-Sat 11am-2pm & 6pm-10pm').summary, 'Mon-Sat 11am-2pm & 6pm-10pm, Sun closed');
assert.strictEqual(p('24 hours').summary, 'Open 24 hours, every day');
assert.strictEqual(p('Fri-Sat 6pm-2am').hours.fri[0][1], 26 * 60);                // past midnight
assert.strictEqual(p('Mon-Sat 6-10pm').hours.mon[0][0], 18 * 60);                  // "6-10pm" is evening
assert.strictEqual(p('Mon-Fri 9-5pm').hours.mon[0][0], 9 * 60);                    // "9-5pm" is 9am to 5pm
assert.strictEqual(p('08:00-22:00').hours.sun[0][1], 22 * 60);                     // 24-hour clock, every day
assert.strictEqual(p('Mon-Sat 8-10'), null);                                       // ambiguous: ask again
assert.strictEqual(p('when we feel like it'), null);
assert.strictEqual(p('Mon-Sat soon'), null);
assert.strictEqual(p(''), null);

// ---- open now
const h = p('Mon-Sat 8am-10pm, Sun closed').hours;
assert.strictEqual(f.openNow(h, NOW), true);                                       // Sat 7pm
assert.strictEqual(f.openNow(h, Date.UTC(2026, 11, 20, 23, 0)), false);            // Sun 7pm: closed
assert.strictEqual(f.openNow(h, Date.UTC(2026, 11, 19, 10, 0)), false);            // Sat 6am
assert.strictEqual(f.openNow(null, NOW), null);
assert.strictEqual(f.openNow({}, NOW), null);
const late = p('Fri-Sat 6pm-2am').hours;                                           // Sat 1am is still Friday's opening
assert.strictEqual(f.openNow(late, Date.UTC(2026, 11, 19, 5, 0)), true);           // Sat 01:00 local
assert.strictEqual(f.openNow(late, Date.UTC(2026, 11, 19, 7, 30)), false);         // Sat 03:30 local

// ---- intent
for (const s of ["I'm hungry", 'im so hungry', 'where can I eat', 'any food near me in Bequia', 'I want something to eat', "what's good to eat", 'I need food']) assert(f.isHungry(s), s);
for (const s of ['what time is the ferry', 'dinner on the ferry costs?', 'hello', 'taxi fare to the airport']) assert(!f.isHungry(s), s);
assert.deepStrictEqual(f.parseAsk("I'm hungry, in Kingstown craving roti"), { place: 'kingstown', craving: 'roti' });
assert.deepStrictEqual(f.parseAsk("hungry in Bequia"), { place: 'bequia' });
assert.deepStrictEqual(f.parseAsk("hungry, surprise me"), { surprise: true });
assert.deepStrictEqual(f.parseAsk("I'm hungry"), {});

// ---- data
const hrs = s => p(s).hours;
const mk = (id, name, extra) => ({ id, name, parish: 'St George', island: 'St Vincent', address: `${name} St, Kingstown`, phone: '784-555-0' + id, category: 'restaurant', menu_updated_at: '2026-12-01', ...extra });
const L = [
  mk('1', 'Sky Lounge', { menu_image_url: 'https://x/sky.png', opening_hours: hrs('daily 10am-11pm'), menu_items: [{ title: 'Mains', items: [{ name: 'Grilled Fish', price: '$32' }, { name: 'Fried Chicken', price: '$22' }] }, { title: 'Drinks', items: [{ name: 'Rum Punch', price: '$12' }] }] }),
  mk('2', 'Mama Kitchen', { menu_image_url: 'https://x/mama.png', opening_hours: hrs('daily 8am-9pm'), menu_items: [{ title: 'Specials', items: [{ name: 'Chicken Roti', price: '15' }] }, { title: 'Mains', items: [{ name: 'Stew Fish', price: '$28' }] }] }),
  mk('3', 'Roti Hut', { menu_image_url: null, opening_hours: hrs('daily 9am-8pm'), menu_items: [{ title: 'Roti', items: [{ name: 'Veg Roti', price: '$12' }, { name: 'Beef Roti', price: '$14' }] }] }),
  mk('4', 'Closed Cafe', { opening_hours: hrs('Mon-Fri 8am-3pm, Sat closed, Sun closed'), menu_items: [{ title: 'Snacks', items: [{ name: 'Bake', price: '$5' }] }] }),
  mk('5', 'No Hours Grill', { menu_items: [{ title: 'Grill', items: [{ name: 'BBQ Chicken', price: '$20' }] }] }),
  mk('6', 'Bequia Beach Bar', { island: 'Bequia', parish: '', address: 'Port Elizabeth, Bequia', opening_hours: hrs('daily 10am-10pm'), menu_items: [{ title: 'Seafood', items: [{ name: 'Lobster', price: '$80' }] }] }),
];
const calls = { bump: [] };
const mkdb = (slots) => ({
  restaurants: async () => L, listing: async id => L.find(l => String(l.id) === String(id)),
  slots: async () => slots, bump: async (...a) => { calls.bump.push(a); },
});
const run = async (text, chat, slots = [], now = NOW) => f.handle({ text, chat: chat || {}, db: mkdb(slots), nowMs: now });

(async () => {
  // not hungry: not handled
  assert.strictEqual(await run('what is the ferry fare to Bequia'), null);

  // hungry with nothing said: ONE question
  let r = await run("I'm hungry");
  assert(/Where are you, and what are you in the mood for/.test(r.reply)); assert.strictEqual(r.food.stage, 'asked');

  // a stray 'thanks' after the question is not an answer
  assert.strictEqual(await run('thanks', { food: r.food }), null);
  assert((await run('anywhere', { food: r.food })).food.stage === 'shown');
  // answer the question: area only
  r = await run('Kingstown', { food: r.food }, [], NOW);
  assert.strictEqual(r.food.stage, 'shown'); console.log('--- no craving, Kingstown, no featured\n' + r.reply);
  assert(!/Featured/.test(r.reply)); assert(/Reply 1, 2 or 3/.test(r.reply));
  assert(!/Closed Cafe/.test(r.reply), 'closed place must not be listed as open');
  assert(/No Hours Grill|hours not confirmed/.test(r.reply) === false || r.food.options.length <= 3);
  // open ones come before the unconfirmed one
  const names = r.food.options.map(o => o.name);
  assert(names.indexOf('No Hours Grill') === -1 || names.indexOf('No Hours Grill') === names.length - 1);

  // craving: roti, with a featured slot for Mama Kitchen (open and relevant)
  const slots = [{ id: 'S1', listing_id: '2', shown_today: 3 }, { id: 'S2', listing_id: '1', shown_today: 1 }, { id: 'S3', listing_id: '4', shown_today: 0 }];
  r = await run("I'm hungry in Kingstown, craving roti", {}, slots);
  console.log('--- roti with featured slots\n' + r.reply);
  assert(/⭐ Featured/.test(r.reply));
  // S3 (Closed Cafe) is closed -> not eligible; S2 Sky Lounge has no roti -> not relevant; S1 Mama Kitchen has roti and is open
  assert.strictEqual(r.food.options[0].name, 'Mama Kitchen'); assert.strictEqual(r.food.options[0].slotId, 'S1');
  assert(/Chicken Roti — EC\$15/.test(r.reply), 'standout dish is the matching one, price formatted');
  assert(!/Sky Lounge/.test(r.reply), 'a place with no roti is not offered');
  assert(calls.bump.some(c => c[0] === 'S1' && c[2] === 1), 'impression counted for the featured slot');

  // rotation: fewest shown today goes first
  const slots2 = [{ id: 'A', listing_id: '1', shown_today: 5 }, { id: 'B', listing_id: '2', shown_today: 1 }];
  r = await run("hungry in Kingstown", {}, slots2);
  assert.strictEqual(r.food.options[0].slotId, 'B');

  // featured never when the place has no confirmed hours
  r = await run("hungry in Kingstown", {}, [{ id: 'Z', listing_id: '5', shown_today: 0 }]);
  assert(!/Featured/.test(r.reply));

  // featured place not shown twice
  r = await run("hungry in Kingstown", {}, [{ id: 'B', listing_id: '2', shown_today: 0 }]);
  assert.strictEqual(r.food.options.filter(o => o.name === 'Mama Kitchen').length, 1);

  // picking: by number, by name, impressions "picked"
  const shown = r.food;
  calls.bump.length = 0;
  let pick = await run('1', { food: shown });
  assert(/Mama Kitchen/.test(pick.reply)); assert.strictEqual(pick.mediaUrl, 'https://x/mama.png'); assert(/To order, call 784-555-02/.test(pick.reply));
  assert(!/Just tell me what you would like/.test(pick.reply), 'does not promise ordering that is not built');
  assert(calls.bump.some(c => c[0] === 'B' && c[3] === 1), 'pick counted');
  pick = await run('the second one', { food: shown }); assert(pick && pick.reply);
  // text fallback when there is no picture
  const noPic = { stage: 'shown', at: NOW, options: [{ id: '3', name: 'Roti Hut', slotId: null }] };
  pick = await run('roti hut', { food: noPic }); assert.strictEqual(pick.mediaUrl, null); assert(/Top dishes:\n• Veg Roti — EC\$12/.test(pick.reply)); console.log('--- no picture\n' + pick.reply);
  // something unrelated while a list is open: not handled, normal AVA answers
  assert.strictEqual(await run('what is the weather', { food: shown }), null);
  // an old list does not capture a stray "1"
  assert.strictEqual(await run('1', { food: { ...shown, at: NOW - 31 * 60000 } }), null);

  // nothing honest to show -> null (normal AVA chat answers)
  assert.strictEqual(await run('hungry in Mayreau'), null);
  // everything in the area is closed
  r = await run('hungry in Bequia', {}, [], Date.UTC(2026, 11, 19, 6, 0)); assert(/Nothing on AVA looks open right now in bequia/.test(r.reply));
  // craving nobody has
  r = await run('hungry in Kingstown craving sushi'); assert(/No menu on AVA lists sushi right now/.test(r.reply)); console.log('--- craving miss\n' + r.reply);
  // after midnight local, only a late place is open
  // only unconfirmed places: honest label
  const only = { restaurants: async () => [L[4]], listing: async () => L[4], slots: async () => [], bump: async () => {} };
  r = await f.handle({ text: 'hungry in Kingstown', chat: {}, db: only, nowMs: NOW }); assert(/I do not have their hours yet/.test(r.reply)); assert(/hours not confirmed/.test(r.reply)); console.log('--- unconfirmed only\n' + r.reply);
  // WhatsApp length
  assert(r.reply.length < 1200);
  console.log('ALL FOOD TESTS PASSED');
})().catch(e => { console.error('FAIL', e); process.exit(1); });

// Natural phrasings count as a hungry ask; shopping and other questions do not.
(() => {
  const yes = ["i'm in kingstown, i feel like having a burger", 'i feel like having a burger', 'burger in kingstown', 'I want a burger', 'craving pizza', 'any good roti spots?', 'where can i get a burger'];
  const no = ['how much is fish at the market', 'ferry fare to bequia', 'what is the price of chicken', 'where can i buy rice', 'hello', 'weather in kingstown'];
  yes.forEach(t => assert.strictEqual(f.isHungry(t), true, t));
  no.forEach(t => assert.strictEqual(f.isHungry(t), false, t));
  console.log('ALL FOOD TESTS PASSED (phrasings)');
})();
