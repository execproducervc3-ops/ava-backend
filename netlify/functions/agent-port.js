// Scheduled trigger (daily): starts the background function that pulls the Port Authority's public schedule.
const core = require('./agent-core');
exports.handler = async () => {
  try {
    const status = await core.triggerBackground('agent-port-background');
    return { statusCode: 200, body: 'triggered ' + status };
  } catch (err) {
    console.error('port trigger failed:', err.message);
    return { statusCode: 500, body: err.message };
  }
};
