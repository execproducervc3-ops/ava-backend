// Weight check: does a line's weight fit the goods of the tariff line it's under?
// A line whose value per kilogram, or weight per piece, is far outside what such goods usually come to points to
// goods under the wrong tariff line, a misdescribed item, or a wrong quantity, weight or value. The broker confirms
// or corrects it. Only weights from the documents are judged (an invoice's net weight, or "24 x 500g" in the
// description), never weights Green Lane shared out itself.
//
// Ranges are typical import unit values in US$ per kg, deliberately wide (roughly the 2nd to 98th percentile of
// world trade unit values, rounded out), so only real outliers are flagged. Tune them as real entries come in.

// by HS chapter: [min, max] US$ per kg
const CHAPTER = {
  '01': [1, 60], '02': [1, 25], '03': [1, 50], '04': [0.5, 25], '05': [0.2, 200], '06': [0.5, 80], '07': [0.15, 10], '08': [0.15, 15],
  '09': [0.8, 60], '10': [0.1, 4], '11': [0.15, 6], '12': [0.2, 60], '13': [1, 80], '14': [0.2, 20], '15': [0.4, 20], '16': [1, 30],
  '17': [0.2, 15], '18': [1, 40], '19': [0.5, 30], '20': [0.4, 15], '21': [0.5, 60], '22': [0.2, 80], '23': [0.1, 6], '24': [2, 250],
  '25': [0.02, 5], '26': [0.02, 5], '27': [0.05, 8], '28': [0.1, 100], '29': [0.3, 500], '30': [2, 5000], '31': [0.1, 3], '32': [0.4, 50],
  '33': [1, 400], '34': [0.4, 40], '35': [0.5, 80], '36': [1, 60], '37': [2, 500], '38': [0.2, 100], '39': [0.4, 80], '40': [0.4, 60],
  '41': [0.5, 80], '42': [2, 800], '43': [5, 2000], '44': [0.05, 30], '45': [1, 40], '46': [0.5, 40], '47': [0.2, 3], '48': [0.3, 40],
  '49': [1, 150], '50': [5, 300], '51': [2, 150], '52': [1, 80], '53': [0.5, 40], '54': [1, 100], '55': [1, 80], '56': [0.8, 60],
  '57': [1, 80], '58': [2, 200], '59': [1, 80], '60': [2, 100], '61': [2, 400], '62': [2, 500], '63': [0.3, 150], '64': [2.5, 400],
  '65': [2, 300], '66': [1, 100], '67': [2, 400], '68': [0.05, 30], '69': [0.2, 40], '70': [0.2, 80], '71': [5, 100000], '72': [0.2, 20],
  '73': [0.4, 60], '74': [1.5, 80], '75': [5, 100], '76': [1, 60], '78': [0.5, 30], '79': [1, 30], '80': [5, 100], '81': [2, 2000],
  '82': [1.5, 200], '83': [1, 120], '84': [1.5, 3000], '85': [1.5, 6000], '86': [1, 60], '87': [1.5, 150], '88': [10, 20000], '89': [1, 200],
  '90': [5, 20000], '91': [5, 30000], '92': [2, 500], '93': [5, 1000], '94': [0.8, 120], '95': [1, 300], '96': [0.8, 400], '97': [5, 1000000],
};
// tighter, by heading (4 digits) where goods are uniform enough
const HEADING = {
  '0201': [2, 25], '0202': [1.5, 20], '0207': [0.8, 10], '0303': [0.8, 25], '0304': [1.5, 40], '0402': [1.5, 15], '0406': [2, 40],
  '0803': [0.15, 3], '0804': [0.3, 12], '0808': [0.4, 6], '1006': [0.2, 4], '1101': [0.15, 2], '1701': [0.2, 4], '1905': [0.8, 30],
  '2202': [0.2, 8], '2203': [0.4, 10], '2204': [0.8, 80], '2208': [1, 150], '2402': [5, 300], '2523': [0.03, 0.5],
  '3004': [5, 5000], '3208': [1, 40], '3209': [0.8, 30], '3304': [5, 600], '3305': [1, 150], '3401': [0.5, 20], '3402': [0.4, 20],
  '3923': [0.8, 40], '3924': [1, 50], '4011': [1, 25], '6109': [3, 200], '6110': [4, 300], '6203': [4, 300], '6204': [4, 400],
  '6402': [2.5, 150], '6403': [5, 400], '6404': [3, 250], '7210': [0.4, 5], '7214': [0.3, 4], '7308': [0.6, 20], '8205': [2, 150],
  '8415': [3, 80], '8418': [2, 40], '8471': [10, 3000], '8517': [20, 6000], '8528': [5, 200], '8703': [3, 150], '8704': [2, 100],
  '9401': [1.5, 120], '9403': [1, 80], '9603': [1, 150],
};
// weight of one piece, kg, for counted goods: [min, max]
const PIECE = {
  '6109': [0.05, 1], '6110': [0.1, 2.5], '6203': [0.1, 2.5], '6204': [0.08, 2.5], '6402': [0.1, 4], '6403': [0.15, 5], '6404': [0.1, 4],
  '8471': [0.15, 40], '8517': [0.03, 3], '8528': [0.5, 80], '8415': [5, 300], '8418': [10, 300], '8703': [500, 5000],
  '4011': [0.3, 200], '8205': [0.02, 25],
};
const COUNTED = /^(ea|each|pc|pcs|piece|pieces|pr|prs|pair|pairs|u|unit|units|nmb|no|nos|set|sets)?$/i;
const USD_PER_XCD = 1 / 2.7169;
const money = x => x >= 100 ? Math.round(x).toLocaleString('en-US') : x >= 1 ? x.toFixed(2) : x.toFixed(3);
const rng = x => x >= 100 ? Math.round(x).toLocaleString('en-US') : String(+x.toFixed(2));

// returns null, or { kind: 'value'|'piece', text } describing the mismatch
function weightCheck({ code, desc, amount, kg, qty, unit, rate }) {
  if (!code || !(kg > 0)) return null;
  const head = code.slice(0, 4), ch = code.slice(0, 2);
  if (amount > 0 && rate > 0) {
    const usd = amount * rate * USD_PER_XCD, perKg = usd / kg, r = HEADING[head] || CHAPTER[ch];
    if (r && (perKg < r[0] || perKg > r[1])) {
      return { kind: 'value', perKg, range: r, text: `${money(kg)} kg for US$${money(usd)} is US$${money(perKg)} a kilo; goods under ${head.slice(0, 2)}.${head.slice(2)}${desc ? ` (${desc})` : ''} usually come to US$${rng(r[0])}–${rng(r[1])} a kilo` };
    }
  }
  const p = PIECE[head];
  if (p && qty > 0 && COUNTED.test(String(unit || '').trim())) {
    const each = kg / qty;
    if (each < p[0] || each > p[1]) return { kind: 'piece', each, range: p, text: `${qty} weigh ${money(kg)} kg, ${money(each)} kg each; one of these usually weighs ${rng(p[0])}–${rng(p[1])} kg` };
  }
  return null;
}
module.exports = { weightCheck, CHAPTER, HEADING, PIECE };
