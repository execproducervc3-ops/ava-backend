// "I want garbage bags" must not start the restaurant flow; real food asks still do.
const f = require('../netlify/functions/food-core.js');
const yes = ['I am hungry', 'I want a burger', 'I feel like having a burger', 'burger in Kingstown', 'I want some roti', 'craving pizza'];
const no = ['I want garbage bags', 'I need a plumber', 'I want a taxi', 'I want to go to Bequia', 'looking for a hotel', 'I want a phone charger', 'where can I buy garbage bags'];
let bad = 0;
// a two-word dish stays one dish, so a menu with only a chicken sandwich is not offered for "chicken pasta"
if (f.parseAsk('I want chicken pasta').craving !== 'chicken pasta') { bad++; console.log('FAIL: chicken pasta split'); }
if (f.parseAsk('I want a burger please').craving !== 'burger') { bad++; console.log('FAIL: burger please'); }
const menu = { menu_items: [{ title: 'Mains', items: [{ name: 'Chicken sandwich' }, { name: 'Classic burger' }] }] };
if (f.matchCraving(menu, 'chicken pasta').score !== 0) { bad++; console.log('FAIL: pasta matched sandwich'); }
if (f.matchCraving(menu, 'chicken').score !== 3) { bad++; console.log('FAIL: chicken should match'); }
for (const t of yes) if (!f.isHungry(t)) { bad++; console.log('FAIL should be food:', t); }
for (const t of no) if (f.isHungry(t)) { bad++; console.log('FAIL should not be food:', t); }
console.log(bad ? bad + ' failed' : 'food-intent: all ' + (yes.length + no.length + 4) + ' pass');
process.exit(bad ? 1 : 0);
