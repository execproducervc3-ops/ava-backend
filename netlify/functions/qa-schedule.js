// Scheduled daily (netlify.toml): starts the question check. It runs in the background because 40 real questions outlast a scheduled function.
const core = require('./agent-core');
exports.handler = async () => {
  try { const status = await core.triggerBackground('qa-run-background'); console.log('qa-run triggered:', status); return { statusCode: 200, body: 'triggered' }; }
  catch (err) { console.error('qa-run trigger failed:', err.message); return { statusCode: 500, body: err.message }; }
};
