// Review API for agent drafts. Agents only write to agent_drafts; nothing
// reaches live tables except through "approve" here, which needs the admin password.
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const core = require('./agent-core');
const newsFacts = require('./news-facts.js');
const phones = require('./agent-phones-core.js');
const { tidy, askHaiku, paragraphOk } = require('./brain-drafts.js');
const { consolidate, joined } = require('./brain-consolidate.js');   // strips markdown and stray symbols from what goes into AVA's knowledge
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (statusCode, obj) => ({ statusCode, headers: CORS, body: JSON.stringify(obj) });

async function checkAuth(pw){
  const { data } = await supabase.from('admin_auth').select('password_hash').eq('id', 1).maybeSingle();
  const hash = data ? data.password_hash : null;
  return !!(hash && pw && await bcrypt.compare(pw, hash));
}

// One handbook article, as the deep-dive table needs it: a known category, a url-safe slug, a title and 200 to 20000 characters of plain text.
function deepDiveProblem(d){
  if (!d || typeof d !== 'object') return 'Not a draft.';
  if (!core.REFERENCE_CATEGORIES.includes(d.category)) return `Unknown category "${d.category}".`;
  if (!/^[a-z0-9-]{1,100}$/.test(String(d.slug || ''))) return 'The slug must be lowercase letters, numbers and hyphens.';
  if (!String(d.title || '').trim() || String(d.title).length > 200) return 'A title of up to 200 characters is needed.';
  const n = String(d.body || '').trim().length;
  if (n < 200 || n > 20000) return 'The text must be between 200 and 20000 characters.';
  if (/https?:\/\//i.test(String(d.body))) return 'The text contains a link; AVA\'s knowledge texts carry none.';
  return null;
}

async function resolveGap(text){
  if(text) await supabase.from('unanswered_queries').update({ resolved: true }).ilike('query_text', text);
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  const pw = (event.headers || {})['x-admin-secret'] || (event.headers || {})['X-Admin-Secret'];
  if (!(await checkAuth(pw))) return json(401, { error: 'Unauthorized' });

  try {
    const params = event.queryStringParameters || {};
    const action = params.action;

    // Connect local AVA: a new key for the Mac (shown once); only its hash is kept, in a hidden row.
    if (event.httpMethod === 'POST' && action === 'brain_key') {
      const key = require('crypto').randomBytes(24).toString('base64url');
      const hash = require('crypto').createHash('sha256').update(key).digest('hex');
      const { error } = await supabase.from('agent_drafts').upsert({ agent: 'local_ava', kind: 'finding', subject: '__key__', payload: { hash, made_at: new Date().toISOString() }, status: 'rejected' }, { onConflict: 'agent,subject' });
      if (error) throw error;
      return json(200, { ok: true, key });
    }

    // Import knowledge (stored under the agent name gap_research, one of the names agent_drafts accepts; payload.origin says 'handbook'): the deep-dive drafts (a JSON file) go in as pending drafts. Nothing is published
    // until each one is approved in Agent drafts; a draft already approved or rejected is never re-added.
    if (event.httpMethod === 'POST' && action === 'import_deep_dives') {
      const body = JSON.parse(event.body || '{}');
      const list = Array.isArray(body.drafts) ? body.drafts.slice(0, 200) : null;
      if (!list || !list.length) return json(400, { error: 'No drafts found in that file.' });
      const replacePublished = body.replace_published === true;
      const out = { added: 0, updated: 0, replaced: 0, skipped: [] };
      for (const d of list) {
        const check = deepDiveProblem(d);
        const slug = String((d && d.slug) || '').trim();
        if (check) { out.skipped.push({ slug: slug || '(no slug)', why: check }); continue; }
        const subject = `deep_dive:${slug}`;
        const payload = { type: 'deep_dive', origin: 'handbook', category: d.category, slug, title: String(d.title).trim(),
          body: String(d.body).replace(/\r/g, '').trim(), review_note: String(d.review_note || '').slice(0, 600), sources: [] };
        if (replacePublished) {
          // Opt-in: an article that is already published gets its text replaced (the way to push a correction or an added paragraph).
          const { data: pub } = await supabase.from('knowledge_deep_dives').select('slug').eq('slug', slug).maybeSingle();
          if (pub) {
            const { error: uErr } = await supabase.from('knowledge_deep_dives').update({ category: d.category, title: payload.title, body: payload.body, last_verified_at: new Date().toISOString(), review_status: 'published' }).eq('slug', slug);
            if (uErr) out.skipped.push({ slug, why: uErr.message }); else out.replaced++;
            continue;
          }
        }
        const { data: prior, error: pErr } = await supabase.from('agent_drafts').select('id, status').eq('agent', 'gap_research').eq('subject', subject).maybeSingle();
        if (pErr) throw pErr;
        if (prior && prior.status !== 'pending') { out.skipped.push({ slug, why: `already ${prior.status}` }); continue; }
        const { data: live } = await supabase.from('knowledge_deep_dives').select('slug').eq('slug', slug).maybeSingle();
        if (live) { out.skipped.push({ slug, why: 'already in AVA\'s knowledge' }); continue; }
        const { error } = prior
          ? await supabase.from('agent_drafts').update({ payload }).eq('id', prior.id)
          : await supabase.from('agent_drafts').insert({ agent: 'gap_research', kind: 'finding', subject, payload, status: 'pending' });
        if (error) { out.skipped.push({ slug, why: error.message }); continue; }
        if (prior) out.updated++; else out.added++;
      }
      return json(200, { ok: true, ...out });
    }

    if (event.httpMethod === 'GET' && action === 'list') {
      const status = ['pending', 'approved', 'rejected'].includes(params.status) ? params.status : 'pending';
      const { data, error } = await supabase.from('agent_drafts').select('*')
        .eq('status', status).not('subject', 'in', '("__run_lock__","__news_cursor__","__ckg_cursor__","__key__","__phones_lock__","__phones_cursor__")')
        .not('subject', 'like', 'asked:%').not('subject', 'like', 'wanted:%').order('created_at', { ascending: false }).limit(200);
      if (error) throw error;
      return json(200, { drafts: (data || []).filter((d) => !(d.payload && d.payload.merged_into)), categories: { poi: core.POI_CATEGORIES, reference: core.REFERENCE_CATEGORIES, news: newsFacts.CATEGORIES }, islands: core.ISLANDS });
    }

    if (event.httpMethod === 'POST' && ['approve', 'reject', 'run', 'drop_item'].includes(action)) {
      const body = JSON.parse(event.body || '{}');

      if (action === 'run') {
        if (body.agent === 'data_quality') {
          return json(200, { ok: true, summary: await core.runDataQuality() });
        }
        if (body.agent === 'gap_research') {
          const waitMins = await core.gapResearchLocked();
          if (waitMins) return json(200, { ok: true, message: `Gap research already ran recently. It can run again in about ${waitMins} minutes. (This limit stops runaway API costs.)` });
          await core.triggerBackground('agent-gap-research-background');
          return json(200, { ok: true, message: 'Gap research started. New drafts appear here in a few minutes.' });
        }
        if (body.agent === 'phone_numbers') {
          const waitMins = await phones.lockedMinutes(supabase);
          if (waitMins) return json(200, { ok: true, message: `The phone-number agent already ran recently. It can run again in about ${waitMins} minutes. (This limit stops runaway API costs.)` });
          await core.triggerBackground('agent-phone-numbers-background');
          return json(200, { ok: true, message: 'The phone-number agent started. Any numbers it finds appear here as drafts in a few minutes.' });
        }
        if (body.agent === 'merge_finds') {
          await core.triggerBackground('agent-consolidate-background');
          return json(200, { ok: true, message: "Merging started. Pending finds that share a topic are being folded into one draft each; refresh the list in a minute." });
        }
        return json(400, { error: 'Unknown agent' });
      }

      const { data: draft, error: gErr } = await supabase.from('agent_drafts').select('*').eq('id', body.id).maybeSingle();
      if (gErr) throw gErr;
      if (!draft) return json(404, { error: 'Draft not found' });
      if (draft.status !== 'pending') return json(409, { error: `Draft already ${draft.status}` });
      const payload = draft.payload || {};
      const now = new Date().toISOString();

      // a merged draft: take one find out (it was wrong). With two or more left the paragraph is written again from them; with one left it is that find as it came.
      if (action === 'drop_item') {
        const items = Array.isArray(payload.items) ? payload.items : [];
        const at = Number(body.index);
        if (!Number.isInteger(at) || at < 0 || at >= items.length) return json(400, { error: 'That find is not in this draft.' });
        const left = items.filter((_, i) => i !== at);
        if (!left.length) { await supabase.from('agent_drafts').update({ status: 'rejected', reviewed_at: now }).eq('id', draft.id); return json(200, { ok: true, remaining: 0 }); }
        const next = { ...payload, sources: [...new Set(left.map(i => i.source))] };
        next.one_source = next.sources.length < 2;
        if (left.length === 1) { next.items = undefined; next.fact = left[0].fact; next.quote = left[0].quote; next.article_title = left[0].title; }
        else {
          const gs = await consolidate(left.map(i => ({ category: payload.category, subject: draft.subject, fact: i.fact, quote: i.quote, url: i.source, title: i.title })), askHaiku, paragraphOk);
          next.items = left; next.article_title = `${left.length} finds on one topic`;
          next.fact = gs.length === 1 && gs[0].items.length === left.length ? gs[0].paragraph : joined(left.map(i => ({ fact: i.fact })));
        }
        const { error } = await supabase.from('agent_drafts').update({ payload: next }).eq('id', draft.id);
        if (error) throw error;
        return json(200, { ok: true, remaining: left.length });
      }

      if (action === 'reject') {
        if (body.dismiss_gap) await resolveGap(payload.resolve_gap_text || draft.subject);
        await supabase.from('agent_drafts').update({ status: 'rejected', reviewed_at: now }).eq('id', draft.id);
        return json(200, { ok: true });
      }

      // approve
      let published = 0;
      if (draft.kind === 'poi') {
        // Reviewer may have edited the places; validate again on the server.
        const places = Array.isArray(body.places) ? body.places : payload.places || [];
        const keep = body.include_only ? places.filter((_, i) => body.include_only.includes(i)) : places;
        if (!keep.length) return json(400, { error: 'No places selected' });
        for (const p of keep) {
          const island = core.islandOf(p.island);
          const name = String(p.name || '').trim();
          const description = String(p.description || '').trim();
          if (!name || !island || !core.POI_CATEGORIES.includes(p.category) || description.length < 40) {
            return json(400, { error: `Invalid place "${name || '(no name)'}": needs name, valid island and category, and a description of at least 40 characters.` });
          }
        }
        for (const p of keep) {
          const island = core.islandOf(p.island);
          const name = String(p.name).trim();
          const row = {
            name, category: p.category, island, description: String(p.description).trim(),
            source_url: core.cleanSources(p.sources)[0] || null, last_verified_at: now, active: true,
          };
          const { data: existing } = await supabase.from('points_of_interest').select('id').ilike('name', name).eq('island', island).maybeSingle();
          const { error } = existing
            ? await supabase.from('points_of_interest').update(row).eq('id', existing.id)
            : await supabase.from('points_of_interest').insert(row);
          if (error) throw error;
          published++;
        }
        await resolveGap(draft.subject);
      } else if (draft.kind === 'reference') {
        const category = body.category || payload.category;
        const title = String(body.title || payload.title || '').trim();
        const summary = String(body.summary || payload.summary || '').trim();
        if (!core.REFERENCE_CATEGORIES.includes(category) || !title || !summary) return json(400, { error: 'Valid category, title and summary are required' });
        // Never overwrite an existing active overview.
        const { data: exists } = await supabase.from('reference_knowledge').select('category, active').eq('category', category).maybeSingle();
        if (exists && exists.active !== false) return json(409, { error: `A "${category}" overview already exists; approving would replace it. Reject this draft or write a deep dive instead.` });
        const source = core.cleanSources(payload.sources)[0] || null;
        const { error } = await supabase.from('reference_knowledge')
          .upsert({ category, title, summary, source_url: source, last_verified_at: now, active: true }, { onConflict: 'category' });
        if (error) throw error;
        published = 1;
        await resolveGap(draft.subject);
      } else if (draft.kind === 'finding' && payload.type === 'deep_dive') {
        // a handbook article: becomes a published deep-dive; your edits to the category, title and text are used
        const rec = { category: body.category || payload.category, slug: payload.slug, title: body.title != null ? body.title : payload.title, body: body.body != null ? body.body : payload.body };
        const problem = deepDiveProblem(rec);
        if (problem) return json(400, { error: problem });
        const { data: exists } = await supabase.from('knowledge_deep_dives').select('slug').eq('slug', rec.slug).maybeSingle();
        if (exists) return json(409, { error: `A deep-dive called "${rec.slug}" already exists in AVA's knowledge. Reject this draft.` });
        const { error } = await supabase.from('knowledge_deep_dives')
          .insert({ category: rec.category, slug: rec.slug, title: String(rec.title).trim(), body: String(rec.body).replace(/\r/g, '').trim(), source_url: null, last_verified_at: now, review_status: 'published' });
        if (error) throw error;
        published = 1;
      } else if (draft.kind === 'finding' && payload.type === 'phone_number') {
        // a public office's number: added (or changed) in the Phone numbers table, as "To check"; your edits on the card are used
        const r = await phones.publishPhoneNumber(supabase, payload, body.edits);
        if (r.error) return json(r.status || 400, { error: r.error });
        published = r.published;
        if (payload.resolve_gap_text) await resolveGap(payload.resolve_gap_text);
      } else if (draft.kind === 'finding' && payload.type === 'news_fact') {
        // a lasting fact from the news: becomes a dated entry in "News updates: <category>", which AVA searches
        await newsFacts.publishNewsFact({ ...payload, subject: draft.subject }, { category: body.category, fact: tidy(body.fact != null ? body.fact : payload.fact), subject: tidy(body.subject != null ? body.subject : draft.subject), confirmed: !!body.confirmed });
        published = 1;
      } else {
        // finding: acknowledge only; no data changes
        await resolveGap(payload.resolve_gap_text);
      }

      await supabase.from('agent_drafts').update({ status: 'approved', reviewed_at: now }).eq('id', draft.id);
      return json(200, { ok: true, published });
    }

    return json(400, { error: 'Unknown action' });
  } catch (err) {
    console.error('admin-agent error:', err);
    return json(500, { error: err.message });
  }
};
