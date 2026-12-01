// Green Lane slow work (runs up to 15 minutes): reading document photos, classifying lines.
// The page polls greenlane?action=job&id=... for the result.
const { getStore, connectLambda } = require('@netlify/blobs');
const gl = require('./greenlane-core');

exports.handler = async (event) => {
  try { connectLambda(event); } catch (e) {}
  const st = gl.store(getStore);
  let body = {};
  try { body = JSON.parse(event.body || '{}'); } catch (e) {}
  const id = String(body.job || '').replace(/[^a-z0-9-]/gi, '').slice(0, 40);
  if (!id) return;
  try {
    if (!(await gl.authed(event))) { await st.set('job/' + id, { status: 'error', error: 'Wrong password' }); return; }
    await st.set('job/' + id, { status: 'working', kind: body.kind, at: new Date().toISOString() });
    let result;
    if (body.kind === 'read') result = await gl.readDocuments((body.images || []).slice(0, 8));
    else if (body.kind === 'classify') result = await gl.classify(body.items || [], (d) => st.get(gl.memKey(d)));
    else throw new Error('unknown job');
    await st.set('job/' + id, { status: 'done', kind: body.kind, result, at: new Date().toISOString() });
  } catch (e) {
    await st.set('job/' + id, { status: 'error', error: e.message, at: new Date().toISOString() });
  }
};
