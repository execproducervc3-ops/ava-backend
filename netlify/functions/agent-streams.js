// Scheduled trigger (every 15 minutes): starts the background function that checks the watched YouTube channels.
const core = require('./agent-core');
exports.handler = async () => {
  try {
    const status = await core.triggerBackground('agent-streams-background');
    return { statusCode: 200, body: 'triggered ' + status };
  } catch (err) {
    console.error('streams trigger failed:', err.message);
    return { statusCode: 500, body: err.message };
  }
};
