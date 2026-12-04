// Scheduled every 5 minutes (netlify.toml): is SVG Customs' ASYCUDA World reachable?
// Reads the public client file from customs.gov.vc and knocks once on the ASYCUDA port (no sign-in, nothing sent).
// Three misses in a row = down: Telegram alert to the watch bot's admins; "back" when it answers again.
const { getStore, connectLambda } = require('@netlify/blobs');
const gl = require('./greenlane-core');
const AW = require('./greenlane-asycuda');

exports.handler = async (event) => {
  try { connectLambda(event); } catch (e) {}
  const st = gl.store(getStore);
  const notify = async (ev) => {
    const token = process.env.WATCH_BOT_TOKEN; if (!token) return;
    try {
      const W = require('./watch-core'), ws = W.blobStore(getStore), tg = W.telegram(token);
      const admins = (await Promise.all((await ws.list('user/')).map(async k => ({ id: k.slice(5), u: await ws.get(k) })))).filter(x => x.u && x.u.role === 'admin');
      for (const { id } of admins) await tg.send(id, AW.alertText(ev));
    } catch (e) { console.log('asycuda telegram', e.message); }
  };
  try {
    const r = await AW.run(st, { notify });
    console.log('asycuda', r.state.status, JSON.stringify(r.check));
    return { statusCode: 200, body: JSON.stringify({ status: r.state.status, events: r.events.map(e => e.type) }) };
  } catch (e) { console.log('asycuda watch error', e.message); return { statusCode: 500, body: e.message }; }
};
