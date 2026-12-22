// Netlify only ships the data files listed in netlify.toml included_files. Anything a function reads from disk with fs
// (path.join(__dirname, 'some-data', ...)) that is not listed works in every test, then is silently missing in production
// (this is what happened to the legal and electoral data). This test finds every such read and checks it is listed.
const fs = require('fs'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '..');
const toml = fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8');
const inc = (toml.match(/included_files\s*=\s*\[([^\]]*)\]/) || [, ''])[1].match(/"([^"]+)"/g).map(s => s.replace(/"/g, ''));

// glob (only the ** and * we use) -> does it cover this repo-relative path?
const covers = (patterns, rel) => patterns.some(g => {
  const re = new RegExp('^' + g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$');
  return re.test(rel);
});

// every path.join(__dirname, 'dir', ...) whose first segment is a sub-directory (not a sibling .js file)
function diskReads() {
  const dir = path.join(root, 'netlify/functions'), out = [];
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/path\.join\(__dirname,\s*'([^']+)'(?:,\s*'([^']+)')?/g)) {
      const first = m[1]; if (first.endsWith('.js') || first === '..') continue;
      out.push({ file: f, rel: 'netlify/functions/' + first + '/' + (m[2] || 'x') });   // a bare folder counts as a file inside it
    }
  }
  return out;
}

let pass = 0, fail = 0;
const t = (n, f) => { try { f(); pass++; } catch (e) { fail++; console.log('FAIL', n, '-', e.message); } };

t('included_files is found in netlify.toml', () => assert(inc.length >= 3, 'found ' + inc.length));
t('the matcher itself works (and would catch a missing folder)', () => {
  assert(covers(['netlify/functions/legal-data/**'], 'netlify/functions/legal-data/entries.json'));
  assert(!covers(['netlify/functions/greenlane-data/**'], 'netlify/functions/legal-data/entries.json'));
  assert(!covers([], 'netlify/functions/electoral-data/schedule.json'));
});
t('there are disk reads to check (so the scan is not silently empty)', () => assert(diskReads().length >= 5));
t('every file a function reads from disk is shipped by included_files', () => {
  const missing = diskReads().filter(r => !covers(inc, r.rel));
  assert.deepStrictEqual(missing.map(r => `${r.file} reads ${r.rel}`), []);
});
t('every folder named in included_files exists', () => {
  const gone = inc.filter(g => !g.includes('*') ? !fs.existsSync(path.join(root, g)) : !fs.existsSync(path.join(root, g.split('*')[0].replace(/\/$/, ''))));
  assert.deepStrictEqual(gone, []);
});
t('the data files that AVA depends on are present and parse', () => {
  for (const f of ['netlify/functions/legal-data/entries.json', 'netlify/functions/electoral-data/schedule.json', 'netlify/functions/greenlane-data/svg-vehicles.json']) JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
});

console.log(fail ? `data-bundle: ${fail} failed, ${pass} passed` : `data-bundle: all ${pass} pass`);
process.exit(fail ? 1 : 0);
