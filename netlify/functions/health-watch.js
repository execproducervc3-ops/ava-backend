// Scheduled every 15 minutes (netlify.toml): reads AVA's health log (ava-health blobs: model failures, backup-model answers,
// timeouts, failed lookups, failed question checks, stale knowledge) and tells the watch bot's admins on Telegram when something
// crosses a threshold. The same alert is not repeated for 2 hours. Old log entries are cleared after 7 days.
const { getStore, connectLambda } = require('@netlify/blobs');
const H = require('./health-core');

exports.handler = async (event) => {
  try { connectLambda(event); } catch (e) {}
  try {
    const st = getStore(H.STORE), now = Date.now();
    // Once a week, note which knowledge areas are out of date (the alert below then tells Rohan).
    const weekAgo = now - 7 * 86400e3;
    const lastStale = (await st.get('stale_checked_at', { type: 'json' }).catch(() => null)) || 0;
    if (lastStale < weekAgo) {
      for (const a of require('./freshness-core').stale(now)) await H.record(st, 'stale', { area: `${a.label}: ${a.reason}` }, now);
      await st.setJSON('stale_checked_at', now);
    }
    const events = await H.recent(st, now - 8 * 86400e3, now);
    const state = (await st.get('alerted', { type: 'json' }).catch(() => null)) || {};
    const alerts = H.decide(events, state, now);
    const token = process.env.WATCH_BOT_TOKEN;
    let sent = 0;
    if (alerts.length && token) {
      const W = require('./watch-core'), ws = W.blobStore(getStore), tg = W.telegram(token);
      const admins = (await Promise.all((await ws.list('user/')).map(async k => ({ id: k.slice(5), u: await ws.get(k) })))).filter(x => x.u && x.u.role === 'admin');
      for (const a of alerts) {
        for (const { id } of admins) { const r = await tg.send(id, W.esc(a.text)); if (r && r.ok) sent++; }
        state[a.key] = now;
      }
      await st.setJSON('alerted', state);
    } else if (alerts.length) console.log('health-watch: alerts but no WATCH_BOT_TOKEN:', alerts.map(a => a.text).join(' | '));
    const pruned = await H.prune(st, now);
    console.log(`health-watch: ${events.length} events, ${alerts.length} alerts, ${sent} messages, ${pruned} pruned`);
    return { statusCode: 200, body: JSON.stringify({ events: events.length, alerts: alerts.map(a => a.key), sent }) };
  } catch (e) { console.log('health-watch error', e.message); return { statusCode: 500, body: e.message }; }
};
