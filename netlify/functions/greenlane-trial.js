// Green Lane trial accounts (Dec 2026): a company on the "trial" plan gets the full product for a short time, with caps.
//   - 14 days from when the company was added (the owner can extend it in the Monitor)
//   - 5 single entries exported, and 2 batches; each batch exports up to 10 entries, which the broker picks
//   - invoice photos read: 10 for single entries, 30 per batch, 70 in all (a manifest XML is free)
//   - entry files only once every stop is resolved (IM7 is a stop, so a trial exports IM4 entries only)
// An entry counts once, when its file is first exported: drafts, fixes and downloading it again are free.
// Each use is its own small record (trial/<org>/<kind>/...), counted from the key list, so readings that run
// side by side never overwrite each other's count.
const crypto = require('crypto');

const LIMITS = { days: 14, singles: 5, batches: 2, perBatch: 10, photosSingle: 10, photosBatch: 30, photosTotal: 70 };
const CONSULT = 'mailto:execproducervc3@gmail.com?subject=Green%20Lane%20consultation&body=Hi%2C%20we%27ve%20been%20trying%20Green%20Lane%20and%20would%20like%20to%20schedule%20a%20consultation.%0ACompany%3A%20%0ABest%20days%2Ftimes%3A%20%0APhone%3A%20';

const isTrial = (who) => !!who && who.plan === 'trial' && who.org !== 'main' && who.role !== 'owner';
const safe = (s) => String(s || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 60);
const rand = () => Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
const ended = (who) => !!who.trialEnds && Date.now() > Date.parse(who.trialEnds);
const endsFor = (from, days) => new Date(Date.parse(from || new Date().toISOString()) + days * 864e5).toISOString();

async function keys(st, org, kind) { return (await st.list(`trial/${org}/${kind}/`)).map((k) => k.slice(`trial/${org}/${kind}/`.length)); }

async function status(st, who) {
  if (!isTrial(who)) return null;
  const [singles, batches, bx, photos] = await Promise.all(['single', 'batch', 'bx', 'photo'].map((k) => keys(st, who.org, k)));
  const perBatch = {}, batchPhotos = {};
  for (const k of bx) { const b = k.split('/')[0]; perBatch[b] = (perBatch[b] || 0) + 1; }
  let single = 0;
  for (const k of photos) { const c = k.split('/')[0]; if (c === 'single') single++; else { const b = c.replace(/^b-/, ''); batchPhotos[b] = (batchPhotos[b] || 0) + 1; } }
  return { trial: true, ends: who.trialEnds || null, ended: ended(who), limits: LIMITS, consult: CONSULT,
    used: { singles: singles.length, singleIds: singles, batches: batches.length, batchIds: batches, perBatch, exported: bx, photos: { total: photos.length, single, batch: batchPhotos } } };
}

const limit = (error) => ({ error, trialLimit: true, consult: CONSULT });
const endedMsg = (who) => limit(`Your Green Lane trial ended ${new Date(who.trialEnds).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}. Your entries are still here to look at. Schedule a consultation to carry on.`);

// Before a photo is read. ctx: { kind: 'single' } or { kind: 'batch', batch: <saved batch id> }
async function beforeRead(st, who, ctx = {}) {
  if (!isTrial(who)) return null;
  if (ended(who)) return endedMsg(who);
  const s = await status(st, who), u = s.used;
  if (u.photos.total >= LIMITS.photosTotal) return limit(`The trial's ${LIMITS.photosTotal} photo readings are used up. Schedule a consultation to carry on.`);
  let c = 'single';
  if (ctx.kind === 'batch') {
    const b = safe(ctx.batch);
    if (!b || !u.batchIds.includes(b)) return limit('Save the batch first, then add its documents.');
    if ((u.photos.batch[b] || 0) >= LIMITS.photosBatch) return limit(`This batch has used its ${LIMITS.photosBatch} photo readings in the trial. Schedule a consultation to carry on.`);
    c = 'b-' + b;
  } else if (u.photos.single >= LIMITS.photosSingle) return limit(`The ${LIMITS.photosSingle} photo readings for single entries are used up in the trial. Schedule a consultation to carry on.`);
  await st.set(`trial/${who.org}/photo/${c}/${rand()}`, { at: new Date().toISOString(), user: who.email });
  return null;
}

// Before a batch is saved: a new batch takes one of the trial's batches. Returns the error, or null.
async function beforeBatchSave(st, os, who, id) {
  if (!isTrial(who)) return null;
  if (ended(who)) return endedMsg(who);
  const b = safe(id);
  if (b && (await st.get(`trial/${who.org}/batch/${b}`))) return null;
  if (b && (await os.get('batches/' + b))) return null;   // made before the company was put on a trial
  const s = await status(st, who);
  if (s.used.batches >= LIMITS.batches) return limit(`The trial includes ${LIMITS.batches} batches, and both are in use. Schedule a consultation to run more.`);
  return null;
}
async function afterBatchSave(st, who, id) { if (isTrial(who)) await st.set(`trial/${who.org}/batch/${safe(id)}`, { at: new Date().toISOString(), user: who.email }); }

// May this entry's file be exported? Counts it the first time. Batch entries count against their batch's 10.
async function mayExport(st, who, e, s) {
  if (!isTrial(who)) return { ok: true };
  if (ended(who)) return { ok: false, ...endedMsg(who) };
  s = s || await status(st, who);
  if (e.batch && e.batch.id && e.batch.key) {
    const b = safe(e.batch.id), k = `${b}/${safe(e.batch.key)}`;
    if (s.used.exported.includes(k)) return { ok: true };
    if ((s.used.perBatch[b] || 0) >= LIMITS.perBatch) return { ok: false, locked: true, ...limit(`The trial exports ${LIMITS.perBatch} entries per batch. Schedule a consultation to export the rest.`) };
    await st.set(`trial/${who.org}/bx/${k}`, { at: new Date().toISOString(), user: who.email, entry: e.id });
    s.used.exported.push(k); s.used.perBatch[b] = (s.used.perBatch[b] || 0) + 1;
    return { ok: true, counted: true };
  }
  const id = safe(e.id);
  if (s.used.singleIds.includes(id)) return { ok: true };
  if (s.used.singles >= LIMITS.singles) return { ok: false, locked: true, ...limit(`The trial's ${LIMITS.singles} single entries are used. Schedule a consultation to carry on.`) };
  await st.set(`trial/${who.org}/single/${id}`, { at: new Date().toISOString(), user: who.email });
  s.used.singleIds.push(id); s.used.singles++;
  return { ok: true, counted: true };
}

// Work that stops when the trial has ended (looking at entries and batches still works)
const ENDED_BLOCKS = ['read', 'manifestPage', 'classifyA', 'classifyB', 'batchSave', 'batchXml', 'trialExport', 'pairStart'];

module.exports = { LIMITS, CONSULT, isTrial, ended, endsFor, status, beforeRead, beforeBatchSave, afterBatchSave, mayExport, endedMsg, ENDED_BLOCKS };
