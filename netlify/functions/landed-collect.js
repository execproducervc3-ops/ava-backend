// Scheduled (every 20 minutes, see netlify.toml): one BE FORWARD stock list page per run. See landed-run.js.
const { getStore, connectLambda } = require('@netlify/blobs');
const R = require('./landed-run');

exports.handler = async (event) => {
  try { connectLambda(event); } catch (e) {}
  try {
    const st = getStore({ name: R.STORE });
    const s = await R.runOnce(st);
    console.log('landed-collect', JSON.stringify(s.last), 'index', s.indexCount);
    return { statusCode: 200, body: 'ok' };
  } catch (e) {
    console.error('landed-collect failed', e);
    return { statusCode: 500, body: 'failed' };
  }
};
