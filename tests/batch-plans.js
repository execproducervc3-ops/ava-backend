// Batch processing is Enterprise-only; trials keep their trial batches; Green Lane's own admin always has it.
const A = require('../netlify/functions/greenlane-auth.js');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('ok  ', m); } else { fail++; console.log('FAIL', m); } };
ok(A.batchAllowed({ plan: 'enterprise', role: 'admin' }), 'Enterprise (cloud) has batches');
ok(A.batchAllowed({ plan: 'enterprise-box', role: 'user' }), 'Enterprise + Box has batches');
ok(A.batchAllowed({ plan: 'trial', role: 'admin' }), 'trial keeps its trial batches');
ok(A.batchAllowed({ plan: 'owner', role: 'owner' }), "Green Lane's own admin has batches");
ok(!A.batchAllowed({ plan: 'monthly', role: 'admin' }), 'Monthly plan: no batches');
ok(!A.batchAllowed({ plan: 'per-entry', role: 'user' }), 'Per entry plan: no batches');
ok(A.batchAllowed({ plan: null, role: 'user' }), "company record not loaded yet: not locked out");
ok(!A.batchAllowed(null), 'nobody signed in: no batches');
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
