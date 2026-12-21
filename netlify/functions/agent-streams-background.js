// Background function: checks every active watched YouTube channel once (two cheap API calls each).
const streams = require('./streams-core.js');
exports.handler = async (event) => {
  const key = (event.headers || {})['x-agent-key'];
  if (!process.env.ADMIN_SECRET || key !== process.env.ADMIN_SECRET) return { statusCode: 401, body: 'Unauthorized' };
  try {
    const s = await streams.runStreamWatcher({});
    console.log('streams watcher done:', JSON.stringify(s));
  } catch (err) {
    console.error('streams watcher failed:', err.message);
  }
  return { statusCode: 202 };
};
