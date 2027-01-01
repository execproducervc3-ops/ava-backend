// Intent watch: labels a message, counts it, keeps no text, never breaks a reply.
const IW = require('../netlify/functions/intent-watch.js');
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const mem = {}; const store = { get: async k => mem[k] ? JSON.parse(mem[k]) : null, setJSON: async (k, v) => { mem[k] = JSON.stringify(v); } };
const model = label => async () => ({ ok: true, json: async () => ({ content: [{ text: label }] }) });
(async () => {
  ok(IW.parse('food') === 'food' && IW.parse('Label: landed_cost.') === 'landed_cost' && IW.parse('banana') === null, 'parse');
  ok(await IW.classify('where can I eat roti', model('food'), 'k') === 'food', 'classifies');
  ok(await IW.classify('x', model('nonsense'), 'k') === 'unknown', 'unclear answer is unknown');
  ok(await IW.classify('x', async () => ({ ok: false }), 'k') === 'unknown', 'model error is unknown');
  ok(await IW.classify('x', async () => { throw new Error('down'); }, 'k') === 'unknown', 'model down is unknown');
  ok(await IW.classify('x', model('food'), '') === 'unknown', 'no key is unknown');
  const t0 = Date.now(); const slow = (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('aborted'))));
  ok(await IW.classify('x', slow, 'k') === 'unknown' && Date.now() - t0 < 3000, 'a slow model is cut off at 2 seconds');
  await IW.watch({ text: 'where can I eat roti 7845550100', store, day: '2027-01-01', fetchFn: model('food'), key: 'k' });
  await IW.watch({ text: 'duty on a tv', store, day: '2027-01-01', fetchFn: model('landed_cost'), key: 'k' });
  await IW.watch({ text: 'hi', store, day: '2027-01-01', fetchFn: model('food'), key: 'k' });
  const r = JSON.parse(mem['day/2027-01-01']); ok(r.total === 3 && r.counts.food === 2 && r.counts.landed_cost === 1, 'counts per intent');
  ok(!/roti|7845550100|duty|tv/.test(JSON.stringify(mem)), 'no message text or number is stored');
  ok(await IW.watch({ text: 'hi', store: { get: async () => { throw new Error('x'); }, setJSON: async () => { throw new Error('x'); } }, day: 'd', fetchFn: model('chat'), key: 'k' }) === null, 'storage failure never throws');
  ok(await IW.watch({ text: '', store, day: 'd' }) === null && await IW.watch({ text: 'hi', store: null, day: 'd' }) === null, 'nothing to count, nothing done');
  console.log(`intent-watch: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
