// Background function (name ends in -background): returns 202 at once, may run up to 15 minutes.
// Reads one manifest page (or a manifest spreadsheet) that greenlane.js stored as a job; the page polls for the result.
const { getStore, connectLambda } = require('@netlify/blobs');
const gl = require('./greenlane-core');
const { runManifestJob } = require('./greenlane');
exports.handler = async (event) => {
  const key = (event.headers || {})['x-agent-key'];
  if (!process.env.ADMIN_SECRET || key !== process.env.ADMIN_SECRET) return { statusCode: 401, body: 'Unauthorized' };
  try { connectLambda(event); } catch (e) {}
  try {
    const job = String((JSON.parse(event.body || '{}')).job || '').replace(/[^a-f0-9]/g, '');
    if (job) await runManifestJob(gl.store(getStore), job);
  } catch (err) { console.error('manifest reading failed:', err.message); }
  return { statusCode: 202 };
};
