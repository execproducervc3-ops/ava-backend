// "I want garbage bags" must not start the restaurant flow; real food asks still do.
const f = require('../netlify/functions/food-core.js');
const yes = ['I am hungry', 'I want a burger', 'I feel like having a burger', 'burger in Kingstown', 'I want some roti', 'craving pizza'];
const no = ['I want garbage bags', 'I need a plumber', 'I want a taxi', 'I want to go to Bequia', 'looking for a hotel', 'I want a phone charger', 'where can I buy garbage bags'];
let bad = 0;
for (const t of yes) if (!f.isHungry(t)) { bad++; console.log('FAIL should be food:', t); }
for (const t of no) if (f.isHungry(t)) { bad++; console.log('FAIL should not be food:', t); }
console.log(bad ? bad + ' failed' : 'food-intent: all ' + (yes.length + no.length) + ' pass');
process.exit(bad ? 1 : 0);
