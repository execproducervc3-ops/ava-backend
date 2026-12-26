// Background function: pulls the public PortCall schedule (cruise calls, in port, the week's movements) and logs what changed.
const port = require('./port-core.js');
exports.handler = async (event) => {
  const key = (event.headers || {})['x-agent-key'];
  if (!process.env.ADMIN_SECRET || key !== process.env.ADMIN_SECRET) return { statusCode: 401, body: 'Unauthorized' };
  try {
    const { createClient } = require('@supabase/supabase-js');
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const s = await port.runPort({ store: port.supabaseStore(db), fetchFn: fetch });
    console.log('port schedule done:', JSON.stringify(s));
  } catch (err) {
    console.error('port schedule failed:', err.message);
  }
  return { statusCode: 202 };
};
