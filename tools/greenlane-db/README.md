# Green Lane entries database

Entries and batches can live in Postgres (Supabase project **Green Lane**, `sphndegfspbpxilgqbtx`, us-east-1) as well as,
or instead of, Netlify Blobs. Document images, memory, rates, codes, trial and auth records stay in Blobs.

- `schema.sql` — the tables (`gl_entry`, `gl_batch`), indexes, and row-level security (public API keys get nothing).
- `netlify/functions/greenlane-db.js` — wraps each company's store; routes entries/batches by the current mode.
- `tests/db.js` — the real handler against a real Postgres (PGlite): every mode gives the same answers.
  `DB_WIRE=1 node tests/db.js` runs the same checks through the real `postgres` driver over TCP.
- `tests/run-in-pg.js <test> [args]` — runs any handler-level test (e.g. `tests/fuzz-batch.js`) in Postgres mode.

## Modes (set from the Monitor, owner only; picked up within 15 seconds, no redeploy)

| Mode | Writes | Reads |
|---|---|---|
| `blobs` | Blobs | Blobs — the default, and forced while `GL_DATABASE_URL` is unset |
| `dual` | Blobs + Postgres | Blobs |
| `pg` | Blobs + Postgres | Postgres |

A Postgres row is only ever replaced by one at least as new (`updated`), so copying across can never undo a live save.
Blobs keeps every save in all modes, so going back to `blobs` is instant and loses nothing.

## Cutover

1. Supabase → Green Lane → Connect → **Transaction pooler** connection string (port 6543); put your database password in it.
2. Netlify → environment variables → `GL_DATABASE_URL` = that string (secret; Functions scope). Redeploy.
3. Monitor → Entries database: **Write both, read Blobs**.
4. **Copy everything to Postgres** (runs in slices; safe to run again).
5. **Check both sides agree** — must come back clean.
6. **Write both, read Postgres**. Watch for a few days.
7. Later (a code change): stop writing entries/batches to Blobs.

Rollback at any step: **Blobs only**.
