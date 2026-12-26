// Scheduled trigger (daily): merges local AVA's pending finds that share a topic, so the review list stays short.
const core = require('./agent-core');
exports.handler = async () => {
  try { return { statusCode: 200, body: 'triggered ' + await core.triggerBackground('agent-consolidate-background') }; }
  catch (err) { console.error('merge finds trigger failed:', err.message); return { statusCode: 500, body: err.message }; }
};
