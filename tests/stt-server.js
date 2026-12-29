// The Mac mini speech server (tools/stt-server/server.js), with stand-in ffmpeg and whisper-cli programs.
// Run: node tests/stt-server.js
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sttfake-'));
const write = (n, body) => { const p = path.join(tmp, n); fs.writeFileSync(p, body, { mode: 0o755 }); return p; };
const log = path.join(tmp, 'calls.log');
const ffmpeg = write('ffmpeg', `#!/bin/sh\n# stand-in: copies the -i file to the last argument\nIN=""; while [ $# -gt 1 ]; do [ "$1" = "-i" ] && IN="$2"; shift; done\ncp "$IN" "$1"\necho ffmpeg >> "${log}"\n`);
const whisper = write('whisper-cli', `#!/bin/sh\necho "$@" >> "${log}"\nif grep -q BAD "$4" 2>/dev/null || [ "$(head -c 3 "$4")" = "BAD" ]; then echo broke >&2; exit 3; fi\nprintf '  [00:00:00.000 --> 00:00:02.000]  where yuh going  \\n'\n`);
const model = write('model.bin', 'x');
Object.assign(process.env, { STT_TOKEN: 'sekret-token', WHISPER_MODEL: model, WHISPER_BIN: whisper, FFMPEG_BIN: ffmpeg, MAX_BYTES: '1000', JOB_TIMEOUT_MS: '5000' });
const S = require('../tools/stt-server/server.js');
const call = (port, method, url, headers, body) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, method, path: url, headers }, res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ s: res.statusCode, b: d ? JSON.parse(d) : null })); });
  r.on('error', e => resolve({ s: 0, err: e.code })); if (body) r.write(body); r.end();
});
S.server.listen(0, '127.0.0.1', async () => {
  const port = S.server.address().port, A = { Authorization: 'Bearer sekret-token' };
  let r = await call(port, 'GET', '/health'); ok(r.s === 200 && r.b.ok, 'health answers');
  r = await call(port, 'POST', '/transcribe', {}, Buffer.from('audio')); ok(r.s === 401, 'no token is refused');
  r = await call(port, 'POST', '/transcribe', { Authorization: 'Bearer wrong' }, Buffer.from('audio')); ok(r.s === 401, 'wrong token is refused');
  r = await call(port, 'POST', '/transcribe', { Authorization: 'sekret-token' }, Buffer.from('audio')); ok(r.s === 200, 'token without the word Bearer is also accepted');
  r = await call(port, 'POST', '/transcribe', A, Buffer.from('audio bytes')); ok(r.s === 200 && r.b.text === 'where yuh going', 'audio in, clean words out (timestamps and spaces removed)');
  const calls = fs.readFileSync(log, 'utf8'); ok(/-l en/.test(calls) && /-nt/.test(calls) && /-np/.test(calls), 'language is forced to English, no timestamps');
  r = await call(port, 'POST', '/transcribe', A, Buffer.alloc(0)); ok(r.s === 400, 'empty upload refused');
  r = await call(port, 'POST', '/transcribe', A, Buffer.alloc(2000, 1)); ok(r.s === 413 || r.s === 0, 'oversized upload refused');
  r = await call(port, 'POST', '/transcribe', A, Buffer.from('BAD audio')); ok(r.s === 500 && r.b.error === 'transcription failed' && !/broke/.test(JSON.stringify(r.b)), 'a failing model returns a plain error, no internals');
  r = await call(port, 'POST', '/transcribe', A, Buffer.from('fine again')); ok(r.s === 200, 'still works after a failure');
  r = await call(port, 'GET', '/transcribe', A); ok(r.s === 404, 'wrong method refused');
  const rs = await Promise.all([1, 2, 3].map(i => call(port, 'POST', '/transcribe', A, Buffer.from('clip ' + i)))); ok(rs.every(x => x.s === 200 && x.b.text), 'several at once are all answered (queued)');
  const leftovers = fs.readdirSync(os.tmpdir()).filter(f => f.startsWith('stt-')); ok(leftovers.length === 0, 'temporary audio files are deleted');
  S.server.close(); fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
});
