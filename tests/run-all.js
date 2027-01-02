// Runs every test file in this folder, one after another, and lists the ones that fail. Used by the pull-request check.
//   node tests/run-all.js            all        node tests/run-all.js whatsapp qa     only files whose name contains one of these
// A file passes when it exits 0. Helpers and the browser folder are skipped. Each file gets 3 minutes (15 with --slow, which also runs the fuzz files that take longer).
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const SKIP = new Set(['run-all.js', 'fake-kv-supabase.js', 'run-in-pg.js']);   // run-in-pg.js is a helper that takes arguments
const SLOW = new Set(['fuzz-asycuda.js', 'fuzz-db-month.js']);                // over 3 minutes each: only with --slow (the weekly run)
const slow = process.argv.includes('--slow');
const want = process.argv.slice(2).filter(a => a !== '--slow');
const files = fs.readdirSync(__dirname).filter(f => f.endsWith('.js') && !SKIP.has(f) && (slow || !SLOW.has(f) || want.some(w => f.includes(w))) && (!want.length || want.some(w => f.includes(w)))).sort();
const bad = []; const t0 = Date.now();
for (const f of files) {
  const t = Date.now();
  const r = spawnSync('node', [path.join(__dirname, f)], { encoding: 'utf8', timeout: slow ? 900000 : 180000, cwd: path.join(__dirname, '..') });
  const okay = r.status === 0;
  console.log(`${okay ? 'ok  ' : 'FAIL'} ${f} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
  if (!okay) { bad.push(f); console.log((r.stdout + r.stderr).split('\n').filter(l => /FAIL|Error|failed/i.test(l)).slice(0, 6).map(l => '       ' + l.slice(0, 200)).join('\n')); }
}
console.log(`\n${files.length - bad.length}/${files.length} test files passed in ${((Date.now() - t0) / 1000).toFixed(0)}s${bad.length ? '\nFAILED: ' + bad.join(', ') : ''}`);
process.exit(bad.length ? 1 : 0);
