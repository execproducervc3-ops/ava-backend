// ava-core.js — the shared, reusable business logic behind AVA's tools.
// Extracted from ava-chat.js specifically so mcp-server.mjs can import it
// directly, rather than importing ava-chat.js as a whole (a full Netlify
// function file with its own HTTP handler), which caused real, confirmed
// esbuild bundling failures — the exact class of bug this separation
// exists to avoid. Both ava-chat.js (the conversational tool-use loop) and
// mcp-server.mjs (the MCP server) import from this same file, so there is
// genuinely one implementation, not two copies that could drift apart.

const { createClient } = require('@supabase/supabase-js');
const crypto = require('crypto');
const { isOut } = require('./stock-switch');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

// One-way hash for anonymous product-interest tracking — the raw device ID
// is never stored anywhere, only this hash, which cannot be reversed back
// to the original value.
function hashDeviceId(deviceId){
  if(!deviceId) return null;
  return crypto.createHash('sha256').update('ava-interest-salt:' + deviceId).digest('hex');
}

// Small, self-contained — deliberately NOT importing telegram-webhook.js's
// sendMessage. Requiring a whole other Netlify function file as a
// dependency is exactly the pattern that caused the real, confirmed
// esbuild bundling failures earlier tonight. A tiny duplicate here is the
// safe, proven fix for that class of problem.
async function sendTelegramLead(chatId, text){
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if(!token) return false;
  try{
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
    return res.ok;
  } catch(err){
    console.error('sendTelegramLead error:', err);
    return false;
  }
}

// Facilitates a customer lead to a paid-tier business — deliberately NOT a
// booking or reservation. No availability check, no payment, no confirmed
// status. AVA makes the introduction; the business owns everything after
// that, the same as an informal phone inquiry would today.
async function requestFromBusiness(listingId, offerId, requesterName, requesterContact, details){
  details = String(details == null ? '' : details).slice(0, 800);
  requesterName = requesterName ? String(requesterName).slice(0, 80) : requesterName;
  requesterContact = String(requesterContact == null ? '' : requesterContact).slice(0, 80);
  try{
    const { data: listing } = await supabase.from('directory_listings').select('id, name, subscription_tier, phone').eq('id', listingId).maybeSingle();
    if(!listing){
      return { ok: false, note: "Couldn't find that business." };
    }
    if(listing.subscription_tier !== 'paid'){
      return { ok: false, note: `Request routing isn't available for ${listing.name} yet — but here's their contact info if you'd like to reach out directly: ${listing.phone || 'not on file'}.` };
    }

    const { data: profile } = await supabase.from('retailer_profile').select('telegram_user_id').eq('directory_listing_id', listingId).maybeSingle();

    const { data: request } = await supabase.from('booking_requests').insert({
      listing_id: listingId,
      offer_id: offerId || null,
      requester_name: requesterName || null,
      requester_contact: requesterContact,
      details,
      status: profile ? 'sent_to_business' : 'no_channel_available',
    }).select().maybeSingle();

    if(!profile || !profile.telegram_user_id){
      return { ok: true, routed: false, note: `${listing.name} isn't reachable through AVA directly yet — here's their contact info: ${listing.phone || 'not on file'}.` };
    }

    const isOrder = /^ORDER:/.test(details);
    const leadMessage = isOrder
      ? `New ORDER request via AVA!\n\n${details.replace(/^ORDER:\s*/, '')}\n\nFrom: ${requesterName || 'A customer'}\nContact: ${requesterContact}\n\nAVA does not take payment. Please contact the customer to confirm the order and the price.`
      : `New customer lead via AVA!\n\n${details}\n\nFrom: ${requesterName || 'A customer'}\nContact: ${requesterContact}`;
    const sent = await sendTelegramLead(profile.telegram_user_id, leadMessage);

    if(!sent){
      await supabase.from('booking_requests').update({ status: 'no_channel_available' }).eq('id', request.id);
      return { ok: true, routed: false, note: `Couldn't reach ${listing.name} directly right now — here's their contact info: ${listing.phone || 'not on file'}.` };
    }

    return { ok: true, routed: true, note: isOrder ? `Your order has been sent to ${listing.name}. They will contact you to confirm it and the price. No payment is taken through AVA.` : `Passed your request straight to ${listing.name} — they'll follow up with you directly.` };
  } catch(err){
    console.error('requestFromBusiness error:', err);
    return { ok: false, note: 'Something went wrong sending that request.' };
  }
}

function buildDeepLink(service_type, params){
  params = params || {};
  if(service_type === 'flights'){
    const q = encodeURIComponent(`Flights from ${params.origin||''} to ${params.destination||'Argyle International Airport'}${params.date ? ' on ' + params.date : ''}`.trim());
    return { url: `https://www.google.com/travel/flights?q=${q}`, name: 'Search on Google Flights', label: 'Flights' };
  }
  if(service_type === 'hotels'){
    const ss = encodeURIComponent(params.location || 'Saint Vincent and the Grenadines');
    let url = `https://www.booking.com/searchresults.html?ss=${ss}`;
    if(params.checkin) url += `&checkin=${encodeURIComponent(params.checkin)}`;
    if(params.checkout) url += `&checkout=${encodeURIComponent(params.checkout)}`;
    return { url, name: 'Search on Booking.com', label: 'Hotels' };
  }
  if(service_type === 'cars'){
    const loc = encodeURIComponent(params.location || 'Saint Vincent and the Grenadines');
    return { url: `https://www.rentalcars.com/search-results?location=${loc}`, name: 'Search on Rentalcars', label: 'Car rental' };
  }
  if(service_type === 'events'){
    const loc = encodeURIComponent(params.location || 'Saint Vincent and the Grenadines');
    const q = encodeURIComponent(params.query || '');
    return { url: `https://www.eventbrite.com/d/${loc}/${q}/`, name: 'Browse on Eventbrite', label: 'Events' };
  }
  if(service_type === 'customs_general'){
    return { url: 'https://customs.gov.vc/general-calculator.php', name: 'Official SVG Customs Duty Calculator', label: 'Customs duty' };
  }
  if(service_type === 'customs_vehicle'){
    return { url: 'https://customs.gov.vc/vehicle-calculator', name: 'Official SVG Vehicle Import Duty Calculator', label: 'Vehicle import duty' };
  }
  if(service_type === 'voter_registration'){
    // Real, confirmed filenames from the Electoral Office's own voters-list
    // page — not guessed. Each constituency's alphabetical voters list is a
    // separate static PDF, not a live search.
    const CONSTITUENCY_PDF = {
      'central kingstown': 'ckalpha', 'central leeward': 'clalpha', 'east kingstown': 'ekalpha',
      'east st george': 'egalpha', 'east st. george': 'egalpha', 'marriaqua': 'mqalpha',
      'north central windward': 'ncalpha', 'north leeward': 'nlalpha', 'north windward': 'nwalpha',
      'northern grenadines': 'ngalpha', 'south central windward': 'scalpha', 'south leeward': 'slalpha',
      'south windward': 'swalpha', 'southern grenadines': 'sgalpha', 'west kingstown': 'wkalpha',
      'west st george': 'wgalpha', 'west st. george': 'wgalpha',
    };
    const key = (params.location || '').trim().toLowerCase();
    const prefix = CONSTITUENCY_PDF[key];
    if(prefix){
      return {
        url: `https://electoral.gov.vc/electoral/images/PDF/voters_list/2025/final_voters_list_Nov_2025/${prefix}.pdf`,
        name: `${params.location} Voters List (PDF)`,
        label: 'Voter registration',
      };
    }
    // No matching constituency given — link to the page listing all 15 so the person can pick theirs
    return { url: 'https://electoral.gov.vc/electoral/index.php/voters-list', name: 'SVG Voters List by Constituency', label: 'Voter registration' };
  }
  return null;
}

// Logs a real coverage gap — a specific ask that AVA's structured data couldn't
// satisfy. This is deliberately fire-and-forget: a logging failure must never
// break the actual user-facing answer.
async function logUnansweredQuery(queryText, categoryGuess){
  try{
    await supabase.from('unanswered_queries').insert({
      query_text: queryText,
      category_guess: categoryGuess,
    });
  } catch(err){
    console.error('logUnansweredQuery failed (non-fatal):', err.message);
  }
}

async function logProductInterest(searchTerm, deviceId){
  try{
    const hash = hashDeviceId(deviceId);
    if(!hash) return; // no device id on this request — skip rather than log an untraceable entry
    const { data: matches } = await supabase
      .from('canonical_products')
      .select('id')
      .ilike('name', `%${searchTerm}%`)
      .limit(1);
    const canonicalProductId = matches && matches.length ? matches[0].id : null;
    await supabase.from('product_interest_log').insert({
      canonical_product_id: canonicalProductId,
      search_term: searchTerm,
      device_id_hash: hash,
    });
  } catch(err){
    console.error('logProductInterest failed (non-fatal):', err.message);
  }
}

async function queryRetailPriceDB(productName){
  if(!productName || !productName.trim()) return { results: [], note: 'No product name given.' };
  try{
    const { data: products, error: prodErr } = await supabase
      .from('canonical_products')
      .select('id, name')
      .ilike('name', `%${productName.trim()}%`);
    if(prodErr) throw prodErr;
    // "rum" should find "Wray & Nephew Rum", not "Drummond Split Peas" or "Chicken Drumsticks": keep names where
    // every word of the search starts a word. If that leaves nothing, fall back to the looser match.
    const words = productName.trim().toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 1);
    const esc = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const whole = (products || []).filter(p => words.every(w => new RegExp(`(^|[^a-z0-9])${esc(w)}`, 'i').test(p.name || '')));
    const matched = whole.length ? whole : (products || []);
    if(!matched.length){
      await logUnansweredQuery(productName.trim(), 'retail_price');
      return { results: [], note: "No matching product found in AVA's price list yet." };
    }
    const productIds = matched.map(p => p.id);

    // Looked up in chunks: with a full supermarket catalogue, a word like "rice" can match
    // hundreds of products, and one request listing them all would be too long.
    let offers = [];
    for(let i = 0; i < productIds.length; i += 150){
      const { data: part, error: offerErr } = await supabase
        .from('retail_offers')
        .select('id, item_name, price, unit, standard_unit_type, price_per_standard_unit, photo_url, listing_id, created_at, tags')
        .in('canonical_product_id', productIds.slice(i, i + 150))
        .in('review_status', ['auto_published', 'approved']);
      if(offerErr) throw offerErr;
      offers.push(...(part || []));
    }
    // Out of stock (switched off by the shop, its website or the admin): hidden, not deleted.
    const anyOut = offers.some(isOut);
    offers = offers.filter(o => !isOut(o));
    const ppu = o => (o.price_per_standard_unit == null ? Infinity : Number(o.price_per_standard_unit));
    offers.sort((a, b) => (ppu(a) - ppu(b)) || (Number(a.price) - Number(b.price)));
    if(!offers || !offers.length){
      if(anyOut) return { results: [], note: 'The shops that list this product have it marked out of stock right now.' };
      await logUnansweredQuery(productName.trim(), 'retail_price');
      return { results: [], note: 'That product exists in the database but no retailer currently has an offer for it.' };
    }

    const listingIds = [...new Set(offers.map(o => o.listing_id))];
    const { data: listings, error: listErr } = await supabase
      .from('directory_listings')
      .select('id, name, island, parish, address, phone, subscribed_until')
      .in('id', listingIds);
    if(listErr) throw listErr;
    // Only subscribed retailers appear. A lapsed subscription hides the prices
    // (they are kept, not deleted) until it is renewed.
    const today = svgTodayCore();
    const listingMap = Object.fromEntries((listings || []).filter(l => l.subscribed_until && l.subscribed_until >= today).map(l => [l.id, l]));
    const visibleOffers = offers.filter(o => listingMap[o.listing_id]);
    if(!visibleOffers.length){
      return { results: [], note: 'No subscribed retailer currently lists that product.' };
    }

    // Recent price changes (price_changes; skipped quietly if that table isn't there yet).
    const prev = new Map();
    try {
      const pids = [...new Set(visibleOffers.map(o => o.canonical_product_id).filter(Boolean))].slice(0, 150);
      if (pids.length) {
        const since = new Date(Date.now() - 90 * 86400e3).toISOString().slice(0, 10);
        const { data: ch } = await supabase.from('price_changes').select('listing_id, canonical_product_id, old_price, new_price, changed_on')
          .in('canonical_product_id', pids).gte('changed_on', since).order('changed_on', { ascending: false });
        for (const r of ch || []) { const k = r.listing_id + '|' + r.canonical_product_id; if (!prev.has(k)) prev.set(k, r); }
      }
    } catch (_) {}
    const results = visibleOffers.map(o => ({
      offer_id: o.id,
      listing_id: o.listing_id,
      retailer: (listingMap[o.listing_id] && listingMap[o.listing_id].name) || 'Unknown retailer',
      island: (listingMap[o.listing_id] && listingMap[o.listing_id].island) || null,
      parish: (listingMap[o.listing_id] && listingMap[o.listing_id].parish) || null,
      address: (listingMap[o.listing_id] && listingMap[o.listing_id].address) || null,
      phone: (listingMap[o.listing_id] && listingMap[o.listing_id].phone) || null,
      item_name: o.item_name,
      price: o.price,
      unit: o.unit,
      standard_unit_type: o.standard_unit_type,
      price_per_standard_unit: o.price_per_standard_unit,
      photo_url: o.photo_url,
      // Imported from the store's own website, not sent in by the store: say so when quoting it.
      source: (() => {
        const site = ((o.tags || []).find(t => t.startsWith('import:')) || '').slice(7);
        const seen = (((o.tags || []).find(t => t.startsWith('seen:')) || '').slice(5)) || String(o.created_at).slice(0, 10);
        return site ? `From the store's website (${site}), as of ${seen}` : null;
      })(),
      // Last price change in the past 90 days, so AVA can say whether it went up or down.
      previous_price: (() => { const r = prev.get(o.listing_id + '|' + o.canonical_product_id); return r && Math.abs(Number(r.new_price) - Number(o.price)) < 0.005 ? { was: Number(r.old_price), changed_on: r.changed_on } : null; })(),
    }));
    return { results };
  } catch(err){
    console.error('queryRetailPriceDB error:', err);
    return { results: [], note: 'Could not reach the price database right now.' };
  }
}

// For a real shopping list — several products in one request. Runs the
// same proven single-product lookup for each item in parallel, rather
// than requiring Claude to generate a separate tool call per item, which
// measurably added both generation and execution time to the request.
const svgTodayCore = () => new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10); // SVG is UTC-4, no daylight saving

async function queryMultipleRetailPrices(productNames){
  if(!Array.isArray(productNames) || !productNames.length){
    return { items: [] };
  }
  const results = await Promise.all(productNames.map(async (name) => {
    const data = await queryRetailPriceDB(name);
    return { product: name, results: data.results || [], note: (!data.results || !data.results.length) ? data.note : null };
  }));
  return { items: results };
}

// A news answer shows every article from the last NEWS_DAYS days, hand-published and feed alike, newest first.
// If that is fewer than NEWS_MIN (a quiet spell) it is topped up with the next newest; NEWS_MAX keeps the answer a sensible size.
const NEWS_DAYS = 3;
const NEWS_MIN = 10;
const NEWS_MAX = 30;

function mixNews(rows){
  const sorted = [...rows].sort((x, y) => new Date(y.published_at || 0) - new Date(x.published_at || 0));
  const cutoff = Date.now() - NEWS_DAYS * 86400000;
  const recent = sorted.filter(r => r.published_at && new Date(r.published_at).getTime() >= cutoff);
  const pick = recent.length >= NEWS_MIN ? recent.slice(0, NEWS_MAX) : sorted.slice(0, NEWS_MIN);
  return pick.map(({ source, ...rest }) => rest);
}

// Words that mean "Caribbean-wide news" rather than a local subject. A search containing one of them reads from the
// regional feeds; every other news search reads only local (SVG) news, so the two never mix.
const REGIONAL_WORDS = /\b(regional|region|caribbean|caricom|oecs|west indies|west indian|eastern caribbean)\b/gi;

async function queryNewsDB(topic){
  const t = (topic || '').trim().toLowerCase();
  const isRegional = new RegExp(REGIONAL_WORDS.source, 'i').test(t);
  // For a regional search, what is left after removing the "regional" words is the subject ("regional news" -> "news").
  const subject = isRegional ? t.replace(REGIONAL_WORDS, ' ').replace(/\s+/g, ' ').trim() : t;
  const BROWSE = ['', 'news', 'latest', 'latest news', 'all', 'everything', 'general', 'recent', 'local news', 'current events', "what's new", 'headlines', 'top stories', 'stories'];
  const isBrowseRequest = BROWSE.includes(subject);
  const COLS = 'topic, body, source_url, published_at, source';
  const { REGIONAL_TAGS } = require('./news-sources');
  const scopeLabel = isRegional ? 'regional (Caribbean)' : 'local';

  // Every query is limited to its own scope: regional searches read only the regional feeds, local ones exclude them
  // (a missing source counts as local).
  const scoped = (q) => isRegional
    ? q.in('source', REGIONAL_TAGS)
    : q.or(`source.is.null,source.not.in.(${REGIONAL_TAGS.join(',')})`);

  try{
    let data, error;
    let specificSearchFailed = false;
    const original = (isRegional ? subject : topic || '').trim();

    if(!isBrowseRequest){
      // This is the actual enforcement point for the human-review gate designed from the very first architecture
      // session: no matter what the query is, articles still sitting in draft/pending_review can never be returned.
      // Characters that have a meaning in the search syntax are removed so a comma or bracket cannot break it.
      const clean = original.replace(/[,()%*\\]/g, ' ').replace(/\s+/g, ' ').trim();
      ({ data, error } = await scoped(supabase
        .from('knowledge_articles')
        .select(COLS)
        .eq('review_status', 'published')
        .or(`topic.ilike.%${clean}%,body.ilike.%${clean}%`))
        .order('published_at', { ascending: false, nullsFirst: false })
        .limit(40));
      if(error) throw error;
      // Nothing for the exact phrase: try articles that contain every word of it (any order).
      const words = clean.split(' ').filter(w => w.length >= 3).slice(0, 5);
      if((!data || !data.length) && words.length > 1){
        let qy = scoped(supabase.from('knowledge_articles').select(COLS).eq('review_status', 'published'));
        for(const w of words) qy = qy.or(`topic.ilike.%${w}%,body.ilike.%${w}%`);
        ({ data, error } = await qy.order('published_at', { ascending: false, nullsFirst: false }).limit(40));
        if(error) throw error;
      }
      if(!data || !data.length) specificSearchFailed = true;
    }

    // Fall back to "most recent published" ONLY for a genuine browse-style ask ("what's the latest news"), where
    // showing recent general news is literally what was requested. A specific, named-topic search that came up
    // empty must NOT fall back to this — silently substituting unrelated recent articles (a real, confirmed
    // production bug) is actively misleading, not a graceful degrade. An honest "nothing found" is correct.
    if(isBrowseRequest){
      ({ data, error } = await scoped(supabase
        .from('knowledge_articles')
        .select(COLS)
        .eq('review_status', 'published'))
        .order('published_at', { ascending: false, nullsFirst: false })
        .limit(60));
      if(error) throw error;
    }

    if(specificSearchFailed) await logUnansweredQuery(original, 'news');

    if(specificSearchFailed) return { results: [], note: `No published ${scopeLabel} news articles found on "${original}" specifically.` };
    if(!data || !data.length) return { results: [], note: `No published ${scopeLabel} articles available yet.` };
    return { results: mixNews(data), scope: isRegional ? 'regional' : 'local' };
  } catch(err){
    console.error('queryNewsDB error:', err);
    return { results: [], note: 'Could not reach the news database right now.' };
  }
}

const WB_COUNTRY_CODE = 'VCT'; // World Bank's ISO code for Saint Vincent and the Grenadines
const WB_INDICATOR_MAP = {
  'gdp': { code: 'NY.GDP.MKTP.CD', label: 'GDP (current US$)' },
  'gdp growth': { code: 'NY.GDP.MKTP.KD.ZG', label: 'GDP growth (annual %)' },
  'inflation': { code: 'FP.CPI.TOTL.ZG', label: 'Inflation, consumer prices (annual %)' },
  'unemployment': { code: 'SL.UEM.TOTL.ZS', label: 'Unemployment (% of total labor force)' },
  'population': { code: 'SP.POP.TOTL', label: 'Population, total' },
  'remittances': { code: 'BX.TRF.PWKR.DT.GD.ZS', label: 'Personal remittances received (% of GDP)' },
  'labor force participation': { code: 'SL.TLF.CACT.ZS', label: 'Labor force participation rate (% of population ages 15+, ILO modelled estimate)' },
  'tourism': { code: 'ST.INT.RCPT.CD', label: 'International tourism receipts (current US$)' },
  // Worldwide Governance Indicators (WGI) — a separate World Bank dataset from
  // the main World Development Indicators above, which is why these need the
  // extra source=3 parameter. Estimate scale runs roughly -2.5 (weak) to +2.5 (strong).
  'corruption control': { code: 'CC.EST', label: 'Control of Corruption (WGI estimate, -2.5 to 2.5)', source: 3 },
  'government effectiveness': { code: 'GE.EST', label: 'Government Effectiveness (WGI estimate, -2.5 to 2.5)', source: 3 },
  'political stability': { code: 'PV.EST', label: 'Political Stability and Absence of Violence (WGI estimate, -2.5 to 2.5)', source: 3 },
  'regulatory quality': { code: 'RQ.EST', label: 'Regulatory Quality (WGI estimate, -2.5 to 2.5)', source: 3 },
  'rule of law': { code: 'RL.EST', label: 'Rule of Law (WGI estimate, -2.5 to 2.5)', source: 3 },
  'voice and accountability': { code: 'VA.EST', label: 'Voice and Accountability (WGI estimate, -2.5 to 2.5)', source: 3 },
};

async function queryEconomicData(indicatorKey){
  const key = (indicatorKey || '').trim().toLowerCase();
  const info = WB_INDICATOR_MAP[key];
  if(!info){
    await logUnansweredQuery(`economic indicator: ${indicatorKey || '(empty)'}`, 'economic_data');
    return { note: `Unknown indicator "${indicatorKey}". Available: ${Object.keys(WB_INDICATOR_MAP).join(', ')}` };
  }
  try{
    const sourceParam = info.source ? `&source=${info.source}` : '';
    const url = `https://api.worldbank.org/v2/country/${WB_COUNTRY_CODE}/indicator/${info.code}?format=json&mrv=5${sourceParam}`;
    const res = await fetch(url);
    if(!res.ok) throw new Error(`World Bank API failed: ${res.status}`);
    const data = await res.json();
    // The World Bank API returns a 2-element array: [metadata, dataPoints].
    // dataPoints can be null if nothing exists for this country/indicator pair —
    // that's a real, expected case, not an error.
    const points = (Array.isArray(data) && data[1]) ? data[1] : [];
    const values = points
      .filter(p => p.value !== null && p.value !== undefined)
      .map(p => ({ year: p.date, value: p.value }))
      .sort((a, b) => b.year - a.year);

    if(!values.length){
      await logUnansweredQuery(`economic indicator: ${key} (no data returned)`, 'economic_data');
      return { indicator: info.label, values: [], note: 'No recent World Bank data available for this indicator.' };
    }
    return { indicator: info.label, values };
  } catch(err){
    console.error('queryEconomicData error:', err);
    return { note: 'Could not reach the World Bank data source right now.' };
  }
}

const IMF_COUNTRY_CODE = 'VCT'; // IMF's code for Saint Vincent and the Grenadines
const IMF_INDICATOR_MAP = {
  'gdp growth': { code: 'NGDP_RPCH', label: 'Real GDP growth (IMF World Economic Outlook, %)' },
  'inflation': { code: 'PCPIPCH', label: 'Inflation, average consumer prices (IMF WEO, %)' },
  'government debt': { code: 'GGXWDG_NGDP', label: 'General government gross debt (% of GDP)' },
  'current account': { code: 'BCA_NGDPD', label: 'Current account balance (% of GDP)' },
  'fiscal balance': { code: 'GGXCNL_NGDP', label: 'General government net lending/borrowing (% of GDP)' },
};

async function queryImfData(indicatorKey){
  const key = (indicatorKey || '').trim().toLowerCase();
  const info = IMF_INDICATOR_MAP[key];
  if(!info){
    await logUnansweredQuery(`IMF indicator: ${indicatorKey || '(empty)'}`, 'economic_data');
    return { note: `Unknown IMF indicator "${indicatorKey}". Available: ${Object.keys(IMF_INDICATOR_MAP).join(', ')}` };
  }
  try{
    const url = `https://www.imf.org/external/datamapper/api/v2/${info.code}/${IMF_COUNTRY_CODE}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AVA-SVG/1.0; +https://exquisite-empanada-841a01.netlify.app)' },
    });
    if(!res.ok) throw new Error(`IMF API failed: ${res.status}`);
    const data = await res.json();
    // The country filter in the URL is unreliable in practice — the API can
    // return every country regardless. Always extract VCT specifically from
    // the full response rather than trusting the request to have filtered it.
    const countryValues = (data && data.values && data.values[info.code]) ? data.values[info.code][IMF_COUNTRY_CODE] : null;
    if(!countryValues){
      await logUnansweredQuery(`IMF indicator: ${key} (no data returned)`, 'economic_data');
      return { indicator: info.label, values: [], note: 'No IMF data available for this indicator.' };
    }
    const currentYear = new Date().getFullYear();
    const values = Object.entries(countryValues)
      .filter(([, val]) => val !== null && val !== undefined)
      .map(([year, val]) => ({ year: parseInt(year, 10), value: val }))
      .filter(v => v.year <= currentYear + 1) // exclude far-future speculative projections beyond next year
      .sort((a, b) => b.year - a.year)
      .slice(0, 6);
    if(!values.length){
      await logUnansweredQuery(`IMF indicator: ${key} (no data returned)`, 'economic_data');
      return { indicator: info.label, values: [], note: 'No IMF data available for this indicator.' };
    }
    return { indicator: info.label, values };
  } catch(err){
    console.error('queryImfData error:', err);
    return { note: 'Could not reach the IMF data source right now.' };
  }
}

// Real, verified operator contact info — used only as a fallback when a
// destination has no confirmed schedule in the database yet, so "we don't
// know" still leaves the person somewhere useful to go, not a dead end.
const FERRY_OPERATOR_CONTACTS = 'Bequia Express (bequiaexpress.com, (784) 457-3539), which also sails to Canouan, Mayreau and Union Island; the Jaden Sun Fast Ferry (jadensunferry.com, (784) 451-2192), which announced a maintenance pause from 19 September to 14 November 2026, so check it is sailing again; or the MV Gem Star II to the Southern Grenadines. The Grenadines Ferry Terminal in Kingstown can confirm which boats are running today. (Admiral Ferries stopped operating in February 2026.)';

// Day of the week as 0 (Sunday) to 6 (Saturday). AVA's chat passes a number; the MCP tool may pass a
// name ("Thursday", "thu"), "today", "tomorrow", a numeric string, or nothing (= today in St Vincent).
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
function svgNow(){ return new Date(Date.now() - 4 * 3600 * 1000); }   // St Vincent is UTC-4 all year
function normaliseDay(dayOfWeek){
  if(typeof dayOfWeek === 'number' && Number.isInteger(dayOfWeek) && dayOfWeek >= 0 && dayOfWeek <= 6) return dayOfWeek;
  const v = String(dayOfWeek == null ? '' : dayOfWeek).trim().toLowerCase();
  const today = svgNow().getUTCDay();
  if(!v || v === 'today') return today;
  if(v === 'tomorrow') return (today + 1) % 7;
  if(/^[0-6]$/.test(v)) return Number(v);
  const i = DAY_NAMES.indexOf(v.slice(0, 3));
  return i >= 0 ? i : null;
}
// The next date (today or later, St Vincent time) falling on that day of the week, as YYYY-MM-DD.
function nextDateFor(day){
  const now = svgNow(), ahead = (day - now.getUTCDay() + 7) % 7;
  return new Date(now.getTime() + ahead * 864e5).toISOString().slice(0, 10);
}

// Live sailings from Travel Pal (travelpal784.netlify.app), for the ferry companies that agreed to
// share with AVA: real times, whether a sailing is boarding, at sea or cancelled, and adult fares.
// Returns null when Travel Pal isn't set up, has nothing for this trip, or doesn't answer in time,
// so AVA falls back to its own confirmed table.
const TRAVELPAL_API = process.env.TRAVELPAL_API_URL || 'https://gtxmvazfuetokwyevxim.supabase.co/functions/v1/ava-api';
async function travelPalSailings(dest, date, origin){
  const key = process.env.TRAVELPAL_API_KEY;
  if(!key) return null;
  try{
    const url = `${TRAVELPAL_API}/sailings?to=${encodeURIComponent(dest)}${origin ? `&from=${encodeURIComponent(origin)}` : ''}&date=${date}`;
    const res = await fetch(url, { headers: { 'x-api-key': key }, signal: AbortSignal.timeout(4000) });
    if(!res.ok){ console.error('Travel Pal sailings:', res.status); return null; }
    const data = await res.json();
    if(!data || !Array.isArray(data.sailings) || !data.sailings.length) return null;
    return {
      results: data.sailings.map(s => ({
        operator: s.company,
        vessel: s.vessel,
        origin: s.from,
        destination: s.to,
        departure_time: s.leaves_here_about || s.sails_from_first_stop,
        status: s.status,                 // scheduled, boarding, at sea, finished or cancelled
        cancel_reason: s.cancel_reason || undefined,
        fare_economy: s.adult_fare_ec,
      })),
      date: data.date,
      source: 'Travel Pal (live from the ferry companies)',
      as_of: data.as_of,
      note: 'Live from Travel Pal. Times after a sailing\'s first stop are estimates.',
    };
  } catch(err){
    console.error('Travel Pal sailings failed (falling back):', err.message);
    return null;
  }
}

// Ports as people say them ("St Vincent", "Clifton", "union") to the names the timetable uses.
const ferryPlace = s => { const raw = String(s || '').trim(); return (raw && require('./ferry-core').place(raw)) || raw; };

// destination: where the person is going (Kingstown too); origin (optional): where they leave from.
// With an origin, only that direction is returned: "Bequia to Kingstown" never shows the boats to Bequia.
async function queryFerrySchedule(destination, dayOfWeek, origin){
  const dest = ferryPlace(destination);
  const from = ferryPlace(origin);
  if(!dest) return { results: [], note: 'No destination given.' };
  const day = normaliseDay(dayOfWeek);
  if(day === null) return { results: [], note: 'Give the day as a name (e.g. Thursday) or a number from 0 (Sunday) to 6 (Saturday).' };

  const live = await travelPalSailings(dest, nextDateFor(day), from || null);
  if(live) return live;

  try{
    let q = supabase
      .from('ferry_routes')
      .select('id, operator_name, origin_port, destination_port')
      .eq('active', true)
      .ilike('destination_port', `%${dest}%`);
    if(from) q = q.ilike('origin_port', `%${from}%`);
    const { data: routes, error: routeErr } = await q;
    if(routeErr) throw routeErr;
    if(!routes || !routes.length){
      await logUnansweredQuery(`ferry schedule: ${from ? from + ' to ' : ''}${dest}`, 'ferry_schedule');
      return { results: [], note: `No confirmed ferry schedule ${from ? `from ${from} ` : ''}to ${dest} in AVA's database yet. Known operators to contact directly: ${FERRY_OPERATOR_CONTACTS}.` };
    }

    const routeIds = routes.map(r => r.id);
    const { data: schedules, error: schedErr } = await supabase
      .from('ferry_schedules')
      .select('route_id, departure_time, fare_economy, last_verified_at')
      .in('route_id', routeIds)
      .eq('day_of_week', day)
      .order('departure_time', { ascending: true });
    if(schedErr) throw schedErr;
    if(!schedules || !schedules.length){
      await logUnansweredQuery(`ferry schedule: ${dest} on day_of_week ${day}`, 'ferry_schedule');
      return { results: [], note: `No sailings found ${from ? `from ${from} ` : ''}to ${dest} on that day in AVA's database. Known operators to contact directly: ${FERRY_OPERATOR_CONTACTS}.` };
    }

    const routeMap = Object.fromEntries(routes.map(r => [r.id, r]));
    const results = schedules.map(s => ({
      operator: routeMap[s.route_id].operator_name,
      origin: routeMap[s.route_id].origin_port,
      destination: routeMap[s.route_id].destination_port,
      departure_time: s.departure_time,
      fare_economy: s.fare_economy,
      last_verified_at: s.last_verified_at,
    }));
    return { results };
  } catch(err){
    console.error('queryFerrySchedule error:', err);
    return { results: [], note: 'Could not reach the ferry schedule database right now.' };
  }
}

function randInt(min, max){
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function pickUniqueNumbers(count, min, max){
  const pool = [];
  while(pool.length < count){
    const n = randInt(min, max);
    if(!pool.includes(n)) pool.push(n);
  }
  return pool.sort((a, b) => a - b);
}

function randomLetterAtoO(){
  const letters = 'ABCDEFGHIJKLMNO';
  return letters[randInt(0, letters.length - 1)];
}

function padDigits(n, len){
  return String(n).padStart(len, '0');
}

function generateLuckyNumbers(game){
  const key = (game || '').trim().toLowerCase();

  if(key === 'super6'){
    return {
      game: 'Super 6',
      numbers: pickUniqueNumbers(6, 1, 28),
      bonusLetter: randomLetterAtoO(),
    };
  }

  if(key === 'lotto'){
    const numbers = pickUniqueNumbers(5, 1, 36);
    return {
      game: 'Lotto',
      numbers,
      bonusBall: randInt(1, 36),
      bonusLetter: randomLetterAtoO(),
    };
  }

  if(key === '3d'){
    // A real 3D draw produces three separate 3-digit results, not one —
    // confirmed from an actual NLA draw post (Big-D / Mid-D / Little-D).
    return {
      game: '3D',
      bigD: padDigits(randInt(0, 999), 3),
      midD: padDigits(randInt(0, 999), 3),
      littleD: padDigits(randInt(0, 999), 3),
    };
  }

  if(key === 'play4'){
    const digits = [randInt(0, 9), randInt(0, 9), randInt(0, 9), randInt(0, 9)];
    return { game: 'Play 4', digits };
  }

  return { note: `Unknown game "${game}". Available: super6, lotto, 3d, play4.` };
}

async function queryPointsOfInterest(category, island, placeName){
  try{
    let query = supabase
      .from('points_of_interest')
      .select('name, category, island, description, source_url, photo_url, photo_credit, photo_source_url')
      .eq('active', true);

    if(category && category.trim()){
      query = query.eq('category', category.trim());
    }
    if(island && island.trim()){
      query = query.ilike('island', `%${island.trim()}%`);
    }
    if(placeName && placeName.trim()){
      query = query.ilike('name', `%${placeName.trim()}%`);
    }

    let { data, error } = await query.order('name', { ascending: true }).limit(15);
    if(error) throw error;

    // A precise ilike match is fragile to real, common spelling variation —
    // "moon hole" vs the stored "Moonhole" — which previously meant a
    // correct, real match could come back empty just from spacing,
    // triggering an unnecessary extra web-search-verification round-trip
    // and real added latency for something that was actually right there
    // in the database the whole time. Normalize spaces/hyphens out of both
    // sides and retry once before giving up, fixing the actual root cause
    // directly rather than papering over it with a slower fallback.
    if((!data || !data.length) && placeName && placeName.trim()){
      let broadQuery = supabase
        .from('points_of_interest')
        .select('name, category, island, description, source_url, photo_url, photo_credit, photo_source_url')
        .eq('active', true);
      if(category && category.trim()) broadQuery = broadQuery.eq('category', category.trim());
      if(island && island.trim()) broadQuery = broadQuery.ilike('island', `%${island.trim()}%`);
      const { data: broadData, error: broadErr } = await broadQuery.limit(300);
      if(!broadErr && broadData && broadData.length){
        const normalize = s => s.toLowerCase().replace(/[\s\-']/g, '');
        const target = normalize(placeName.trim());
        const matched = broadData.filter(row => normalize(row.name).includes(target));
        if(matched.length) data = matched.slice(0, 15);
      }
    }

    if(!data || !data.length){
      await logUnansweredQuery(`points_of_interest: ${category || 'any'}${island ? ' in ' + island : ''}${placeName ? ' named ' + placeName : ''}`, 'points_of_interest');
      return { results: [], note: `No matching attractions found in AVA's database yet${island ? ' for ' + island : ''}.` };
    }

    return { results: data };
  } catch(err){
    console.error('queryPointsOfInterest error:', err);
    return { results: [], note: 'Could not reach the attractions database right now.' };
  }
}

// Orchestrates a full trip plan from one total budget — flights via Duffel
// (the one category with no local alternative), everything else from AVA's
// own directory listings, since local accommodation and car rental agencies
// are the actually-relevant options for SVG, not international chains.
// Real, priced accommodation/vehicle-rental options — distinct from
// queryDirectory, which only returns bare business listings with no price
// at all. Joins retail_offers (where the actual rate lives, since a
// listing_type-classified submission carries a real price) with
// directory_listings for the business name, sorted cheapest first.

// Upcoming events from subscribed promoters and businesses only. An event is
// visible when it is approved (or auto-published), its organiser's
// subscription (directory_listings.subscribed_until) is still current, and it
// has not finished yet. Never logs a knowledge gap: an empty result just means
// nobody subscribed has listed anything, not that nothing is happening.
function formatEventWhen(startsAt, endsAt, timeKnown){
  const tz = 'America/St_Vincent';
  const start = new Date(startsAt);
  const day = start.toLocaleDateString('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  if(!timeKnown) return `${day} (time not listed)`;
  const t = d => d.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  return `${day}, ${t(start)}${endsAt ? ' to ' + t(new Date(endsAt)) : ''}`;
}

async function queryEvents(island, keyword){
  try{
    const now = new Date();
    const today = new Date(now.getTime() - 4 * 3600 * 1000).toISOString().slice(0, 10); // SVG local date (UTC-4)
    const { data, error } = await supabase
      .from('events')
      .select('listing_id, title, description, starts_at, ends_at, time_known, venue, island, ticket_price, ticket_info, flyer_url, directory_listings!inner(name, island, subscribed_until, website)')
      .in('review_status', ['auto_published', 'approved'])
      .gte('starts_at', new Date(now.getTime() - 24 * 3600 * 1000).toISOString())
      .order('starts_at', { ascending: true })
      .limit(100);
    if(error) throw error;

    const norm = s => String(s || '').toLowerCase();
    let rows = (data || []).filter(r => {
      const l = r.directory_listings;
      if(!l || !l.subscribed_until || l.subscribed_until < today) return false;
      const end = r.ends_at ? new Date(r.ends_at) : new Date(new Date(r.starts_at).getTime() + 8 * 3600 * 1000);
      return end >= now;
    });
    if(island && island.trim()){
      const i = norm(island.trim());
      rows = rows.filter(r => norm(r.island || (r.directory_listings && r.directory_listings.island)).includes(i));
    }
    if(keyword && keyword.trim()){
      const k = norm(keyword.trim());
      rows = rows.filter(r => norm(r.title).includes(k) || norm(r.description).includes(k) || norm(r.venue).includes(k));
    }
    rows = rows.slice(0, 15);

    if(!rows.length){
      return { results: [], note: `No upcoming events listed in AVA${island ? ' for ' + island : ''}${keyword ? ' matching "' + keyword + '"' : ''}. AVA only lists events from subscribed promoters, so this does not mean nothing is happening.` };
    }
    return {
      results: rows.map(r => ({
        listing_id: r.listing_id,
        title: r.title,
        when: formatEventWhen(r.starts_at, r.ends_at, r.time_known),
        venue: r.venue || null,
        island: r.island || (r.directory_listings && r.directory_listings.island) || null,
        organiser: r.directory_listings ? r.directory_listings.name : null,
        description: r.description || null,
        ticket_price: r.ticket_price,
        ticket_info: r.ticket_info || null,
        flyer_url: r.flyer_url || null,
        website: r.directory_listings ? r.directory_listings.website || null : null,
      })),
    };
  } catch(err){
    console.error('queryEvents error:', err);
    return { results: [], note: 'Could not reach the events database right now.' };
  }
}

async function queryPricedListings(listingType, island){
  try{
    let query = supabase
      .from('retail_offers')
      .select('item_name, price, unit, photo_url, listing_id, tags, directory_listings!inner(name, island, subscribed_until)')
      .eq('listing_type', listingType)
      .in('review_status', ['auto_published', 'approved']);

    if(island && island.trim()){
      query = query.ilike('directory_listings.island', `%${island.trim()}%`);
    }

    const { data: rawData, error } = await query.order('price', { ascending: true }).limit(60);
    if(error) throw error;
    const todayP = svgTodayCore();
    const data = (rawData || []).filter(r => !isOut(r) && r.directory_listings && r.directory_listings.subscribed_until && r.directory_listings.subscribed_until >= todayP).slice(0, 10);

    if(!data || !data.length){
      return { results: [], note: `No priced ${listingType === 'accommodation_rate' ? 'accommodation' : 'vehicle rental'} listings yet${island ? ' for ' + island : ''}.` };
    }

    return {
      results: data.map(r => ({
        name: r.item_name,
        retailer: r.directory_listings ? r.directory_listings.name : null,
        island: r.directory_listings ? r.directory_listings.island : null,
        price: r.price,
        unit: r.unit,
        photo_url: r.photo_url,
      })),
    };
  } catch(err){
    console.error('queryPricedListings error:', err);
    return { results: [], note: 'Could not reach the listings database right now.' };
  }
}

async function planTrip(origin, destination, departureDate, totalBudget, island){
  const { queryDuffelFlights } = require('./duffel-flights.js');

  // Real, defensible starting split — not arbitrary, a commonly-used travel
  // budgeting heuristic: flights and lodging dominate, food and transport
  // are smaller shares.
  const budgetSplit = {
    flights: totalBudget * 0.35,
    accommodation: totalBudget * 0.30,
    car_rental: totalBudget * 0.15,
    food: totalBudget * 0.20,
  };

  const [flightResults, accommodationResults, carResults, foodResults] = await Promise.all([
    queryDuffelFlights(origin, destination, departureDate, 1),
    queryPricedListings('accommodation_rate', island),
    queryPricedListings('vehicle_rate', island),
    queryDirectory('restaurant', island),
  ]);

  return {
    budget_split: budgetSplit,
    flights: flightResults,
    accommodation: accommodationResults,
    car_rental: carResults,
    food: foodResults,
  };
}

// Derived directly from the official table's own internal structure — every
// one of the 10 distinct real fare values fits exactly (to the nearest
// dollar) against $39 base + $6.50 per step, confirmed by checking each
// value in code, not estimated from any external distance source.
const TAXI_FARE_SLOPE = 6.50;
const TAXI_FARE_INTERCEPT = 39.00;

// Real, general-purpose taxi fare estimation for anywhere in SVG — not just
// the ~16 places named in the official table. Geocodes both points, gets a
// REAL driving distance (not straight-line, which would be badly wrong on
// this island's terrain — confirmed earlier tonight, AIA-Kingstown is only
// ~5.2mi by air but 10.5mi by actual road), then applies the same formula
// derived from the official table's own internal structure.
const GOOGLE_KEY = process.env.GOOGLE_PLACES_API_KEY;

async function geocodePlace(placeName){
  const query = /svg|vincent/i.test(placeName) ? placeName : `${placeName}, Saint Vincent and the Grenadines`;
  // Places' Find Place From Text, not the plain Geocoding API — geocoding is
  // built for structured addresses and can resolve informal/landmark names
  // like "Indian Bay" to an imprecise area centroid (sometimes over water),
  // which a driving-route engine then can't route to at all. Places search
  // is built specifically for this kind of informal query, with a location
  // bias circle constrained to SVG so it doesn't match a same-named place
  // elsewhere in the world.
  const params = new URLSearchParams({
    input: query,
    inputtype: 'textquery',
    fields: 'geometry',
    locationbias: 'circle:40000@13.25,-61.20', // ~40km around SVG's main islands
    key: GOOGLE_KEY,
  });
  const res = await fetch(`https://maps.googleapis.com/maps/api/place/findplacefromtext/json?${params}`);
  if(!res.ok) throw new Error(`Places lookup request failed: ${res.status}`);
  const data = await res.json();

  if(data.status === 'OK' && data.candidates && data.candidates.length){
    return { location: data.candidates[0].geometry.location, status: 'OK' };
  }

  console.error(`Places lookup non-OK status for "${query}":`, data.status, data.error_message || '');
  return { location: null, status: data.status };
}

async function getRealDrivingDistanceMiles(originLatLng, destLatLng){
  const requestBody = {
    origin: { location: { latLng: { latitude: originLatLng.lat, longitude: originLatLng.lng } } },
    destination: { location: { latLng: { latitude: destLatLng.lat, longitude: destLatLng.lng } } },
    travelMode: 'DRIVE',
  };
  const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': GOOGLE_KEY,
      'X-Goog-FieldMask': 'routes.distanceMeters',
    },
    body: JSON.stringify(requestBody),
  });
  if(!res.ok){
    const errBody = await res.text().catch(() => '');
    console.error(`Routes API non-OK status ${res.status} for real driving distance lookup:`, errBody, '| coordinates used:', JSON.stringify(requestBody));
    throw new Error(`Routes request failed: ${res.status}`);
  }
  const data = await res.json();
  if(!data.routes || !data.routes.length){
    // Log the exact coordinates alongside the empty response — this is the
    // detail that distinguishes "bad field mask" from "these coordinates
    // genuinely aren't a routable pair," which look identical otherwise.
    console.error('Routes API returned OK but with no routes array:', JSON.stringify(data), '| coordinates used:', JSON.stringify(requestBody));
    return null;
  }
  return data.routes[0].distanceMeters / 1609.34; // meters to miles
}

function findOfficialFareRow(rows, placeName){
  const needle = placeName.trim().toLowerCase();
  return rows.find(r => r.places.some(p => p.toLowerCase().includes(needle) || needle.includes(p.toLowerCase())));
}

async function queryTaxiFare(origin, destination){
  try{
    const { data: rows, error } = await supabase.from('taxi_fares_official')
      .select('places, regular_fare, after_hours_fare, origin_type, passenger_tier, trip_type, additional_passenger_fee');
    if(error) throw error;
    if(!rows || !rows.length) return { note: 'No official taxi fare data available.' };

    const isAirport = (s) => /\b(aia|argyle|airport|svd)\b/i.test(s);
    const isKingstown = (s) => /\bkingstown\b/i.test(s);
    const isCruiseShip = (s) => /\b(cruise ship|cruise berth|the berth|ship berth)\b/i.test(s);

    // Priority 1: airport routes — the most complete official data (43
    // named places), flat rate for 1-3 passengers plus a fixed EC$13
    // per additional passenger.
    if(isAirport(origin) || isAirport(destination)){
      const place = isAirport(origin) ? destination : origin;
      const match = findOfficialFareRow(rows.filter(r => r.origin_type === 'airport'), place);
      if(match){
        return {
          type: 'official', origin_type: 'airport', place: match.places.join(', '),
          regular_fare: match.regular_fare, after_hours_fare: match.after_hours_fare,
          additional_passenger_fee: match.additional_passenger_fee,
        };
      }
    }

    // Priority 2: Kingstown-origin routes — priced per passenger, a
    // genuinely different structure from the airport table.
    if(isKingstown(origin) || isKingstown(destination)){
      const place = isKingstown(origin) ? destination : origin;
      const match = findOfficialFareRow(rows.filter(r => r.origin_type === 'kingstown'), place);
      if(match){
        return {
          type: 'official', origin_type: 'kingstown', place: match.places.join(', '),
          regular_fare: match.regular_fare, after_hours_fare: match.after_hours_fare,
          per_passenger: true,
        };
      }
    }

    // Priority 3: cruise ship berth — tiered by group size (1-4, 5-10,
    // over 10), with separate one-way/return rates. Only the one-way
    // after-hours figure is published; return after-hours genuinely isn't.
    if(isCruiseShip(origin) || isCruiseShip(destination)){
      const place = isCruiseShip(origin) ? destination : origin;
      const matches = rows.filter(r => r.origin_type === 'cruise_ship_berth'
        && r.places.some(p => p.toLowerCase().includes(place.toLowerCase()) || place.toLowerCase().includes(p.toLowerCase())));
      if(matches.length){
        return { type: 'official_tiered', origin_type: 'cruise_ship_berth', place, tiers: matches };
      }
    }

    // General case: real geocoding + real driving distance, covering
    // anywhere in SVG. The derived rate ($39 + $6.50/mile) fits every real
    // official value exactly up to about 20 miles — beyond that (remote
    // leeward and far-windward destinations like Owia, Troumaca, Richmond),
    // the real published fares deviate from a straight linear relationship,
    // since those routes involve winding coastal mountain roads that don't
    // scale the same way. Long-distance estimates are honestly less precise.
    const [originGeo, destGeo] = await Promise.all([geocodePlace(origin), geocodePlace(destination)]);
    const failed = !originGeo.location ? originGeo : (!destGeo.location ? destGeo : null);
    if(failed){
      const failedPlace = !originGeo.location ? origin : destination;
      if(failed.status === 'ZERO_RESULTS'){
        return { note: `Could not find "${failedPlace}" — check the spelling, or it may be too small/unnamed to geocode.` };
      }
      return { note: `AVA's map lookup isn't working right now (${failed.status}) — this is a setup issue on AVA's side, not a problem with "${failedPlace}" itself.` };
    }
    const realMiles = await getRealDrivingDistanceMiles(originGeo.location, destGeo.location);
    if(realMiles === null){
      return { note: `Could not calculate a real driving route between "${origin}" and "${destination}".` };
    }
    const estimatedFare = TAXI_FARE_INTERCEPT + TAXI_FARE_SLOPE * realMiles;

    // Falling through to here means none of the official tables (airport,
    // Kingstown, cruise ship) covered this route — worth tracking as a real
    // gap, since it means only an estimate exists for a route someone
    // actually asked about.
    await logUnansweredQuery(`taxi fare: ${origin} to ${destination} (no official rate, estimate only)`, 'taxi_fare');

    return {
      type: 'estimate',
      origin, destination,
      real_distance_miles: +realMiles.toFixed(1),
      estimated_fare: +estimatedFare.toFixed(2),
      long_distance_caveat: realMiles > 18, // formula fit stops being exact beyond this range in the real data
    };
  } catch(err){
    console.error('queryTaxiFare error:', err);
    return { note: 'Could not reach the taxi fare data right now.' };
  }
}

async function querySettlementClassification(placeName){
  try{
    const { data, error } = await supabase.from('settlement_classifications')
      .select('name, typology, spatial_strategy')
      .ilike('name', `%${placeName.trim()}%`)
      .limit(1)
      .maybeSingle();
    if(error) throw error;
    if(!data){
      await logUnansweredQuery(`settlement classification: ${placeName.trim()}`, 'settlement_classification');
      return { note: `"${placeName}" isn't in the official settlement hierarchy classification (National Physical Development Plan, 2021 draft) — likely too small to be individually classified, or it's a Grenadines island outside mainland-focused Table 1.` };
    }
    return { type: 'official', name: data.name, typology: data.typology, spatial_strategy: data.spatial_strategy };
  } catch(err){
    console.error('querySettlementClassification error:', err);
    return { note: 'Could not reach the settlement classification data right now.' };
  }
}

async function queryBusFare(origin, destination){
  try{
    const { data: rows, error } = await supabase.from('bus_fares_official').select('hub, places, regular_fare');
    if(error) throw error;
    if(!rows || !rows.length) return { note: 'No official bus fare data available.' };

    const hubMatch = ['Kingstown', 'Georgetown', 'Barrouallie', 'Paget Farm', 'Port Elizabeth']
      .find(hub => origin.toLowerCase().includes(hub.toLowerCase()) || destination.toLowerCase().includes(hub.toLowerCase()));
    if(!hubMatch){
      await logUnansweredQuery(`bus fare: ${origin} to ${destination} (no matching hub)`, 'bus_fare');
      return { note: `Bus fares are published relative to specific hubs (Kingstown, Georgetown, Barrouallie, Paget Farm, Port Elizabeth) — neither "${origin}" nor "${destination}" matches one of these.` };
    }
    const place = origin.toLowerCase().includes(hubMatch.toLowerCase()) ? destination : origin;
    const match = findOfficialFareRow(rows.filter(r => r.hub === hubMatch), place);
    if(!match){
      await logUnansweredQuery(`bus fare: ${place} from ${hubMatch} hub`, 'bus_fare');
      return { note: `"${place}" isn't in the official bus fare list for the ${hubMatch} hub.` };
    }
    return {
      type: 'official', hub: hubMatch, place: match.places.join(', '),
      regular_fare: match.regular_fare, student_fare: +(match.regular_fare * 0.5).toFixed(2),
    };
  } catch(err){
    console.error('queryBusFare error:', err);
    return { note: 'Could not reach the bus fare data right now.' };
  }
}

async function queryDirectory(category, island, businessName){
  try{
    let query = supabase
      .from('directory_listings')
      .select('id, name, address, island, phone, category, is_top_pick, top_pick_note, photo_url')
      .eq('status', 'active');
    // Supermarkets added before the category existed are filed as retailers: include those by name.
    query = category === 'supermarket'
      ? query.or('category.eq.supermarket,and(category.eq.retailer,or(name.ilike.%supermarket%,name.ilike.%grocery%,name.ilike.%mini mart%,name.ilike.%minimart%))')
      : query.eq('category', category);

    if(island && island.trim()){
      query = query.ilike('island', `%${island.trim()}%`);
    }
    if(businessName && businessName.trim()){
      query = query.ilike('name', `%${businessName.trim()}%`);
    }

    const { data, error } = await query.order('is_top_pick', { ascending: false }).order('name', { ascending: true }).limit(50);
    if(error) throw error;

    if(!data || !data.length){
      await logUnansweredQuery(`directory: ${category}${island ? ' in ' + island : ''}`, 'directory');
      return { results: [], note: `No ${category.replace('_', ' ')} listings found${island ? ' in ' + island : ''} in AVA's directory yet.` };
    }

    return { results: data };
  } catch(err){
    console.error('queryDirectory error:', err);
    return { results: [], note: 'Could not reach the directory right now.' };
  }
}

// The saved menus of specific businesses (e.g. the one someone just asked about by name).
async function getMenus(ids){
  if(!ids || !ids.length) return {};
  const { data } = await supabase.from('directory_listings').select('id, name, island, address, menu_items').in('id', ids).not('menu_items', 'is', null);
  return Object.fromEntries((data || []).filter(l => Array.isArray(l.menu_items) && l.menu_items.length).map(l => [l.id, l]));
}

// Searches the saved text menus (directory_listings.menu_items) for a dish, e.g. "fried chicken".
// Matches every word of the search (ignoring plural s) in the item name, its note, or the section
// heading it sits under (so "pasta" finds the Alfredo and bolognese in a "Pasta" section).
function menuStem(w){ return w.length > 3 ? w.replace(/(es|s)$/, '') : w; }
function menuTokens(s){
  const stop = new Set(['and','the','with','of','a','an','in','on','for','some','any','where','can','get','buy','eat','find','i','to']);
  return String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w && !stop.has(w)).map(menuStem);
}
async function queryMenuItems(dish, island){
  try{
    const qt = menuTokens(dish);
    if(!qt.length) return { results: [], note: 'No dish given.' };
    let q = supabase.from('directory_listings')
      .select('id, name, address, island, phone, category, photo_url, menu_items, menu_updated_at')
      .eq('status', 'active').not('menu_items', 'is', null);
    if(island && island.trim()) q = q.ilike('island', `%${island.trim()}%`);
    const { data, error } = await q.limit(500);
    if(error) throw error;
    const phrase = qt.join(' ');
    const results = [];
    for(const l of (data || [])){
      const hits = [];
      for(const sec of (Array.isArray(l.menu_items) ? l.menu_items : [])){
        const secToks = menuTokens(sec && sec.title);
        const secHit = qt.every(t => secToks.includes(t));
        for(const it of (sec && Array.isArray(sec.items) ? sec.items : [])){
          const toks = menuTokens(`${it.name || ''} ${it.note || ''}`);
          if(!secHit && !qt.every(t => toks.includes(t))) continue;
          const exact = menuTokens(it.name).join(' ').includes(phrase);
          // Best first: the dish's own name, then everything in a matching section, then a mention in a note.
          const rank = exact ? 2 : (secHit ? 1 : 0);
          hits.push({ name: it.name, price: it.price || null, note: it.note || null, section: sec.title || null, exact, rank });
        }
      }
      if(hits.length){
        hits.sort((a, b) => b.rank - a.rank);
        results.push({ id: l.id, name: l.name, address: l.address, island: l.island, phone: l.phone, category: l.category, photo_url: l.photo_url, menu_updated_at: l.menu_updated_at, items: hits.slice(0, 8).map(({ rank, ...h }) => h), more: Math.max(0, hits.length - 8), exact: hits.some(h => h.rank > 0) });
      }
    }
    results.sort((a, b) => (b.exact ? 1 : 0) - (a.exact ? 1 : 0) || String(b.menu_updated_at || '').localeCompare(String(a.menu_updated_at || '')));
    if(!results.length){
      await logUnansweredQuery(`menu item: ${dish}${island ? ' in ' + island : ''}`, 'menu_item');
      return { results: [], note: `No restaurant menu on AVA lists "${dish}" yet. Only restaurants that have put their menu on AVA are searched.` };
    }
    return { results: results.slice(0, 12) };
  } catch(err){
    console.error('queryMenuItems error:', err);
    return { results: [], note: 'Could not search menus right now.' };
  }
}

const WHO_COUNTRY_CODE = 'VCT'; // WHO GHO uses ISO3 codes, same as World Bank/IMF
const WHO_INDICATOR_MAP = {
  'life expectancy': { code: 'WHOSIS_000001', label: 'Life expectancy at birth (years)' },
};

async function queryHealthData(indicatorKey){
  const key = (indicatorKey || '').trim().toLowerCase();
  const info = WHO_INDICATOR_MAP[key];
  if(!info){
    await logUnansweredQuery(`WHO health indicator: ${indicatorKey || '(empty)'}`, 'health_data');
    return { note: `Unknown health indicator "${indicatorKey}". Available: ${Object.keys(WHO_INDICATOR_MAP).join(', ')}` };
  }
  try{
    const filterParam = encodeURIComponent(`SpatialDim eq '${WHO_COUNTRY_CODE}'`);
    const url = `https://ghoapi.azureedge.net/api/${info.code}?$filter=${filterParam}`;
    const res = await fetch(url);
    if(!res.ok) throw new Error(`WHO GHO API failed: ${res.status}`);
    const data = await res.json();
    // OData response shape: { '@odata.context': '...', value: [ {SpatialDim, TimeDim, NumericValue, Dim1, ...} ] }
    const records = (data && Array.isArray(data.value)) ? data.value : [];
    const withValues = records.filter(r => r.NumericValue !== null && r.NumericValue !== undefined);
    // Many indicators are broken down by sex (Dim1: 'MLE'/'FMLE'/'BTSX'). Prefer
    // the combined "both sexes" figure when available, rather than mixing all three.
    const bothSexes = withValues.filter(r => !r.Dim1 || r.Dim1 === 'BTSX');
    const useRecords = bothSexes.length ? bothSexes : withValues;

    const values = useRecords
      .map(r => ({ year: r.TimeDim, value: r.NumericValue }))
      .sort((a, b) => b.year - a.year)
      .slice(0, 5);

    if(!values.length){
      await logUnansweredQuery(`WHO health indicator: ${key} (no data returned)`, 'health_data');
      return { indicator: info.label, values: [], note: 'No WHO data available for this indicator.' };
    }
    return { indicator: info.label, values };
  } catch(err){
    console.error('queryHealthData error:', err);
    return { note: 'Could not reach the WHO data source right now.' };
  }
}

async function queryFuelContext(){
  try{
    // Reuses the existing, already-proven news pipeline — no separate diesel
    // price tracking, no new API, no new scheduled job to keep alive.
    const { data: newsRows, error } = await supabase
      .from('knowledge_articles')
      .select('topic, body, source_url, published_at')
      .eq('review_status', 'published')
      .or('topic.ilike.%surcharge%,body.ilike.%surcharge%')
      .order('published_at', { ascending: false })
      .limit(1);
    if(error) throw error;

    if(!newsRows || !newsRows.length){
      return { note: "No recent VINLEC surcharge news found in AVA's news database yet — be upfront that there's no recently confirmed rate available, rather than guessing." };
    }
    return { recent_surcharge_news: newsRows[0] };
  } catch(err){
    console.error('queryFuelContext error:', err);
    return { note: 'Could not reach the news database right now.' };
  }
}

const SVG_LAT = 13.1587; // Kingstown
const SVG_LNG = -61.2248;

async function queryWeather(){
  try{
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${SVG_LAT}&longitude=${SVG_LNG}&current=temperature_2m,wind_speed_10m,wind_direction_10m,precipitation&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&timezone=auto&forecast_days=3`;
    const res = await fetch(url);
    if(!res.ok) throw new Error(`Open-Meteo API failed: ${res.status}`);
    const data = await res.json();
    if(!data.current) return { note: 'No current weather data available.' };
    return {
      current: {
        temperature_c: data.current.temperature_2m,
        wind_speed_kmh: data.current.wind_speed_10m,
        wind_direction_deg: data.current.wind_direction_10m,
        precipitation_mm: data.current.precipitation,
      },
      daily: data.daily ? data.daily.time.map((date, i) => ({
        date,
        high_c: data.daily.temperature_2m_max[i],
        low_c: data.daily.temperature_2m_min[i],
        precipitation_mm: data.daily.precipitation_sum[i],
      })) : [],
    };
  } catch(err){
    console.error('queryWeather error:', err);
    return { note: 'Could not reach the weather data source right now.' };
  }
}

async function queryMarineConditions(){
  try{
    const url = `https://marine-api.open-meteo.com/v1/marine?latitude=${SVG_LAT}&longitude=${SVG_LNG}&current=wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_period,wind_wave_height&timezone=auto`;
    const res = await fetch(url);
    if(!res.ok) throw new Error(`Open-Meteo Marine API failed: ${res.status}`);
    const data = await res.json();
    if(!data.current) return { note: 'No marine conditions data available.' };
    return {
      wave_height_m: data.current.wave_height,
      wave_direction_deg: data.current.wave_direction,
      wave_period_s: data.current.wave_period,
      swell_wave_height_m: data.current.swell_wave_height,
      swell_wave_period_s: data.current.swell_wave_period,
      wind_wave_height_m: data.current.wind_wave_height,
    };
  } catch(err){
    console.error('queryMarineConditions error:', err);
    return { note: 'Could not reach the marine conditions data source right now.' };
  }
}

async function queryScholarships(){
  try{
    const { data, error } = await supabase
      .from('scholarships')
      .select('name, provider, description, eligibility, deadline, apply_url, source_url, last_verified_at')
      .eq('active', true)
      .order('name', { ascending: true });
    if(error) throw error;
    if(!data || !data.length){
      await logUnansweredQuery('scholarships (no active listings at all)', 'scholarships');
      return { results: [], note: 'No scholarship data available yet.' };
    }
    return { results: data };
  } catch(err){
    console.error('queryScholarships error:', err);
    return { results: [], note: 'Could not reach the scholarships database right now.' };
  }
}

async function queryReferenceKnowledge(category){
  try{
    const { data, error } = await supabase
      .from('reference_knowledge')
      .select('title, summary, source_url, last_verified_at')
      .eq('category', category)
      .eq('active', true)
      .maybeSingle();
    if(error) throw error;
    if(!data){
      return { note: `No reference content for "${category}" yet.` };
    }
    return { result: data };
  } catch(err){
    console.error('queryReferenceKnowledge error:', err);
    return { note: 'Could not reach the reference knowledge database right now.' };
  }
}

// For genuinely long, detailed reference content that reference_knowledge's
// one-short-row-per-category design can't hold — multiple full-length
// documents can exist per category here, with no size limit. Enforces the
// same human-review gate as knowledge_articles: draft/pending_review rows
// can never be returned here, regardless of the query.
async function queryDeepDive(category, slug){
  try{
    if(slug){
      // A specific document was named — safe to return its full body,
      // since this is bounded to one document's real size, not every
      // document for the category combined.
      const { data, error } = await supabase
        .from('knowledge_deep_dives')
        .select('slug, title, body, source_url, last_verified_at, photo_url, photo_credit, photo_source_url')
        .eq('slug', slug)
        .eq('review_status', 'published')
        .maybeSingle();
      if(error) throw error;
      if(!data) return { note: `No deep-dive document found for "${slug}".` };
      return { result: data };
    }

    // No specific document named — eagerly return the first matching
    // document's FULL body directly, plus the titles of any others, rather
    // than returning just a bare list and making Claude come back for the
    // actual content in a second round-trip. Two real production timeouts
    // traced to this exact tool: the first from returning every document's
    // full body at once (26,000+ combined characters slowing generation);
    // the second from a "discover, then fetch" design that was safe on
    // payload size but still needed multiple sequential real round-trips
    // to the model, each with real, non-zero latency, which alone was
    // enough to exceed the platform timeout even with a small payload
    // each time. This eliminates the discovery round-trip in the typical
    // case entirely: one document's real content, on the first call.
    const { data: listData, error: listErr } = await supabase
      .from('knowledge_deep_dives')
      .select('slug, title')
      .eq('category', category)
      .eq('review_status', 'published')
      .order('title', { ascending: true });
    if(listErr) throw listErr;
    if(!listData || !listData.length){
      return { note: `No deep-dive content for "${category}" yet.` };
    }
    const [first, ...rest] = listData;
    const { data: fullDoc, error: fullErr } = await supabase
      .from('knowledge_deep_dives')
      .select('slug, title, body, source_url, last_verified_at, photo_url, photo_credit, photo_source_url')
      .eq('slug', first.slug)
      .maybeSingle();
    if(fullErr) throw fullErr;
    return { result: fullDoc, others: rest };
  } catch(err){
    console.error('queryDeepDive error:', err);
    return { note: 'Could not reach the deep-dive knowledge database right now.' };
  }
}

// For genuinely obscure terms that don't announce their own category —
// "Vincy Dab" gives no hint it belongs under 'vincy_mas', so a category-
// based lookup can never find it even though the content genuinely
// exists. Searches by keyword across both knowledge tables directly,
// instead of requiring the right category to be known in advance. Real
// content only, in one call: a matching reference_knowledge summary is
// always short and safe; a matching deep-dive is bounded to one document,
// the same safe limit already proven for query_deep_dive itself.
// Words that carry no meaning in a search ("tell me about the national flag" is about "national flag").
const SEARCH_STOP = new Set(['the','and','for','with','from','about','what','whats','tell','told','give','show','how','who','was','were','are','our','their','his','her','its','you','your','any','all','can','did','does','has','have','that','this','these','those','into','than','then','when','where','which','why','also','please','more','some','info','information']);
function searchTokens(q){
  return [...new Set(String(q || '').toLowerCase().replace(/[^a-z0-9\u00c0-\u024f'\- ]+/g, ' ').split(/\s+/)
    .map(t => t.replace(/^['-]+|['-]+$/g, '')).filter(t => t.length >= 3 && !SEARCH_STOP.has(t)))].slice(0, 8);
}
const cleanForFilter = (t) => String(t).replace(/[,()%*\\]/g, ' ').trim();   // keep a typed term from breaking the PostgREST filter
const countIn = (hay, needle) => { let n = 0, i = 0; if(!needle) return 0; while((i = hay.indexOf(needle, i)) !== -1){ n++; i += needle.length; } return n; };

// Best-first order for what a search found. A whole-phrase hit in the title beats everything, then words in the
// title, then the whole phrase in the text, then how often the words appear, with a nudge towards the shorter,
// more specific document. A broad timeline that merely mentions the word no longer shadows the article about it.
// Several words must mostly be present (at least two, or all of them when there are fewer) unless the phrase matched.
function rankSearchHits(rows, query, textKey){
  const phrase = String(query || '').trim().toLowerCase();
  const tokens = searchTokens(phrase);
  const need = Math.min(2, tokens.length);
  const scored = [];
  for(const row of rows || []){
    const title = String(row.title || '').toLowerCase(), text = String(row[textKey] || '').toLowerCase();
    const phraseTitle = !!phrase && title.includes(phrase), phraseText = !!phrase && text.includes(phrase);
    let present = 0, score = 0;
    for(const t of tokens){
      const inTitle = title.includes(t), n = countIn(text, t);
      if(inTitle || n) present++;
      if(inTitle) score += 20;
      score += Math.min(5, n) * 2;
    }
    if(!(phraseTitle || phraseText) && present < need) continue;
    if(phraseTitle) score += 100 + (title.startsWith(phrase) ? 15 : 0);   // a title that begins with what was asked is the likeliest article
    if(phraseText && !phraseTitle) score += 30;
    if(tokens.length && present === tokens.length) score += 40;
    score -= Math.min(20, text.length / 2000);
    scored.push({ row, score });
  }
  return scored.sort((a, b) => b.score - a.score).map(x => x.row);
}

async function searchKnowledgeBase(query){
  const q = (query || '').trim();
  if(!q) return { note: 'No search term given.' };
  try{
    const phrase = cleanForFilter(q), tokens = searchTokens(q).map(cleanForFilter);
    const terms = [...new Set([phrase, ...tokens])].filter(Boolean);
    const orFor = (cols) => terms.flatMap(t => cols.map(c => `${c}.ilike.%${t}%`)).join(',');

    const { data: refRows, error: refErr } = await supabase
      .from('reference_knowledge')
      .select('category, title, summary, source_url')
      .eq('active', true)
      .or(orFor(['title', 'summary']))
      .limit(12);
    if(refErr) throw refErr;

    // Titles first (a handful, cheap), then up to a dozen more that only mention it in the text.
    const DEEP_COLS = 'slug, category, title, body, source_url';
    const { data: byTitle, error: deepErr } = await supabase
      .from('knowledge_deep_dives').select(DEEP_COLS).eq('review_status', 'published')
      .or(orFor(['title'])).limit(12);
    if(deepErr) throw deepErr;
    const { data: byText, error: textErr } = await supabase
      .from('knowledge_deep_dives').select(DEEP_COLS).eq('review_status', 'published')
      .or(orFor(['body'])).limit(12);
    if(textErr) throw textErr;
    const seen = new Set();
    const deepRows = [...(byTitle || []), ...(byText || [])].filter(r => !seen.has(r.slug) && seen.add(r.slug));

    const refRanked = rankSearchHits(refRows, q, 'summary');
    const deepRanked = rankSearchHits(deepRows, q, 'body');
    const refResult = refRanked.length ? refRanked[0] : null;
    const deepResult = deepRanked.length ? deepRanked[0] : null;
    // Other documents that also matched: titles only, so she can name them or ask a narrower question.
    const otherDeepDives = deepRanked.slice(1, 4).map(r => ({ slug: r.slug, title: r.title }));

    // Approved facts from the news ("News updates: <category>" deep dives): just the dated entries that match,
    // newest first, so a recent change is seen even when an older write-up matched above.
    let newsUpdates = [];
    try{
      const { data: upd } = await supabase.from('knowledge_deep_dives').select('title, body')
        .eq('review_status', 'published').like('slug', 'news-updates-%').ilike('body', `%${phrase}%`).limit(5);
      const ql = q.toLowerCase();
      newsUpdates = (upd || []).flatMap(d => d.body.split(/\n(?=## )/).filter(e => e.startsWith('## ') && e.toLowerCase().includes(ql))
        .map(e => ({ from: d.title, entry: e.trim() }))).reverse().slice(0, 3);
    } catch(e){ /* the main answer must never depend on this */ }

    if(!refResult && !deepResult && !newsUpdates.length){
      await logUnansweredQuery(q, 'knowledge_search');
      return { note: `Nothing found for "${q}" in AVA's reference or deep-dive knowledge.` };
    }
    return { referenceMatch: refResult, deepDiveMatch: deepResult, ...(otherDeepDives.length ? { otherDeepDives } : {}), ...(newsUpdates.length ? { newsUpdates, newsUpdatesNote: 'Recent approved changes from SVG news; newer than the write-ups above, each with its date and source.' } : {}) };
  } catch(err){
    console.error('searchKnowledgeBase error:', err);
    return { note: 'Could not reach the knowledge base right now.' };
  }
}

// Deterministic "own data first" helper for the chat loop. Looks for a point
// of interest whose name matches what the person typed, tolerant of spacing,
// hyphens and apostrophes ("moon hole" finds "Moonhole"). Deliberately has no
// side effects: unlike queryPointsOfInterest it never logs a knowledge gap on
// a miss, because it is run speculatively on short messages that are often
// not about a place at all. Refuses to guess when the term is short or
// matches many places, so it can't hijack generic words like "beach".
async function findPointOfInterestByName(text){
  try{
    const normalize = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const target = normalize(text);
    if(target.length < 5) return null;
    const { data, error } = await supabase
      .from('points_of_interest')
      .select('name, category, island, description, source_url, photo_url, photo_credit, photo_source_url')
      .eq('active', true)
      .limit(500);
    if(error || !data) return null;
    const hits = data.filter(row => normalize(row.name).includes(target));
    if(!hits.length || hits.length > 3) return null;
    return hits;
  } catch(err){
    console.error('findPointOfInterestByName error (non-fatal):', err.message);
    return null;
  }
}

// Which published long-form documents exist for a category — titles and slugs
// only, never bodies, so it is cheap and safe to call on every reference lookup.
async function listDeepDives(category){
  try{
    if(!category) return [];
    const { data, error } = await supabase
      .from('knowledge_deep_dives')
      .select('slug, title')
      .eq('category', category)
      .eq('review_status', 'published')
      .order('title', { ascending: true });
    if(error) throw error;
    return data || [];
  } catch(err){
    console.error('listDeepDives error (non-fatal):', err.message);
    return [];
  }
}


// Species photos. When a question is about a species AVA has an approved photo for, the
// photo is shown with the species' common and scientific name. Matching is deterministic:
// whole-word keywords from the guide_species table, no AI involved. The small table is
// cached for 10 minutes, so this costs almost nothing per message.
let speciesCache = { at: 0, rows: [] };
async function getSpeciesWithPhotos(){
  if(Date.now() - speciesCache.at < 600000) return speciesCache.rows;
  try{
    const { data, error } = await supabase
      .from('guide_species')
      .select('common_name, scientific_name, keywords, photo_url, photo_credit, photo_source_url, sort_order')
      .eq('active', true)
      .not('photo_url', 'is', null);
    if(error) throw error;
    speciesCache = { at: Date.now(), rows: (data || []).filter(r => r.photo_credit) };
  } catch(err){
    console.error('getSpeciesWithPhotos error (non-fatal):', err.message);
    speciesCache = { at: Date.now() - 540000, rows: speciesCache.rows }; // retry in about a minute
  }
  return speciesCache.rows;
}

function keywordHit(text, kw){
  const esc = String(kw).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s-]+/g, '[\\s-]+');
  return new RegExp('(^|[^a-z])' + esc + '(s|es)?([^a-z]|$)').test(text);
}

async function matchSpeciesPhotos(text, max){
  try{
    const msg = String(text || '').toLowerCase();
    if(!msg) return [];
    const rows = await getSpeciesWithPhotos();
    const hits = [];
    for(const r of rows){
      const matched = (r.keywords || []).filter(k => keywordHit(msg, k));
      if(!matched.length) continue;
      hits.push({ r, strength: Math.max(...matched.map(k => k.length)), count: matched.length });
    }
    hits.sort((a, b) => b.strength - a.strength || b.count - a.count || (a.r.sort_order || 0) - (b.r.sort_order || 0));
    if(!hits.length) return [];
    // Only the species matched most specifically: "hawksbill turtle" is the hawksbill, not every turtle.
    const top = hits[0].strength;
    return hits.filter(h => h.strength === top).slice(0, max || 2).map(h => h.r);
  } catch(err){
    console.error('matchSpeciesPhotos error (non-fatal):', err.message);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Directions in a local voice. The ROUTE is real (Google Routes, step by step)
// and the LANDMARKS are real (named banks, churches, fuel stations etc. from
// OpenStreetMap within ~70m of each turn). The model narrates ONLY from this
// data; it never invents a landmark. Where no landmark exists at a turn, the
// step says so and the model uses distance or the road name instead.
// ---------------------------------------------------------------------------
const LANDMARK_LABEL = {
  bank: 'the bank', church: 'the church', school: 'the school', gas_station: 'the gas station',
  restaurant: 'the restaurant', bar: 'the bar', pharmacy: 'the pharmacy', police: 'the police station',
  market: 'the market', supermarket: 'the supermarket', shop: 'the shop', clinic: 'the clinic',
  hospital: 'the hospital', post_office: 'the post office', bakery: 'the bakery', cafe: 'the cafe',
  hotel: 'the hotel', junction: 'the junction', bridge: 'the bridge', roundabout: 'the roundabout',
  other: '',
};
// Google place types we accept as landmarks, mapped to our kinds.
const GOOGLE_TYPE_TO_KIND = {
  bank: 'bank', church: 'church', place_of_worship: 'church', mosque: 'church', hindu_temple: 'church',
  gas_station: 'gas_station', school: 'school', primary_school: 'school', secondary_school: 'school',
  supermarket: 'supermarket', grocery_or_supermarket: 'supermarket', convenience_store: 'shop',
  restaurant: 'restaurant', bar: 'bar', pharmacy: 'pharmacy', police: 'police', hospital: 'hospital',
  doctor: 'clinic', post_office: 'post_office', bakery: 'bakery', cafe: 'cafe', lodging: 'hotel',
};
const LANDMARK_PRIORITY = { bank: 1, church: 1, gas_station: 1, hospital: 1, police: 1, junction: 1, roundabout: 1, bridge: 1, school: 2, supermarket: 2, market: 2, hotel: 2, post_office: 2 };
const LANDMARK_RADIUS_M = 120;
const MAX_GOOGLE_LOOKUPS = 5; // per route, cost cap; results are cached forever
const MANEUVER_WORDS = {
  TURN_LEFT: 'turn left', TURN_RIGHT: 'turn right', TURN_SLIGHT_LEFT: 'bear left', TURN_SLIGHT_RIGHT: 'bear right',
  TURN_SHARP_LEFT: 'sharp left', TURN_SHARP_RIGHT: 'sharp right', UTURN_LEFT: 'u-turn', UTURN_RIGHT: 'u-turn',
  KEEP_LEFT: 'keep left', KEEP_RIGHT: 'keep right', FORK_LEFT: 'fork left', FORK_RIGHT: 'fork right',
  MERGE: 'merge', ROUNDABOUT_LEFT: 'roundabout, take the exit', ROUNDABOUT_RIGHT: 'roundabout, take the exit',
  STRAIGHT: 'continue straight', RAMP_LEFT: 'take the ramp left', RAMP_RIGHT: 'take the ramp right',
};

function metersBetween(a, b){
  const R = 6371000, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat/2)**2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng/2)**2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const cellKey = p => `${p.lat.toFixed(3)},${p.lng.toFixed(3)}`;
const landmarkSay = l => (l.kind && LANDMARK_LABEL[l.kind]) ? `${LANDMARK_LABEL[l.kind]} (${l.name})` : l.name;

// Landmarks near the given turn points, from three sources in order of trust:
// 1) the hand-curated "landmarks" table, 2) the cache of earlier Google lookups,
// 3) a capped number of fresh Google Places lookups (then cached).
async function fetchLandmarks(points){
  const out = [];
  if(!points.length) return out;
  try{
    const { data: curated } = await supabase.from('landmarks').select('name, kind, lat, lng').eq('active', true).limit(3000);
    const curatedList = curated || [];
    curatedList.forEach(l => out.push({ name: l.name, kind: l.kind, lat: l.lat, lng: l.lng, source: 'curated' }));

    // Google places saved in admin: used only while their coordinates are under 30 days old (Google's limit).
    try{
      const since = new Date(Date.now() - 30 * 86400000).toISOString();
      const { data: refs } = await supabase.from('google_place_refs').select('label, kind, lat, lng').eq('active', true).gte('coords_fetched_at', since).limit(1500);
      (refs || []).forEach(r => {
        if(r.lat == null || r.lng == null) return;
        curatedList.push({ name: r.label, kind: r.kind, lat: r.lat, lng: r.lng });
        out.push({ name: r.label, kind: r.kind, lat: r.lat, lng: r.lng, source: 'google_saved' });
      });
    }catch(e){ console.error('google_place_refs read failed (non-fatal):', e.message); }

    const uncovered = points.filter(p => !curatedList.some(l => metersBetween(p, l) <= LANDMARK_RADIUS_M));
    if(!uncovered.length) return out;

    const keys = [...new Set(uncovered.map(cellKey))];
    const cached = new Map();
    const { data: cacheRows } = await supabase.from('landmark_cache').select('cell_key, landmarks').in('cell_key', keys);
    (cacheRows || []).forEach(r => cached.set(r.cell_key, r.landmarks || []));
    cached.forEach(list => list.forEach(l => out.push({ ...l, source: 'cache' })));

    if(!GOOGLE_KEY) return out;
    const todo = [];
    const seen = new Set();
    for(const p of uncovered){
      const k = cellKey(p);
      if(cached.has(k) || seen.has(k)) continue;
      seen.add(k);
      todo.push({ k, p });
      if(todo.length >= MAX_GOOGLE_LOOKUPS) break;
    }
    await Promise.all(todo.map(async ({ k, p }) => {
      try{
        const url = `https://maps.googleapis.com/maps/api/place/nearbysearch/json?location=${p.lat},${p.lng}&radius=90&key=${GOOGLE_KEY}`;
        const res = await fetch(url);
        if(!res.ok) return;
        const data = await res.json();
        if(data.status !== 'OK' && data.status !== 'ZERO_RESULTS'){
          console.error('Landmark nearby search status:', data.status, data.error_message || '');
          return;
        }
        const found = (data.results || [])
          .filter(r => r.name && r.geometry && r.business_status !== 'CLOSED_PERMANENTLY')
          .map(r => {
            const type = (r.types || []).find(t => GOOGLE_TYPE_TO_KIND[t]);
            return type ? { name: r.name, kind: GOOGLE_TYPE_TO_KIND[type], lat: r.geometry.location.lat, lng: r.geometry.location.lng } : null;
          }).filter(Boolean).slice(0, 12);
        found.forEach(l => out.push({ ...l, source: 'google' }));
        await supabase.from('landmark_cache').upsert({ cell_key: k, landmarks: found, fetched_at: new Date().toISOString() }, { onConflict: 'cell_key' });
      }catch(e){ console.error('Landmark lookup failed:', e.message); }
    }));
  }catch(e){
    console.error('fetchLandmarks error:', e.message);
  }
  return out;
}

// ---- route line helpers: shrink Google's very detailed line before sending it
function decodePoly(str){
  const pts = []; let i = 0, lat = 0, lng = 0;
  while(i < str.length){
    for(let axis = 0; axis < 2; axis++){
      let b, shift = 0, result = 0;
      do{ b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while(b >= 0x20 && i < str.length + 1);
      const d = (result & 1) ? ~(result >> 1) : (result >> 1);
      if(axis === 0) lat += d; else lng += d;
    }
    pts.push([lat / 1e5, lng / 1e5]);
  }
  return pts;
}
function encodePoly(pts){
  let out = '', pl = 0, pg = 0;
  const enc = (v) => { v = v < 0 ? ~(v << 1) : (v << 1); let s = ''; while(v >= 0x20){ s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  for(const [la, lo] of pts){
    const a = Math.round(la * 1e5), b = Math.round(lo * 1e5);
    out += enc(a - pl) + enc(b - pg); pl = a; pg = b;
  }
  return out;
}
// Douglas-Peucker on a flat-earth approximation (fine at island scale).
function simplifyLine(pts, tolM){
  if(pts.length < 3) return pts;
  const k = 111320, cos = Math.cos(pts[0][0] * Math.PI / 180);
  const xy = pts.map(p => [p[1] * k * cos, p[0] * k]);
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while(stack.length){
    const [a, b] = stack.pop();
    let max = 0, idx = -1;
    const [ax, ay] = xy[a], [bx, by] = xy[b];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    for(let i = a + 1; i < b; i++){
      let t = len2 ? ((xy[i][0] - ax) * dx + (xy[i][1] - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(xy[i][0] - (ax + t * dx), xy[i][1] - (ay + t * dy));
      if(d > max){ max = d; idx = i; }
    }
    if(max > tolM && idx > 0){ keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
function shrinkPolyline(encoded){
  let pts = decodePoly(encoded);
  for(const tol of [6, 15, 40, 100]){
    const enc = encodePoly(simplifyLine(pts, tol));
    if(enc.length <= 12000) return enc;
  }
  return null;
}

// Live Google Maps search for places AVA's own data doesn't have. Nothing is stored; every answer
// must be shown as coming from Google Maps with its link. Only Pro-level fields are requested.
const SVG_BOX = { low: { latitude: 12.50, longitude: -61.50 }, high: { latitude: 13.40, longitude: -61.05 } };
async function searchGooglePlaces(query, island){
  if(!GOOGLE_KEY) return { note: 'Google Maps search is not configured.' };
  const q0 = String(query || '').trim().slice(0, 120);
  if(q0.length < 2) return { note: 'No search text given.' };
  const q = /svg|vincent|grenadines/i.test(q0) || (island && q0.toLowerCase().includes(String(island).toLowerCase())) ? q0 : `${q0}${island ? ', ' + island : ''}, Saint Vincent and the Grenadines`;
  try{
    const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': GOOGLE_KEY,
        'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.googleMapsUri,places.primaryTypeDisplayName,places.businessStatus' },
      body: JSON.stringify({ textQuery: q, maxResultCount: 5, locationRestriction: { rectangle: SVG_BOX } }),
    });
    if(!res.ok){ console.error('Google text search status', res.status, (await res.text().catch(() => '')).slice(0, 200)); return { note: 'Google Maps could not be reached just now.' }; }
    const data = await res.json();
    const results = (data.places || []).filter(p => p.businessStatus !== 'CLOSED_PERMANENTLY').map(p => ({
      name: p.displayName && p.displayName.text, address: p.formattedAddress || null,
      type: (p.primaryTypeDisplayName && p.primaryTypeDisplayName.text) || null, maps_url: p.googleMapsUri || null,
    })).filter(p => p.name);
    return results.length ? { results } : { note: 'Google Maps has nothing under that name in Saint Vincent and the Grenadines.' };
  }catch(e){
    console.error('searchGooglePlaces error:', e.message);
    return { note: 'Google Maps could not be reached just now.' };
  }
}

async function queryDirections(origin, destination){
  if(!GOOGLE_KEY) return { note: 'Directions are not configured.' };
  try{
    const [o, d] = await Promise.all([geocodePlace(origin), geocodePlace(destination)]);
    if(!o.location) return { note: `Could not find "${origin}" on the map. Ask the person for a better-known nearby place to start from.` };
    if(!d.location) return { note: `Could not find "${destination}" on the map. Ask the person to name it differently or give a nearby landmark.` };

    const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', 'X-Goog-Api-Key': GOOGLE_KEY,
        'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.legs.steps.distanceMeters,routes.legs.steps.navigationInstruction,routes.legs.steps.startLocation',
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: o.location.lat, longitude: o.location.lng } } },
        destination: { location: { latLng: { latitude: d.location.lat, longitude: d.location.lng } } },
        travelMode: 'DRIVE',
      }),
    });
    if(!res.ok){ console.error('Directions route failed', res.status, await res.text().catch(() => '')); return { note: 'Could not work out a route right now.' }; }
    const data = await res.json();
    const route = data.routes && data.routes[0];
    if(!route) return { note: 'No drivable route found between those two places (they may be on different islands).' };

    const rawSteps = (route.legs || []).flatMap(l => l.steps || []);
    // Keep real turns; fold the straight stretches into distance to the next turn.
    const steps = rawSteps.map(s => ({
      maneuver: s.navigationInstruction && s.navigationInstruction.maneuver,
      instruction: s.navigationInstruction && s.navigationInstruction.instructions,
      meters: s.distanceMeters || 0,
      lat: s.startLocation && s.startLocation.latLng.latitude,
      lng: s.startLocation && s.startLocation.latLng.longitude,
    }));
    const turnPoints = steps.filter(s => s.maneuver && s.maneuver !== 'DEPART' && s.lat != null).slice(0, 25);
    const landmarks = await fetchLandmarks(turnPoints);

    const mapLandmarks = [];
    const stepLm = {};
    const lines = steps.map((s, i) => {
      const near = s.lat == null ? [] : landmarks
        .map(l => ({ l, dist: metersBetween({ lat: s.lat, lng: s.lng }, l) }))
        .filter(x => x.dist <= LANDMARK_RADIUS_M)
        .sort((a, b) => ((LANDMARK_PRIORITY[a.l.kind] || 3) - (LANDMARK_PRIORITY[b.l.kind] || 3)) || (a.dist - b.dist))
        .filter((x, idx, arr) => arr.findIndex(y => y.l.name === x.l.name) === idx)
        .slice(0, 2);
      if(near.length) stepLm[i] = landmarkSay(near[0].l);
      near.forEach(x => { if(mapLandmarks.length < 12 && !mapLandmarks.some(m => m.name === x.l.name)) mapLandmarks.push({ name: x.l.name, kind: x.l.kind || 'other', lat: x.l.lat, lng: x.l.lng }); });
      const lm = near.length ? ` | landmarks right at this turn: ${near.map(x => landmarkSay(x.l)).join(', ')}` : ' | no mapped landmark at this turn';
      const dist = s.meters >= 1000 ? `${(s.meters / 1000).toFixed(1)} km` : `${Math.round(s.meters)} m`;
      const word = s.maneuver === 'DEPART' ? 'start' : (MANEUVER_WORDS[s.maneuver] || (s.maneuver || 'continue').toLowerCase());
      return `${i + 1}. ${word}: ${s.instruction || ''} | then ${dist} to the next step${lm}`;
    });
    const km = (route.distanceMeters / 1000).toFixed(1);
    const mins = Math.round(parseInt(route.duration, 10) / 60);
    const poly = route.polyline && route.polyline.encodedPolyline;
    const smallPoly = poly ? shrinkPolyline(poly) : null;
    if(poly && !smallPoly) console.error('Route line too long to send', poly.length);
    const map = smallPoly ? {
      polyline: smallPoly,
      origin: { name: String(origin).slice(0, 80), lat: o.location.lat, lng: o.location.lng },
      destination: { name: String(destination).slice(0, 80), lat: d.location.lat, lng: d.location.lng },
      landmarks: mapLandmarks,
      steps: steps.map((s, i) => ({ s, i })).filter(({ s }) => s.maneuver && s.maneuver !== 'DEPART' && s.lat != null).slice(0, 40)
        .map(({ s, i }) => ({ lat: s.lat, lng: s.lng, text: String(s.instruction || MANEUVER_WORDS[s.maneuver] || 'continue').slice(0, 120), lm: stepLm[i] || '' })),
    } : null;
    return { summary: `${origin} to ${destination}: about ${km} km, roughly ${mins} minutes by road.`, steps: lines, map };
  }catch(e){
    console.error('queryDirections error:', e.message);
    return { note: 'Could not work out directions right now.' };
  }
}

// A business asking to be listed on AVA. Saved first (so nothing is lost), then the owner is alerted on
// Telegram if ADMIN_TELEGRAM_CHAT_ID is set. Called straight from the form, never through Claude.
async function submitBusinessLead(f, ctx){
  f = f || {}; ctx = ctx || {};
  const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  if(f.website) return { ok: true };                       // hidden trap field: a bot filled it in
  const lead = {
    business_name: clean(f.business_name, 120), contact_name: clean(f.contact_name, 100), phone: clean(f.phone, 40),
    email: clean(f.email, 120), island: clean(f.island, 40), offering: clean(f.offering, 600),
  };
  if(!lead.business_name || !lead.contact_name || !lead.phone || !lead.offering){
    return { ok: false, error: 'Please fill in your business name, your name, a phone number and what you sell or offer.' };
  }
  if(lead.phone.replace(/\D/g, '').length < 7) return { ok: false, error: 'Please check the phone number.' };
  if(lead.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) return { ok: false, error: 'Please check the email address.' };
  if(f.consent !== true) return { ok: false, error: 'Please tick the box to say it is OK for the AVA team to contact you.' };
  try{
    const ipHash = ctx.ip ? crypto.createHash('sha256').update('lead|' + ctx.ip + '|' + (process.env.SUPABASE_SERVICE_ROLE_KEY || '').slice(-12)).digest('hex').slice(0, 24) : null;
    const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    if(ipHash){
      const { count } = await supabase.from('business_leads').select('id', { count: 'exact', head: true }).eq('ip_hash', ipHash).gte('created_at', dayAgo);
      if((count || 0) >= 5) return { ok: false, error: 'We already have several requests from you today. The AVA team will be in touch soon.' };
    }
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    const { data: dup } = await supabase.from('business_leads').select('id').eq('phone', lead.phone).eq('business_name', lead.business_name).gte('created_at', weekAgo).limit(1);
    if(dup && dup.length) return { ok: true, duplicate: true };
    const { error } = await supabase.from('business_leads').insert({ ...lead, email: lead.email || null, island: lead.island || null, ip_hash: ipHash });
    if(error) throw error;
    const chat = process.env.ADMIN_TELEGRAM_CHAT_ID;
    if(chat){
      await sendTelegramLead(chat, `New business wants to list on AVA\n\nBusiness: ${lead.business_name}\nContact: ${lead.contact_name}\nPhone/WhatsApp: ${lead.phone}${lead.email ? '\nEmail: ' + lead.email : ''}${lead.island ? '\nIsland: ' + lead.island : ''}\nOffers: ${lead.offering}`);
    }
    return { ok: true };
  } catch(err){
    console.error('submitBusinessLead error:', err.message);
    return { ok: false, error: 'Something went wrong sending that. Please try again in a moment.' };
  }
}

const cruiseQuery = require('./cruise-query.js');
const queryCruiseSchedule = (opts) => cruiseQuery.queryCruiseSchedule(supabase, opts);

module.exports = { rankSearchHits, searchTokens, getMenus, queryCruiseSchedule,
  queryDirections, searchGooglePlaces, findPointOfInterestByName, listDeepDives, matchSpeciesPhotos,
  queryRetailPriceDB, queryMultipleRetailPrices, queryNewsDB, queryEconomicData, queryImfData,
  queryFerrySchedule, generateLuckyNumbers, queryDirectory, queryMenuItems, queryHealthData,
  queryFuelContext, queryWeather, queryMarineConditions, queryScholarships,
  queryReferenceKnowledge, queryDeepDive, searchKnowledgeBase, queryPointsOfInterest, queryEvents, formatEventWhen, planTrip, queryTaxiFare,
  queryBusFare, querySettlementClassification, buildDeepLink,
  logProductInterest, logUnansweredQuery, queryPricedListings, requestFromBusiness, submitBusinessLead,
};
