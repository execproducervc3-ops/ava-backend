// TEMPORARY (removed after the run): the accuracy check's stored results. Same one-off token.
const { getStore, connectLambda } = require('@netlify/blobs');
const gl = require('./greenlane-core');
const { okToken } = require('./greenlane-accuracy-background');
exports.handler = async (event) => {
  if (!okToken((event.headers || {})['x-acc-token'])) return { statusCode: 401, body: 'Unauthorized' };
  try { connectLambda(event); } catch (e) {}
  const mode = (event.queryStringParameters || {}).mode === 'r2' ? 'r2' : 'r1';
  const r = await gl.store(getStore).get('accuracy/' + mode);
  return { statusCode: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(r || { state: 'none' }) };
};
