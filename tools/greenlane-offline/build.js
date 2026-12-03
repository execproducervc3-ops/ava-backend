// Builds the Green Lane engine (tariff, duty, checks, XML, procedure codes) for the browser, so Green Lane keeps
// working when the internet is down (offline mode). It is NOT a public file: it's kept with the server's data
// (netlify/functions/greenlane-data/engine.js) and handed only to signed-in users whose company has offline use
// (Enterprise plans, and Green Lane's own admin), through ?action=engine. Only its version number is public.
// The same code as the server's (netlify/functions/greenlane-local.js and what it uses), with the data
// files built in. Run after changing the engine or its data:  node tools/greenlane-offline/build.js
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const esbuild = require('esbuild');
const root = path.join(__dirname, '../..'), fn = path.join(root, 'netlify/functions'), dataDir = path.join(fn, 'greenlane-data');
const out = path.join(fn, 'greenlane-data/engine.js');

const files = ['svg-tariff-hs2022.json', 'hs2022-desc.json', 'codes.json', 'svg-cpc-rules.json', 'svg-cpc.json', 'svg-tariff-asycuda.json', 'svg-vehicles.json', 'svg-tariff-orders.json', 'svg-tariff-online.json', 'currencies.json'];
const data = Object.fromEntries(files.map(f => [f, fs.readFileSync(path.join(dataDir, f), 'utf8')]));
// the version changes whenever the engine or its data change, so browsers fetch the new copy
const src = ['greenlane-core.js', 'greenlane-calc.js', 'greenlane-sad.js', 'greenlane-local.js', 'greenlane-match.js', 'greenlane-vehicle.js'].map(f => fs.readFileSync(path.join(fn, f), 'utf8')).join('\n');
const version = crypto.createHash('sha256').update(src + Object.values(data).join('')).digest('hex').slice(0, 12);

const shims = {
  // the engine reads its data files by name; here they're built in
  fs: `const D = ${JSON.stringify(data)}; module.exports = { readFileSync(p) { const k = String(p).split('/').pop(); if (k in D) return D[k]; throw new Error('no file ' + k); } };`,
  path: `module.exports = { join: (...a) => a.filter(Boolean).join('/') };`,
  './pal-core': `module.exports = { checkAuth: async () => false };`,
  bcryptjs: `module.exports = {};`,
  xlsx: `module.exports = {};`,
};
const shimPlugin = { name: 'shims', setup(b) {
  b.onResolve({ filter: /^(fs|path|bcryptjs|xlsx|\.\/pal-core)$/ }, a => ({ path: a.path, namespace: 'shim' }));
  b.onLoad({ filter: /.*/, namespace: 'shim' }, a => ({ contents: shims[a.path], loader: 'js' }));
} };

(async () => {
  const entry = `const L = require('./greenlane-local'); const gl = require('./greenlane-core');
    globalThis.GreenLaneEngine = { version: ${JSON.stringify(version)}, localAction: L.localAction, LOCAL_ACTIONS: L.LOCAL_ACTIONS, line: gl.line, prepare: gl.prepare };`;
  await esbuild.build({ stdin: { contents: entry, resolveDir: fn, loader: 'js' }, bundle: true, minify: true, format: 'iife', platform: 'browser', target: ['es2020'],
    define: { 'process.env.ANTHROPIC_API_KEY': 'undefined', 'process.env.LAMBDA_TASK_ROOT': '""', 'process.env': '{}', __dirname: '""' }, plugins: [shimPlugin], outfile: out, legalComments: 'none' });
  fs.writeFileSync(path.join(root, 'public/greenlane/engine-version.json'), JSON.stringify({ version }) + '\n');
  console.log(`engine.js ${version} ${(fs.statSync(out).size / 1e6).toFixed(2)} MB`);
})();
