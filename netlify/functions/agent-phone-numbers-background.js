// Background function (name ends in -background): returns 202 immediately and may run for up to 15 minutes.
// Writes drafts only, never publishes. A person approves them in the admin page.
const phones = require('./agent-phones-core.js');
exports.handler = async (event) => {
  const key = (event.headers || {})['x-agent-key'];
  if (!process.env.ADMIN_SECRET || key !== process.env.ADMIN_SECRET) {
    return { statusCode: 401, body: 'Unauthorized' };
  }
  try {
    const summary = await phones.runPhoneNumbers({ limit: 4, recheckCount: 2 });
    console.log('phone-number agent done:', JSON.stringify(summary));
  } catch (err) {
    console.error('phone-number agent failed:', err.message);
  }
  return { statusCode: 202 };
};
