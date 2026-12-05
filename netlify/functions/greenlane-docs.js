// Green Lane: an entry's documents (invoice photos, PDFs, spreadsheets) kept online with the entry, so a broker can
// reopen it weeks later with its paperwork in the side panel. Private to the company: everything goes through the
// company's own scoped store (org/<org>/...), and only for an entry that company has.
//   docs/<entry>/m/<hash>  small: { hash, name, mediaType, bytes, order, group, at }
//   docs/<entry>/d/<hash>  the file itself, base64 (photos are already shrunk to 1800 px JPEG in the page)
// A document is named by the SHA-256 of its contents, so saving an entry again never uploads the same file twice.
// Documents go when their entry goes (deleteEntry, batchDelete, Reset entry). No automatic expiry yet: the
// retention period is still to be decided.
const MAX_DATA = 5.8e6;      // base64 characters: a 4.2 MB PDF, the largest file Green Lane takes
const MAX_DOCS = 60;         // per entry
const cleanId = v => String(v || '').replace(/[^a-z0-9]/gi, '');
const cleanHash = v => (/^[a-f0-9]{64}$/.test(String(v || '')) ? String(v) : '');
const cleanGroup = v => String(v || '').replace(/[^a-z0-9]/gi, '').slice(0, 40) || undefined;

async function entryOf(os, id) { const e = id && await os.get('entries/' + id); return e || null; }

async function list(os, entry) {
  const id = cleanId(entry); if (!id) return { docs: [] };
  const keys = await os.list(`docs/${id}/m/`);
  const docs = (await Promise.all(keys.map(k => os.get(k)))).filter(Boolean);
  docs.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.at).localeCompare(String(b.at)));
  return { docs };
}

async function put(os, b, now = new Date().toISOString()) {
  const id = cleanId(b.entry), hash = cleanHash(b.hash), data = String(b.data || '');
  if (!id || !hash) return { status: 400, error: 'Missing entry or document' };
  if (!data || data.length > MAX_DATA) return { status: 400, error: 'That document is too large to keep online (over 4 MB).' };
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(data)) return { status: 400, error: 'Not a document' };
  if (!await entryOf(os, id)) return { status: 404, error: 'Entry not found. Save the entry first.' };
  const have = await os.list(`docs/${id}/m/`);
  if (!have.includes(`docs/${id}/m/${hash}`) && have.length >= MAX_DOCS) return { status: 400, error: `An entry can keep up to ${MAX_DOCS} documents online.` };
  const meta = { hash, name: String(b.name || 'Document').slice(0, 120), mediaType: String(b.mediaType || 'application/octet-stream').slice(0, 100),
    bytes: Math.round(data.replace(/[\r\n=]/g, '').length * 3 / 4), order: Number.isFinite(+b.order) ? +b.order : have.length, group: cleanGroup(b.group), at: now };
  await os.set(`docs/${id}/d/${hash}`, data);   // the file first, so a listed document can always be opened
  await os.set(`docs/${id}/m/${hash}`, meta);
  return { ok: true, doc: meta };
}

async function get(os, entry, hash) {
  const id = cleanId(entry), h = cleanHash(hash); if (!id || !h) return { status: 400, error: 'Missing entry or document' };
  const [meta, data] = await Promise.all([os.get(`docs/${id}/m/${h}`), os.get(`docs/${id}/d/${h}`)]);
  if (!meta || !data) return { status: 404, error: 'Document not found' };
  return { ...meta, data };
}

// one document by its hash, or every document that came from one dropped group (a batch drop taken back out)
async function del(os, b) {
  const id = cleanId(b.entry); if (!id) return { status: 400, error: 'Missing entry' };
  const h = cleanHash(b.hash), g = cleanGroup(b.group); let n = 0;
  const hashes = h ? [h] : g ? (await list(os, id)).docs.filter(d => d.group === g).map(d => d.hash) : [];
  for (const x of hashes) { await os.del(`docs/${id}/m/${x}`); await os.del(`docs/${id}/d/${x}`); n++; }
  return { ok: true, removed: n };
}

// everything kept for an entry (the entry is being deleted)
async function delAll(os, entry) {
  const id = cleanId(entry); if (!id) return 0;
  const keys = await os.list(`docs/${id}/`);
  for (const k of keys) await os.del(k);
  return keys.filter(k => k.includes('/m/')).length;
}

module.exports = { list, put, get, del, delAll, MAX_DATA, MAX_DOCS };
