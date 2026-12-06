// Runs another handler-level test with entries and batches read from and written to Postgres (PGlite, production schema).
// Usage: node tests/run-in-pg.js tests/fuzz-batch.js [args...]
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const fs = require('fs'), path = require('path');
(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  const pg = new PGlite({ extensions: { pg_trgm } });
  await pg.exec('create role anon; create role authenticated;');
  await pg.exec(fs.readFileSync(path.join(__dirname, '../tools/greenlane-db/schema.sql'), 'utf8'));
  const DB = require('../netlify/functions/greenlane-db.js');
  let n = 0; DB._test.setSql(async (t, p) => { n++; return (await pg.query(t, p)).rows; }); DB._test.setMode('pg');
  process.on('exit', () => console.log(`[run-in-pg] ${n} Postgres queries`));
  const target = path.resolve(process.argv[2]); process.argv.splice(1, 2, target);
  require(target);
})();
