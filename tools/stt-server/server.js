// AVA's own speech-to-text server, for the Mac mini. Audio in, words out; nothing is kept.
//   POST /transcribe   (header "Authorization: Bearer <STT_TOKEN>", body = the raw audio file, e.g. a WhatsApp voice note)  ->  { "text": "..." }
//   GET  /health       ->  { "ok": true }
// It converts the audio with ffmpeg, runs whisper.cpp's whisper-cli on it, deletes the temporary files, and answers.
// One recording at a time (a queue), so a busy moment can't overload the machine. No dependencies: plain Node.
//
// Settings (environment variables):
//   STT_TOKEN      required. A long random secret; AVA sends it, anyone without it is refused.
//   WHISPER_MODEL  required. Path to a whisper.cpp model file, e.g. /Users/you/stt/ggml-large-v3-turbo-q5_0.bin
//   WHISPER_BIN    default "whisper-cli"      FFMPEG_BIN  default "ffmpeg"
//   WHISPER_LANG   default "en"  (forced, because automatic detection can mistake Caribbean speech for another language)
//   PORT           default 8787                HOST        default 127.0.0.1 (leave it; the tunnel reaches it locally)
//   WHISPER_THREADS optional                  JOB_TIMEOUT_MS default 25000       MAX_BYTES default 10485760
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { spawn } = require('child_process');

const env = process.env;
const TOKEN = env.STT_TOKEN || '', MODEL = env.WHISPER_MODEL || '';
const BIN = env.WHISPER_BIN || 'whisper-cli', FFMPEG = env.FFMPEG_BIN || 'ffmpeg', LANG = env.WHISPER_LANG || 'en';
const PORT = Number(env.PORT || 8787), HOST = env.HOST || '127.0.0.1';
const TIMEOUT = Number(env.JOB_TIMEOUT_MS || 25000), MAX = Number(env.MAX_BYTES || 10 * 1024 * 1024);

const send = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) }); res.end(b); };
const sameToken = h => { const a = Buffer.from(String(h || '').replace(/^Bearer\s+/i, '')), b = Buffer.from(TOKEN); return a.length === b.length && crypto.timingSafeEqual(a, b); };

function run(cmd, args, ms) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = '';
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(cmd + ' timed out')); }, ms);
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error(cmd + ' exited ' + code + ': ' + err.slice(-300))); });
  });
}

async function transcribe(audio) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-')); const inp = path.join(dir, 'in'), wav = path.join(dir, 'in.wav');
  try {
    fs.writeFileSync(inp, audio);
    await run(FFMPEG, ['-y', '-loglevel', 'error', '-i', inp, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav], TIMEOUT);
    const args = ['-m', MODEL, '-f', wav, '-l', LANG, '-nt', '-np']; if (env.WHISPER_THREADS) args.push('-t', env.WHISPER_THREADS);
    const out = await run(BIN, args, TIMEOUT);
    return out.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {} }
}

let chain = Promise.resolve();                       // one recording at a time
const queued = fn => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true });
  if (req.method !== 'POST' || req.url !== '/transcribe') return send(res, 404, { error: 'not found' });
  if (!TOKEN || !sameToken(req.headers.authorization)) return send(res, 401, { error: 'unauthorized' });
  const chunks = []; let size = 0, dead = false;
  req.on('data', c => { size += c.length; if (size > MAX) { dead = true; send(res, 413, { error: 'too large' }); req.destroy(); } else chunks.push(c); });
  req.on('end', async () => {
    if (dead) return;
    if (!size) return send(res, 400, { error: 'no audio' });
    const t0 = Date.now();
    try { const text = await queued(() => transcribe(Buffer.concat(chunks))); console.log(new Date().toISOString(), 'ok', Math.round(size / 1024) + ' KB', ((Date.now() - t0) / 1000).toFixed(1) + ' s'); send(res, 200, { text }); }
    catch (e) { console.error(new Date().toISOString(), 'transcribe failed:', e.message); send(res, 500, { error: 'transcription failed' }); }
  });
});

if (require.main === module) {
  if (!TOKEN || !MODEL) { console.error('Set STT_TOKEN and WHISPER_MODEL first. See tools/stt-server/README.md'); process.exit(1); }
  server.listen(PORT, HOST, () => console.log(`AVA speech server on http://${HOST}:${PORT}  (model ${path.basename(MODEL)}, language ${LANG})`));
}
module.exports = { server, transcribe };
