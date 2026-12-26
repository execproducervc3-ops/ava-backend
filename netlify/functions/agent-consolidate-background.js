// Background function: merges the pending finds from local AVA that share a topic (see brain-merge-pending.js).
const { mergePending } = require('./brain-merge-pending.js');
exports.handler = async (event) => {
  const key = (event.headers || {})['x-agent-key'];
  if (!process.env.ADMIN_SECRET || key !== process.env.ADMIN_SECRET) return { statusCode: 401, body: 'Unauthorized' };
  try {
    const { createClient } = require('@supabase/supabase-js');
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const B = require('./brain-drafts.js');
    const s = await mergePending({ db, ask: (sys, user) => B.askHaiku(sys, user, { timeoutMs: 60000, maxTokens: 4000 }), check: B.paragraphOk });
    console.log('merge finds done:', JSON.stringify(s));
  } catch (err) {
    console.error('merge finds failed:', err.message);
  }
  return { statusCode: 202 };
};
