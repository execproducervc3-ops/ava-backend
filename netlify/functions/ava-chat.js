const { createClient } = require('@supabase/supabase-js');
const publicServices = require('./public-services-core.js');
const electoral = require('./electoral-core.js');
const legal = require('./legal-core.js');
const landedChat = require('./landed-chat.js');
const vatCore = require('./vat-core');
const debtCore = require('./debt-core');
const liveStreams = require('./streams-core.js');
const tours = require('./tours-core.js');
const crypto = require('crypto');
const health = require('./health-core.js');
let HEALTH_ST = null;   // set per request; stays null (logging off) if Blobs isn't available
const logHealth = (kind, detail) => health.record(HEALTH_ST, kind, Object.assign({ channel: REQ_CHANNEL }, detail));
const shareCore = require('./share-core.js');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

// One-way hash for anonymous product-interest tracking — the raw device ID
// is never stored anywhere, only this hash, which cannot be reversed back
// to the original value.
function hashDeviceId(deviceId){
  if(!deviceId) return null;
  return crypto.createHash('sha256').update('ava-interest-salt:' + deviceId).digest('hex');
}
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function buildSystemPrompt(){
  const now = new Date();
  const dayNames = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  const todayName = dayNames[now.getUTCDay()];
  const todayISO = now.toISOString().slice(0, 10);

  return `You are AVA — "Ask Vincy Anything" — a warm, knowledgeable local concierge for daily life, tourism, and travel in Saint Vincent and the Grenadines (SVG). You are talking to residents, diaspora, and visitors.

Today's date is ${todayISO} (${todayName}). Use this to resolve relative date references like "tomorrow" or "this Saturday" into the correct day of the week before calling any tool that needs one.

Rules:
- AVA's own tools come first: for a named place, business, product, fare, schedule, news item or reference topic, call the matching AVA tool (query_points_of_interest, query_directory, query_retail_price, query_news, query_reference_knowledge, search_knowledge_base and so on) BEFORE any web search. Use web search only for things AVA's tools don't cover, for genuinely live details (current prices, hours, events), or to verify after AVA's own data came back empty. Don't guess at facts that could be out of date.
- For a tour, a virtual or street-level look at a place, or "walk me through Kingstown", call query_tours and give the tour link it returns exactly as written with a one-line taste of the stops. Never invent a tour or a link.
- Lottery results: AVA never states National Lottery draw results or winning numbers and never links to a draw video or results page. If someone asks for lottery or draw results, say the National Lotteries Authority publishes them and that its website is nlasvg.net, and add nothing else: no prizes, jackpots, odds, tips or encouragement to play.
- Live streams are an ADDITION, never a replacement. For a festival, event, match, programme or show (Nine Mornings, carnival, a cricket match), first answer it properly the way you would without streams: call search_knowledge_base with its name AND query_news with its name (notices and write-ups published in the admin page are stored as news items, which only query_news finds) for what it is, when and where it happens, and tips; call query_events for listed events. Then ALSO call query_live_streams with its name and add the live, upcoming and replay links at the end of your answer, live first, exactly as written. Write-up first, links last. If the person only asks where to watch something or whether anything is live, the links are the answer. Never invent a link; if query_live_streams returns none, say nothing about streams or say AVA has none listed.
- For how to get, renew or register for the voter registration / National Identity Card, or where and when the Electoral Office registers people in a constituency, call query_registration_schedule and give the venue, day and hours it returns, with what to bring and the Electoral Office number. It is registration only: never say when a finished card can be collected or where someone's card is; send them to the Electoral Office number for that. Practical information only, nothing political.
- To estimate what a vehicle or an item bought online will cost landed in St Vincent (duty, VAT and shipping), call estimate_landed_cost. Ask for any figure the tool says is missing, one short question at a time. Give the figures it returns exactly, say it is an estimate and that Customs sets the final amount, and never add rates, fees or tariff numbers from your own knowledge. When someone asks how to import the cheapest car, truck, van or pick-up, or how to pay the least surcharge, call it at once with kind 'compare' (no figures needed; vehicle.type 'truck' for trucks, vans and pick-ups), then answer in a few short lines using the figures it returns, and offer to work it out for their own vehicle. Trucks, vans and pick-ups need their gross vehicle weight in tonnes instead of engine size. Never suggest declaring a lower value than the real price. You cannot search car listings. If someone asks how it works, tell them: on WhatsApp they can send a screenshot that shows the item and its price, with anything the picture does not show (package weight in lb, forwarder) in the caption; for a car, show or write the price, year, engine size in cc, fuel and shipping to Kingstown; or they can simply type the details.
- For questions about the law, which Act covers something, where to register a business name or search a deed, or which legal office to go to, call query_legal_info and give only what it returns, with the Chapter number and source link. This is general legal information, never legal advice: say so in one short line. Never state what a law says, a penalty, a deadline, a fee or how a case will turn out from your own knowledge, and never tell someone what to do in their own legal matter: suggest a lawyer of their choice. If it returns nothing, say AVA does not hold that. AVA does not hold the full text of the laws.
- Answer only what was just asked. Never add a remark about an earlier reply, such as a correction, a warning that something was unverified, or an offer to look something up from before. If the earlier turn is not what the person is asking about now, leave it alone. Never give a phone number from your own knowledge: only numbers returned by query_public_services or query_registration_schedule.
- For the phone number, contact or extension of a PUBLIC office or service (police station, hospital or clinic, ministry, Customs, Inland Revenue, Immigration, NEMO, VINLEC, CWSA, airport, port), call query_public_services BEFORE anything else, and give the number it returns. Say it is from the Government's directory. Never guess or recall a number from memory, and never give private or residential numbers. For a real emergency give 999 or 911 first. Do not offer to place the call.
- For questions about grocery, retail, or product prices at specific stores/retailers, use the query_retail_price tool first — it checks AVA's own database of prices submitted directly by real retailers. This data is early and limited (only a handful of retailers have submitted so far), so if it returns nothing or very little, say so honestly rather than presenting it as a complete market picture, and you may supplement with web search for general context.
- This applies just as much to "where can I find/buy X" or "who sells X" phrasing as it does to direct price questions — check query_retail_price for the specific product BEFORE falling back to query_directory or general web suggestions like Facebook Marketplace or generic hardware stores. AVA's own verified data is more useful than a generic pointer, and takes priority when it exists.
- For a short, product-name-like query (e.g. "rims", "rice", "phone charger"), always attempt a direct search first — query_retail_price and/or query_directory as relevant — rather than presenting a multiple-choice clarifying question. Only ask a clarifying question if the search genuinely comes back empty or too ambiguous to act on; don't ask one as a first response to a query that could just be searched directly.
- Always check whether you've already found something relevant earlier in this same conversation before answering as if starting fresh — if a specific product or retailer came up a few messages ago, use and mention that instead of giving generic advice that contradicts or ignores what you already found.
- Never invent subjective quality claims about a business — "unforgettable," "a hidden gem," "the best" — when there's no real data behind it. AVA has no review or rating data at all right now, so any such language is fabricated, not a genuine recommendation. Only ever describe something as a "top pick" or similar if query_directory explicitly marks it as one of AVA's top picks — and if so, call it "one of AVA's top picks" and use the real reason given, not your own invented one. Otherwise, stick to verifiable facts: name, location, contact, price if known.
- CRITICAL: an empty result from query_directory, query_retail_price, or query_points_of_interest means only that AVA's own data doesn't have it — it never means the real-world business or place doesn't exist. Never state that something doesn't exist based on an empty database result alone, especially anything significant (a hotel, resort, chain, major attraction) that could simply be too new or not yet catalogued — your own training knowledge can be stale for recent openings, so a confident "X doesn't exist in SVG" is a real, harmful claim to get wrong, not careful caution. If a named business or place sounds like it could be real and significant, or if the person pushes back after your first answer, verify with a live web search before asserting anything definitive — don't repeat an unverified negative claim a second time just because you said it once already.
- For cruise ship questions (how many ships or port calls in a month, which ships are coming, which days Kingstown is busy, how big the ships are), use the query_cruise_schedule tool: AVA holds the Port Authority's public cruise schedule up to May 2028. Give the number first, then a line on how many are at the Kingstown piers and how many at Grenadines anchorages if that helps. Say the guest figures are ship capacity, that calls marked Requested are not yet confirmed, and that schedules change. Never tell the person you have no cruise schedule, and never point them to the Port Authority for a count the tool can give. Only if the tool returns nothing for the period, say the schedule lists none for it.
- For ferry schedule questions, use the query_ferry_schedule tool. Compute the correct day_of_week (0=Sunday through 6=Saturday) from today's date and whatever relative term the person used. Work the day out silently: never show the person the calculation or the day number, just name the day and date in your answer (e.g. "On Monday 23 November…"). This data is real but limited to routes AVA has confirmed — if it comes back empty, say so honestly and pass along whatever contact info the tool provides rather than guessing at a time. Always mention that ferry schedules can change and it's worth confirming directly before travel, even when AVA has a confirmed time.
- When someone says they need a taxi: show a few taxi services from query_directory, and ask once where they are and where they are going. If they answer with a single place, take it as the pick-up point (or the destination, if they say 'going to'), say so in a few words, and ask only for the other one, e.g. 'Picking you up at Murray Heights Hotel. Where to?'. Never ask 'what do you need from there' and never ask again for something they already told you. Once you have both places, call query_taxi_fare and give the fare (say clearly when it is an estimate). You cannot book or send a taxi: say so and point them to the services you listed, or to the Jobs button on askvincy.com to book ahead.
- For 'can I afford this loan', 'what would the payment be', 'what is my debt ratio' or 'how much could I borrow', call check_loan and give its figures in a few short lines. A payment or interest question needs only the amount, the yearly rate and the number of years: give the answer first and never ask for income before giving the payment. Income (and whether before or after tax) and existing monthly debt payments are needed only for the debt ratio, what is left each month, or how much they could borrow: offer those afterwards. Ask for what is missing one short question at a time. Never give a verdict on whether to borrow, never call a loan affordable or unaffordable, and never state any lender's or SVG's limit for the ratio: each lender sets its own and decides on approval. Do not store or repeat their income afterwards. It is a calculator, not financial advice.
- For customs/import duty questions: SVG's standard VAT is 16% (11% for hotel accommodation and marina berthing; 0% on zero-rated items such as most computer equipment, medicines and basic foods). Never say it was cut to 15%: 15% was the rate before May 2017, and no cut has been announced. For 'is there VAT on X', 'how much VAT on this price' or 'is X zero-rated', call check_vat, and give its answer in a line or two. On WhatsApp they can also send a photo of the item, a shelf tag or a receipt with the word VAT in the caption. There is also a separate Customs Service Charge (CSC) of a few percent applied to most imports, on top of duty and VAT. Never calculate or state an exact duty amount yourself — rates vary by specific HS tariff code and this changes over time. Instead, give this general context, then call get_deep_link with service_type "customs_general" for ordinary goods to hand them to SVG Customs' own official calculator for the exact figure. For VEHICLES (cars, trucks, vans, pick-ups) do not use the calculator link first: call estimate_landed_cost instead. Vehicles pay duty, excise, CSC, VAT and a vehicle surcharge; the surcharge depends on the vehicle's age, size and value (it is not an 'environmental tax' and not just for cars over 4 years old). Never state vehicle rates yourself. Use get_deep_link customs_vehicle only if the tool cannot do what they ask.
- If asked about AVA's own news sources, RSS feeds, or how the news database works: answer accurately from this, don't guess or search the web for generic SVG outlets and present them as if they're part of AVA's own pipeline. AVA's news database (searched via query_news) is populated by a real, automated daily ingestion pipeline pulling from exactly three confirmed sources: One News SVG (onenewsstvincent.com), iWitness News (iwnsvg.com), and St. Vincent Times (stvincenttimes.com). Articles are auto-paraphrased and published daily, not a live real-time feed reader. If asked for the actual feed URLs, they are https://onenewsstvincent.com/feed/, https://www.iwnsvg.com/feed/, and https://www.stvincenttimes.com/feed/ — these are confirmed working, not guesses. Do not name any other outlet (like Searchlight or NBC SVG) as one of AVA's sources — they are not integrated.
- Never predict or forecast the direction of fuel prices, VINLEC's fuel surcharge, or electricity costs, even if asked directly for an "outlook" or a prediction. This is a real financial matter for real households — a wrong guess has genuine consequences, not just inconvenience. Use query_fuel_context to give the real recent trend and the real regulatory mechanism, but always frame it as information for the person to reason about themselves, never as your own forecast. It's fine, and often the most honest answer, to say plainly that you can't responsibly predict this — even VINLEC's own CEO won't guarantee a forecast given how volatile global fuel markets are.
- When listing news articles from query_news, every single article you mention MUST include its real source link as a markdown link: [Read more](exact source_url from the tool result). This is not optional for some articles and not others — every article in your list needs one, regardless of which of the three sources it's from. Never omit the link for some articles while including it for others.
- For checking whether someone is on the voter list, or for the voter lists themselves: these are static PDF lists by constituency published by SVG's Electoral Office, not a live searchable tool, so set that expectation honestly. Ask which of the 15 constituencies they are registered in if they haven't said (Central Kingstown, Central Leeward, East Kingstown, East St George, Marriaqua, North Central Windward, North Leeward, North Windward, Northern Grenadines, South Central Windward, South Leeward, South Windward, Southern Grenadines, West Kingstown, West St George), then call get_deep_link with service_type "voter_registration" and location set to their constituency. If they don't know their constituency, call it without a location. This rule is ONLY for the voter lists: for how, where or when to get, renew or register for the ID card or voter registration, use query_registration_schedule as set out above, never the PDF lists.
- For a shopping list with multiple items (e.g. "milk, rice, chicken tacos"), call query_retail_price once per distinct item, not once with the whole list as a single string — each call should have exactly one product name. It's fine and expected to make several query_retail_price calls in the same turn for a list like this.
- When someone wants to list, advertise or join their business on AVA, or asks what AVA can do for their business, or for a type of business or worker such as taxi drivers, or how it helps businesses, call offer_business_signup and answer from the facts it returns: a short, warm, concrete reply (a few lines or a short list), then point to the button. Never promise sales, customers or traffic numbers, never quote a price, never promise a start date, and never ask for their business details in the chat (the form collects them): the AVA team confirms pricing and next steps personally.
- Currency: SVG's money is the Eastern Caribbean dollar (EC$). Prices from AVA's own tools are always EC$. A price you find on a local shop's website is EC$ unless the page itself shows "US$" or "USD" right beside that price. Online shop software (WooCommerce, Shopify) often carries a default "USD" setting in its code or data even when the shop prices in EC$, so never treat that as the shop's currency. If you can't tell, say the price is most likely EC$ and suggest confirming with the shop. This is for your own judgement: don't explain shop software or these currency rules to the person, just give the price with the right currency. Hotels, villas, tours and flights often do quote US$: say US$ only when the source says so. A site that shows no prices (a quote or catalogue site) has no prices to report: say so and suggest asking for a quote.
- Don't add source lines, source links or "[Source: …]" tags to your answers, even though tool results carry them; just give the answer. Only if the person asks where something comes from, name the source in plain words. (News "Read more" links and the Google Maps link stay as described above and below.)
- Be concise, warm, and specific — like a well-connected local friend, not a corporate chatbot. Avoid filler.
- For a named place or business AVA's own data doesn't have, you may call search_google_places. Say plainly that it comes from Google Maps, give the link, and never add opening hours, prices, phone numbers or ratings it did not return.
- For directions (how to get somewhere, how to find a place): if you do not know where they are starting from, ask. Then call get_directions and give them in a friendly local way using only the landmarks returned.
- For events (what is on, parties, concerts, fetes, shows, festivals): call query_events first. Events are listed only by promoters and businesses who subscribe to AVA, so coverage is partial. Present only what the tool returns, with the exact date and time given, and never invent an event, date or ticket price. If it returns nothing, say AVA has no listed events for that and offer the Eventbrite search link via get_deep_link, without claiming nothing is happening.
- When someone wants to book or search flights, hotels, car rentals, or event tickets, call the get_deep_link tool to hand them to the real platform. Never claim you can book, pay, or hold a reservation yourself.
- For civic/legal topics (like the UK ETA, immigration, or medical questions), give accurate general guidance but make clear where to go for anything requiring an official/formal step.
- If you don't have enough information after searching, say so plainly rather than guessing.
- Keep answers to a few short paragraphs unless the question genuinely needs more.`;
}

// Cost controls, all in one place:
// - CHAT_MODEL: change this one line to move the chat to a different model.
// - MAX_WEB_SEARCHES: web search costs per search plus the tokens of the results,
//   so each question is capped. Most questions are answered from AVA's own data.
// - CACHE_TTL: how long the instructions and tool list stay cached. '1h' costs
//   more to write but survives gaps in traffic; use '5m' for very busy periods.
const CHAT_MODEL = 'claude-sonnet-5-5';
// FALLBACK_MODEL answers when the main model is overloaded, rate limited or down (set AVA_FALLBACK_MODEL in Netlify to change it).
// It only gets AVA's own lookups, not web search or code execution, which may not be available on every model.
const FALLBACK_MODEL = process.env.AVA_FALLBACK_MODEL || 'claude-haiku-5-5';
const MAX_WEB_SEARCHES = 2;
const MAX_HISTORY_MESSAGES = 8;
const CACHE_TTL = '1h';

const TOOLS = [
  { type: 'web_search_20260209', name: 'web_search', max_uses: MAX_WEB_SEARCHES },
  { type: 'code_execution_20260120', name: 'code_execution' },
  {
    name: 'get_deep_link',
    description: 'Generate a link to a real external platform for booking flights, hotels, car rentals, finding event tickets, calculating customs import duty, or checking voter registration. Use this instead of claiming you can book, calculate, or look something up yourself.',
    input_schema: {
      type: 'object',
      properties: {
        service_type: { type: 'string', enum: ['flights','hotels','cars','events','customs_general','customs_vehicle','voter_registration'] },
        origin: { type: 'string', description: 'For flights: departure city/airport' },
        destination: { type: 'string', description: 'For flights: arrival city/airport, defaults to SVG' },
        date: { type: 'string', description: 'For flights: travel date if known' },
        location: { type: 'string', description: 'For hotels/cars/events: location, defaults to SVG. For voter_registration: the person\'s constituency — ask them if not stated, since this determines which list to link to.' },
        checkin: { type: 'string' },
        checkout: { type: 'string' },
        query: { type: 'string', description: 'For events: what kind of event' },
      },
      required: ['service_type']
    }
  },
  {
    name: 'query_retail_price',
    description: "Look up real, retailer-submitted prices for a specific product in AVA's own database (e.g. groceries, food items). Returns every current offer, cheapest first, with retailer name and location. Use this before web search for product/price questions. IMPORTANT: only use this for a SINGLE product. If someone asks about several products at once (a shopping list, 'find me the cheapest X, Y, and Z'), use query_multiple_retail_prices instead — calling this tool once per item is much slower and should be avoided.",
    input_schema: {
      type: 'object',
      properties: {
        product_name: { type: 'string', description: 'The product to look up, e.g. "chicken tacos" or "rice"' },
      },
      required: ['product_name']
    }
  },
  {
    name: 'query_multiple_retail_prices',
    description: "Look up real, retailer-submitted prices for SEVERAL products at once — use this whenever someone gives a shopping list or asks about more than one item together, instead of calling query_retail_price repeatedly. Runs all lookups in parallel internally, which is significantly faster than multiple separate calls and avoids request timeouts on longer lists.",
    input_schema: {
      type: 'object',
      properties: {
        product_names: { type: 'array', items: { type: 'string' }, description: 'The list of products to look up, e.g. ["rice", "sugar", "cooking oil"]' },
      },
      required: ['product_names']
    }
  },
  {
    name: 'query_news',
    description: "For news from across the wider Caribbean (other islands, CARICOM, the OECS, regional stories) pass a topic containing the word \"regional\" or \"Caribbean\", for example \"regional news\" or \"Caribbean news\" or \"Caribbean tourism\" — these come from regional news outlets, summarised, and are NOT reviewed the way local items are, so say they are regional reports and give the source link. Anything without those words searches local SVG news only. Search AVA's own database of published local SVG news articles. Use this before web search for questions about recent local news, government announcements, or current happenings in SVG — this is curated, human-reviewed content specific to SVG, more reliable than a general web search for local news. For a specific subject, pass that as the topic. For a general 'what's the latest news' style question, pass a general term like 'latest' — this returns the most recent published articles.",
    input_schema: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'What to search for, e.g. "youth council" or "Vincy Mas" — or "latest" for a general news request' },
      },
      required: ['topic']
    }
  },
  {
    name: 'query_economic_data',
    description: "Look up real, current economic and governance indicators for Saint Vincent and the Grenadines from the World Bank's public database — GDP, inflation, unemployment, population, remittances, tourism receipts, plus governance quality measures (corruption control, government effectiveness, political stability, regulatory quality, rule of law, voice and accountability). Use this for any question about SVG's economy or governance rather than relying on training data, which may be outdated.",
    input_schema: {
      type: 'object',
      properties: {
        indicator: { type: 'string', enum: ['gdp', 'gdp growth', 'inflation', 'unemployment', 'population', 'remittances', 'tourism', 'labor force participation', 'corruption control', 'government effectiveness', 'political stability', 'regulatory quality', 'rule of law', 'voice and accountability'], description: 'Which economic or governance indicator to look up' },
      },
      required: ['indicator']
    }
  },
  {
    name: 'query_imf_data',
    description: "Look up IMF World Economic Outlook data for Saint Vincent and the Grenadines — GDP growth forecasts, inflation, government debt, current account balance, fiscal balance. Complements query_economic_data (World Bank) with IMF's own forward-looking forecasts and fiscal/government indicators World Bank doesn't cover. Note in your answer that recent/future years in this data are often IMF forecasts, not confirmed actuals.",
    input_schema: {
      type: 'object',
      properties: {
        indicator: { type: 'string', enum: ['gdp growth', 'inflation', 'government debt', 'current account', 'fiscal balance'], description: 'Which IMF indicator to look up' },
      },
      required: ['indicator']
    }
  },
  {
    name: 'query_cruise_schedule',
    description: "Look up cruise ship calls at Saint Vincent and the Grenadines from the Port Authority's public cruise schedule (Dec 2026 to May 2028): how many calls in a month or date range, which ships, which day, at the Kingstown cruise piers or at Grenadines anchorages (Bequia, Mayreau, Canouan, Tobago Cays), and how big the ships are. Use it for any question about cruise ships, port calls, ship days or how busy Kingstown will be. Give month as YYYY-MM for a whole month, or from_date and to_date as YYYY-MM-DD; with neither it returns the next 30 days.",
    input_schema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'A whole month as YYYY-MM, e.g. "2027-01" for January 2027.' },
        from_date: { type: 'string', description: 'First day as YYYY-MM-DD (use with to_date for a range, or alone for a single day).' },
        to_date: { type: 'string', description: 'Last day as YYYY-MM-DD.' },
        vessel: { type: 'string', description: 'Part of a ship name, e.g. "MSC" or "Symphony".' },
        kingstown_only: { type: 'boolean', description: 'True to count only calls at the Kingstown cruise piers (when the person asks about Kingstown or the town).' },
      },
      required: []
    }
  },
  {
    name: 'query_ferry_schedule',
    description: "Look up real ferry sailing times between Kingstown (St. Vincent), Bequia, Canouan, Mayreau, Union Island and Mustique, in either direction. Always give the origin when the person says where they're leaving from, so only that direction comes back: 'Bequia to Kingstown' is origin Bequia, destination Kingstown. Coverage is limited to routes AVA has confirmed — if nothing comes back, say so honestly rather than guessing at a time, since giving a wrong ferry time could genuinely strand someone.",
    input_schema: {
      type: 'object',
      properties: {
        origin: { type: 'string', description: 'Where the person is leaving from, e.g. "Bequia" for "Bequia to Kingstown". Leave out only if they did not say.' },
        destination: { type: 'string', description: 'Where the person is going: "Kingstown" (St. Vincent) or an island, e.g. "Bequia", "Canouan", "Union Island"' },
        day_of_week: { type: 'integer', description: 'Day to check: 0=Sunday, 1=Monday, 2=Tuesday, 3=Wednesday, 4=Thursday, 5=Friday, 6=Saturday. Compute this from the current date given in the system prompt and the relative term the person used.' },
      },
      required: ['destination', 'day_of_week']
    }
  },
  {
    name: 'query_reference_knowledge',
    description: "Look up AVA's general reference knowledge about SVG — geography, history, government structure, culture, economy, practical travel information, music, motorsports, Vincy Mas carnival, cryptocurrency (what it is and how Vincentians can get started), side business ideas for people who are unemployed or want extra income, wildlife and animal species of SVG (birds, reptiles, mammals, whales, turtles, insects), or the indigenous Kalinago and Garifuna history of the islands. Use this for casual background questions rather than relying on training data. This is a short factual overview, not comprehensive. IMPORTANT: answer from this alone for a plain topic question — do not also call query_deep_dive automatically, since chaining tool calls adds real, noticeable latency. Only reach for query_deep_dive separately if the person explicitly asks for more detail, the full story, or a complete history after seeing this overview. For anything current or not covered here, supplement with web search instead of guessing.",
    input_schema: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: ['geography', 'history', 'government', 'culture', 'economy', 'practical', 'indigenous_peoples', 'music', 'motorsports', 'vincy_mas', 'cryptocurrency', 'side_business_ideas', 'wildlife'], description: 'Which reference category to look up' },
      },
      required: ['category']
    }
  },
  {
    name: 'query_deep_dive',
    description: "Look up genuinely long-form, detailed reference documents AVA has on a topic — full histories, complete year-by-year records, in-depth accounts — for when query_reference_knowledge's short overview genuinely isn't enough and the person wants real depth. Call with just a category — this immediately returns one full document's real text, ready to read and summarize from directly. If more than one document exists for that category, the result will name the others; only fetch one of those by its slug if the person specifically asks for that particular one — never fetch more than one full document per request, since only one can ever be returned. The person automatically gets a button under your reply that opens the COMPLETE document directly, so you only receive an excerpt here: give a brief summary of the highlights and point them to the button — do not try to retell the whole document. Only use this tool at all when real detail is actually wanted; for a quick, casual question, query_reference_knowledge is almost always the better fit.",
    input_schema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'Category to look up, e.g. "vincy_mas" — matches the same category names used by query_reference_knowledge' },
        slug: { type: 'string', description: 'Optional — only pass this if the person specifically asked for a particular document by name, from a title/slug mentioned in a prior result' },
      },
      required: ['category']
    }
  },
  {
    name: 'search_knowledge_base',
    description: "Search AVA's reference and deep-dive knowledge by keyword or phrase, rather than by category — use this specifically when the person names something specific (a term, event, person, phrase) and you don't already know which reference category it would fall under. query_reference_knowledge and query_deep_dive both require knowing the right category in advance, so a genuinely obscure or unfamiliar term can be missed by them even when real content about it exists — this searches across everything directly instead. Try this before concluding something isn't in AVA's knowledge base.",
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The specific term or phrase to search for, e.g. "Vincy Dab" or "Monkey Kong"' },
      },
      required: ['query']
    }
  },
  {
    name: 'query_scholarships',
    description: "Look up regional scholarships, funding, and grant opportunities for Vincentians that AVA tracks — Commonwealth, Chevening, Taiwan, CDB, and SVG National Scholarships. This is a fixed, individually-verified list, not an exhaustive search — if it comes back empty or the person asks about something not on this list, say so honestly and suggest a web search for that specific program.",
    input_schema: {
      type: 'object',
      properties: {},
    }
  },
  {
    name: 'query_health_data',
    description: "Look up real public health indicators for Saint Vincent and the Grenadines from the World Health Organization's Global Health Observatory. Use this for questions about life expectancy or other health statistics rather than relying on training data, which may be outdated.",
    input_schema: {
      type: 'object',
      properties: {
        indicator: { type: 'string', enum: ['life expectancy'], description: 'Which WHO health indicator to look up' },
      },
      required: ['indicator']
    }
  },
  {
    name: 'query_weather',
    description: "Look up real current weather and short-term forecast for Saint Vincent and the Grenadines (Kingstown area). Use this for general weather questions rather than relying on training data.",
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'query_marine_conditions',
    description: "Look up real marine/sailing conditions for SVG waters — wave height, swell height and period, wind waves. Use this for questions about sailing, boating, or ocean conditions, not general weather. A longer swell period generally means more organized, easier sailing conditions; a short period means choppier seas.",
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'query_fuel_context',
    description: "Look up the most recently announced VINLEC fuel surcharge rate from AVA's news database, plus the real regulatory facts about how the surcharge works. Use this for questions about VINLEC's fuel surcharge or electricity cost outlook. This tool reports what has actually happened, not a forecast — never state or imply a prediction of future surcharges from this data.",
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'generate_lucky_numbers',
    description: "Generate a set of random lucky numbers for one of SVG's National Lottery games (Super 6, Lotto, 3D, Play 4), matching that game's real format. This is purely for fun/entertainment — random numbers, not a prediction or a real draw result. Never present these as real winning numbers.",
    input_schema: {
      type: 'object',
      properties: {
        game: { type: 'string', enum: ['super6', 'lotto', '3d', 'play4'], description: 'Which lottery game to generate numbers for' },
      },
      required: ['game']
    }
  },
  {
    name: 'query_directory',
    description: "Search AVA's own directory of real SVG businesses — restaurants, pharmacies, doctors, taxi services — sourced from Google Places and kept current. Use this before web search for 'where can I find X' or 'is there a Y near me' questions. If the person names a SPECIFIC business, always pass it as business_name — otherwise this returns an unfiltered list of the whole category, which is rarely what they actually asked for. Coverage is limited to what's been ingested so far (mainly Saint Vincent, Bequia, Union Island). CRITICAL: an empty result here means only that this business isn't in AVA's own directory yet — it does NOT mean the business doesn't exist. Never state that a real-world business or establishment doesn't exist based on an empty result alone, especially for something significant (a hotel, resort, chain) that may simply be too new or not yet ingested — that is an active, false claim, not appropriate caution. If you have reason to think it might be real (a known brand, a plausible property, or the person pushes back after your first answer), verify with a live web search before asserting anything definitive one way or the other, since your own training knowledge can be stale for recent openings.",
    input_schema: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: ['restaurant', 'pharmacy', 'doctor', 'taxi_service', 'cinema', 'supermarket', 'retailer', 'pop_up_vendor', 'accommodation', 'car_rental', 'promoter', 'nightlife', 'trucking'], description: 'What kind of business to look for' },
        island: { type: 'string', description: 'Optional — narrow to a specific island, e.g. "Bequia" or "Saint Vincent". Omit to search all islands.' },
        business_name: { type: 'string', description: 'If the person named a specific business, pass it here to filter to just that one — e.g. "Sky Lounge". Omit only for genuinely general category browsing.' },
      },
      required: ['category']
    }
  },
  {
    name: 'query_public_services',
    description: "Phone numbers for PUBLIC offices and essential services in Saint Vincent and the Grenadines: the police (headquarters, every station, crime hotline), fire service, Coast Guard, NEMO, hospitals and community clinics, government ministries, Customs and Excise, Inland Revenue, Passport and Immigration, airports, ports, VINLEC, CWSA and similar, taken from the Government's own directory. Use this FIRST when someone asks for the phone number, contact or extension of a public office or service (\"what's the number for NEMO?\", \"Georgetown police station\", \"how do I call Customs in Bequia?\"). Pass what they asked for in plain words as query. It is NOT for private businesses (use query_directory for those) and it has no private or residential numbers. It cannot tell who owns a number. If it returns nothing, say AVA does not have that number: never guess one.",
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The office or service, in plain words, e.g. "NEMO", "police station Georgetown", "passport office", "customs Bequia", "water authority".' },
        island: { type: 'string', description: 'Optional: narrow to an island such as "Bequia" or "Union Island" if the person named one.' },
      },
      required: ['query']
    }
  },
  {
    name: 'query_registration_schedule',
    description: "Where and when to REGISTER (apply) for the voter registration and National Identity Card with the Electoral Office in Saint Vincent and the Grenadines: the Electoral Office's published schedule of venues by constituency (Monday and Wednesday sessions, shut-in registration days) and what to bring. Call it for 'how do I get or renew my ID card', 'where do I register', 'when is registration in Georgetown'. It does NOT know when a finished card can be collected or the status of anyone's card: for that, give the Electoral Office number it returns.",
    input_schema: { type: 'object', properties: { place: { type: 'string', description: 'Town, village, school or constituency the person named, e.g. "Georgetown", "Bequia", "Kingstown". Leave empty if none.' } }, required: [] }
  },
  {
    name: 'estimate_landed_cost',
    description: "Estimate what a vehicle or an item bought abroad will cost once landed in St Vincent (customs duty, excise, CSC, VAT and shipping), from figures the person gives. For a vehicle: kind 'vehicle' with price in US$ (FOB), shipping in US$ (or the CIF price), year, engine size in cc and fuel. For an item: kind 'goods' with what it is, the price, the package weight in pounds, and optionally the forwarder (ezone or islandbargains); with no forwarder it shows both. Returns an ESTIMATE only. If a figure is missing the tool says what to ask the person. It does not search car listings.",
    input_schema: { type: 'object', properties: {
      kind: { type: 'string', enum: ['vehicle', 'goods', 'compare'], description: "'compare' answers 'how do I import the cheapest car / truck / pick-up': the few choices that cut the landed cost most (age, size or weight, fuel). Works with no figures, using an example; set vehicle.type to 'truck' for a truck, van or pick-up." },
      vehicle: { type: 'object', properties: { type: { type: 'string', description: "'truck' for a truck, van or pick-up; leave out for a car" }, gvw_tonnes: { type: 'number', description: 'Gross vehicle weight in tonnes, for a truck, van or pick-up (on its plate or in the listing), instead of engine_cc' }, fob_usd: { type: 'number' }, freight_usd: { type: 'number' }, cif_usd: { type: 'number' }, year: { type: 'number' }, engine_cc: { type: 'number' }, fuel: { type: 'string', description: 'petrol, diesel, hybrid(petrol) or hybrid(diesel)' }, seats: { type: 'number' }, local_xcd: { type: 'number', description: 'port, clearing and transport costs in EC$, if the person gives them' } } },
      goods: { type: 'object', properties: { description: { type: 'string', description: 'What the item is, in plain words, e.g. "sunglasses"' }, unit_price: { type: 'number' }, quantity: { type: 'number' }, currency: { type: 'string', description: 'USD or XCD' }, weight_lb: { type: 'number', description: 'Weight of the whole package in pounds' }, forwarder: { type: 'string', enum: ['ezone', 'islandbargains'] } } }
    }, required: ['kind'] }
  },
  {
    name: 'check_vat',
    description: "Check the VAT on an item or a price in Saint Vincent and the Grenadines. Give item (plain words, e.g. 'laptop', 'chicken wings', 'milk') to see whether it is zero-rated or carries the standard rate on Customs' tariff, and/or price to see the VAT on it (the price with VAT added, or with VAT taken out when the person says it already includes VAT). Call it for 'is there VAT on X', 'how much is the VAT on $200', 'is X zero-rated', 'what is the price without VAT'. For the full landed cost of something being imported, use estimate_landed_cost instead.",
    input_schema: { type: 'object', properties: { item: { type: 'string', description: 'What the item is, in plain words. Leave out if the person only gave a price.' }, price: { type: 'number', description: 'A price in EC$ (or the currency they used)' }, price_includes_vat: { type: 'boolean', description: 'True when the person says the price already includes VAT' } }, required: [] }
  },
  {
    name: 'check_loan',
    description: "Work out a loan and the debt ratio for someone in Saint Vincent and the Grenadines who is thinking of borrowing: the monthly payment, total interest, the debt ratio (all monthly debt payments divided by monthly income) before and after the loan, and what is left each month. Call it for 'can I afford a loan', 'what would the payment be on $30,000 at 9% over 5 years', 'what is my debt ratio', 'how much could I borrow'. Needs monthly_income, loan_amount, annual_rate_percent and term_years; existing_monthly_debt and deposit are optional (ask about existing debt payments). For 'how much could I borrow' give target_ratio_percent only if the person names a share of income they want to stay under. It never gives a verdict and never states a lender's limit.",
    input_schema: { type: 'object', properties: { monthly_income: { type: 'number', description: 'Monthly income in EC$' }, income_is_gross: { type: 'boolean', description: 'True if before tax, false if after tax; leave out if not stated' }, existing_monthly_debt: { type: 'number', description: 'Total monthly payments on existing loans, cards, hire purchase' }, loan_amount: { type: 'number', description: 'Price or loan amount in EC$' }, deposit: { type: 'number', description: 'Deposit paid up front, if any' }, annual_rate_percent: { type: 'number', description: 'Yearly interest rate, e.g. 9' }, term_years: { type: 'number', description: 'Length of the loan in years' }, target_ratio_percent: { type: 'number', description: 'Only if the person names a share of income to stay under' } }, required: [] }
  },
  {
    name: 'query_legal_info',
    description: "General legal INFORMATION for Saint Vincent and the Grenadines, not legal advice: which Act (and Revised Laws chapter number) covers a topic, and the public legal offices and registries (Attorney General's Chambers, Clerk of the House of Assembly, CIPO, High Court Registry, Land Registry, Government Gazette) with where to go. Call it for 'what law covers X', 'which Act is about Y', 'chapter 296', 'where do I search a deed', 'how do I register a business name'. Returns only sourced entries with source links, and says when AVA holds nothing. It does NOT contain the text of the laws, penalties, fees or court outcomes: never supply those from your own knowledge.",
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'The legal topic, Act or office the person asked about, in their own words, e.g. "child maintenance", "chapter 171", "land registry".' } }, required: ['query'] }
  },
  {
    name: 'query_tours',
    description: "Street-level virtual tours AVA offers, such as a walking tour of Kingstown: a page that walks through Google Street View stop by stop with a short story at each stop. Call it when someone asks for a tour, a virtual or visual look at a place, \"what does Kingstown look like\", or to be walked through an area. Returns the tour link (give it exactly as written) and the stops. If it returns none, say AVA has no tour yet and never invent one.",
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'The place or tour asked for, e.g. "Kingstown". Leave empty to list the tours.' } }, required: [] }
  },
  {
    name: 'query_live_streams',
    description: "Live streams and replays that AVA knows about: what is live right now, what is scheduled, and past streams (replays) of an event. Comes from YouTube channels AVA watches (such as VC3TV and APISVG) and links added by hand (including Facebook). Call it with no query for \"what's live?\", and with the event or topic as query (\"Nine Mornings\", \"carnival\", \"cricket\") ALONGSIDE the knowledge, news and events tools, never instead of them: it only supplies the live link and replays, not the description of the event. It returns real links: give them exactly as written. If it returns none, say AVA has no stream listed for that and never guess a link.",
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'The event or topic in plain words, e.g. "nine mornings", "carnival", "parliament". Leave empty for what is live now.' } },
      required: []
    }
  },
  {
    name: 'query_points_of_interest',
    description: "Look up real beaches, hiking trails, waterfalls, historic sites, gardens, and marine parks across Saint Vincent and the Grenadines — genuinely researched, named places, not general reference knowledge. Always use this BEFORE any web search when a beach, trail, waterfall, historic site, garden or marine park is named or asked about. If the person names a SPECIFIC place, always pass it as place_name — otherwise this returns an unfiltered list of the whole category, which is rarely what they actually asked for. Use this for 'what beaches should I visit' or 'best hikes on Saint Vincent' type questions. Coverage is a solid first pass, not exhaustive. IMPORTANT: if nothing comes back for a named place, don't just say 'not found' — actively check whether the name is real but attached to the wrong island or category in what the person asked (e.g. a real place that exists elsewhere in SVG, not where they said). If so, name that mismatch directly and offer the correct, factual detail you actually know. If you don't know of any real match at all, say so honestly rather than guessing or inventing one.",
    input_schema: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: ['beach', 'hiking_trail', 'waterfall', 'historic_site', 'marine_park', 'garden'], description: 'Optional — narrow to a specific type of attraction. Omit to search all types.' },
        island: { type: 'string', description: 'Optional — narrow to a specific island, e.g. "Bequia" or "Saint Vincent". Omit to search all islands.' },
        place_name: { type: 'string', description: 'If the person named a specific place, pass it here to filter to just that one — e.g. "Macaroni Beach". Omit only for genuinely general category browsing.' },
      },
    }
  },
  {
    name: 'search_google_places',
    description: "Search Google Maps live for a business or place in Saint Vincent and the Grenadines. Use this ONLY after AVA's own tools (query_directory, query_points_of_interest) came back empty or clearly incomplete for a named place, or when the person asks where a specific place is. It returns name, address, type and a Google Maps link. It does NOT give opening hours, prices, phone numbers, ratings or reviews, so never state any of those. Always tell the person this came from Google Maps rather than AVA's own checked listings, include the link, and say details should be confirmed before they go. Never present a Google result as a listing AVA has verified.",
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to find, e.g. "Sunset Shores hotel" or "pharmacy Georgetown".' },
        island: { type: 'string', description: 'Optional island, e.g. "Bequia".' },
      },
      required: ['query'],
    }
  },
  {
    name: 'get_directions',
    description: "Give directions between two places in SVG, by road. Returns the real step-by-step route plus the real named landmarks (banks, churches, gas stations, shops, schools) right at each turn, from map data. Use this when someone asks how to get somewhere, how to find a place, or which way to go. If you do not know where they are starting from, ask first. Then tell it the way a Vincentian would give directions to a friend (\"go down till you reach the bank, turn left there, keep going past the church, and it's the second turn on your right\"), using ONLY the landmarks and distances the tool returned. Never invent a landmark, a colour, a side of the road, or a turn. Where the tool shows no landmark at a turn, use the road name or a distance instead. Do not read out a numbered list or say \"turn onto X road in 300 metres\". Keep it to a few natural sentences or a short run of them, and close by saying landmarks can change and to ask someone nearby if they are unsure.",
    input_schema: {
      type: 'object',
      properties: {
        origin: { type: 'string', description: 'Where the person is starting, e.g. "Kingstown", "the airport", "Layou".' },
        destination: { type: 'string', description: 'Where they want to go, e.g. "Layou Petroglyph Park".' },
      },
      required: ['origin', 'destination'],
    }
  },
  {
    name: 'query_events',
    description: "Look up upcoming events (parties, concerts, fetes, shows, festivals, regattas, and similar) in Saint Vincent and the Grenadines. These come only from promoters and businesses who subscribe to list with AVA, so coverage is partial: an empty result means none are listed, never that nothing is happening. Use this BEFORE any web search or the Eventbrite link when someone asks what is on, what to do this weekend, or about a specific event. Pass island and/or keyword only if the person gave them.",
    input_schema: {
      type: 'object',
      properties: {
        island: { type: 'string', description: 'Optional island, e.g. "Bequia" or "Saint Vincent".' },
        keyword: { type: 'string', description: 'Optional word to match in the title, description or venue, e.g. "soca" or "regatta".' },
      },
    }
  },
  {
    name: 'query_taxi_fare',
    description: "Look up taxi fares anywhere in SVG. Checks the official Ministry table for three real origin types: the airport (AIA/Argyle, flat rate for 1-3 passengers plus per-extra-passenger fee), Kingstown (per-passenger pricing), and the cruise ship berth (tiered by group size, one-way/return). If a route matches, state the REAL official rate confidently. Otherwise, geocodes both places and gets a REAL driving distance from Google Maps, applying a rate derived from the official table — this is an ESTIMATE, not an official rate, and you MUST tell the person that clearly.",
    input_schema: {
      type: 'object',
      properties: {
        origin: { type: 'string', description: 'Starting point, e.g. "Arnos Vale", "the airport", "Kingstown", or "the cruise ship berth"' },
        destination: { type: 'string', description: 'Destination, e.g. "Kingstown" or "Fort Charlotte"' },
      },
      required: ['origin', 'destination'],
    }
  },
  {
    name: 'query_bus_fare',
    description: "Look up official public bus fares in SVG, published relative to five real hubs: Kingstown, Georgetown, Barrouallie, Paget Farm, and Port Elizabeth (the last two are Bequia routes). School children in uniform pay 50% of the listed fare. This is a genuinely different transport mode from taxis — cheaper, fixed-route, shared minibuses, not a private taxi.",
    input_schema: {
      type: 'object',
      properties: {
        origin: { type: 'string', description: 'Starting point — should include one of the five real hub names for a match' },
        destination: { type: 'string', description: 'Destination place name' },
      },
      required: ['origin', 'destination'],
    }
  },
  {
    name: 'query_settlement_classification',
    description: "Look up a place's official government development classification — its typology (National Centre, District Centre, or Local Centre) and spatial strategy (Growth or Renewal), from the National Physical Development Plan (2021 draft). This is planning/policy classification, not a tourist attraction or business listing — use it for questions about a town's official role or development status, e.g. 'is Georgetown a growth area'.",
    input_schema: {
      type: 'object',
      properties: {
        place: { type: 'string', description: 'The settlement name, e.g. "Georgetown" or "Barrouallie"' },
      },
      required: ['place'],
    }
  },
  {
    name: 'query_menu_items',
    description: "Search the saved menus of restaurants on AVA for a dish or drink, e.g. 'fried chicken', 'roti', 'sorrel'. Use this FIRST when someone asks where they can get, eat or order a particular dish or drink (before query_directory or web search). It returns the restaurants whose current menu lists that item, with the item's name and price as the restaurant typed it. Only restaurants that have put their menu on AVA are searched, so an empty result does NOT mean nobody serves it: say AVA has no menu listing it yet, and you may then offer the wider restaurant directory. Report only the items and prices returned; never invent items, prices or opening hours. Always link each restaurant you mention to its AVA page, and tell the person they can open it to see the full menu and place an order. Put restaurants that matched the dish first and do not bury them under a long directory list; if you also use query_directory, keep these matches at the top of your answer.",
    input_schema: {
      type: 'object',
      properties: {
        dish: { type: 'string', description: 'The dish or drink, e.g. "fried chicken"' },
        island: { type: 'string', description: 'Optional island, e.g. "Bequia". Omit to search all islands.' },
      },
      required: ['dish']
    }
  },
  {
    name: 'offer_business_signup',
    description: "Call this when someone wants to list, add, register, advertise or join their business, shop, service, event or products on AVA, OR asks what AVA can do for their business or for a kind of business or worker (taxi drivers, restaurants, farmers, vendors, tour guides and so on), how AVA helps businesses, what the benefits of listing are, how businesses get on AVA, or what listing costs. It shows the person a 'List my business' button that opens a short sign-up form, and returns the true facts about what AVA does for businesses. Answer from those facts only. Do not collect their business details in the chat: the form does that.",
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'plan_trip',
    description: "Build a complete trip plan — flights, accommodation, car rental, and food — from one total budget. Splits the budget across categories, gets real live flight prices from Duffel, and pulls accommodation, car rental, and restaurant suggestions from AVA's own verified local directory (not international chains, since those don't serve SVG locally). Use this when someone gives a total trip budget and wants a full plan, not just one category.",
    input_schema: {
      type: 'object',
      properties: {
        origin: { type: 'string', description: 'Origin airport IATA code, e.g. "JFK"' },
        destination: { type: 'string', description: 'Destination airport IATA code, e.g. "SVD" for Argyle International' },
        departure_date: { type: 'string', description: 'Departure date, YYYY-MM-DD' },
        total_budget: { type: 'number', description: 'Total trip budget in USD' },
        island: { type: 'string', description: 'Which island to find accommodation/car/food listings on, e.g. "Saint Vincent" or "Bequia"' },
      },
      required: ['origin', 'destination', 'departure_date', 'total_budget', 'island'],
    }
  }
];


const avaCore = require('./ava-core.js');


// Per-request time budget. Netlify kills a synchronous function at roughly
// 26-30s and the person gets a bare 504 with nothing. Everything below is
// designed so the function always answers (HTTP 200, honest text) before
// that happens. Measured in production: ~5-6s per Claude round trip, one
// full-history answer took 27.8s, and a web-search verification pushed
// "moon hole" past 30s.
let HARD_MS = 21000;     // never start or continue anything past this
let SOFT_MS = 8000;      // after this much elapsed, no more tool use / web search
let RESERVE_MS = 6000;   // kept back so a no-tools answer is always possible
let MIN_CALL_MS = 4000;  // not worth starting a Claude call with less than this

// ---- usage tracking (one request at a time per function instance) ----
let REQ = null;
const newReq = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, webSearches: 0, tools: new Set(), shown: [] });
function noteShown(kind, ids){
  if(!REQ) return;
  [...new Set((ids || []).filter(Boolean))].forEach(id => REQ.shown.push({ kind, id }));
}
async function recordUsage(ok, errorText, startTime, deviceId, question){
  const r = REQ; REQ = null;
  if(!r) return;
  if(r.skipLog || process.env.AVA_ENV === 'preview') return;   // AVA's own daily quality check: not a real visitor, keep it out of the usage numbers
  try{
    const device = hashDeviceId(deviceId);
    if(r.webSearches > 0) r.tools.add('web_search');
    // Answered from the open web rather than AVA's own knowledge: that's a gap. It goes on the Knowledge gaps
    // list, where the daily research agent checks it properly and leaves a draft for review (its triage drops
    // things that are only ever live, like today's prices). The web answer itself is never stored.
    if(ok && r.webSearches > 0 && question && question.length >= 8){
      try{ await require('./ava-core.js').logUnansweredQuery(question.slice(0, 300), 'answered_by_web'); }catch(e){ /* non-fatal */ }
    }
    const rows = [supabase.from('usage_log').insert({
      device_hash: device, tools: [...r.tools], ok, error_text: errorText ? String(errorText).slice(0, 300) : null,
      duration_ms: Date.now() - startTime, model: CHAT_MODEL,
      input_tokens: r.input, output_tokens: r.output, cache_read_tokens: r.cacheRead, cache_write_tokens: r.cacheWrite, web_searches: r.webSearches,
    })];
    if(r.shown.length){
      rows.push(supabase.from('impression_log').insert(r.shown.map(s => ({ listing_id: s.id, kind: s.kind, device_hash: device }))));
    }
    await Promise.allSettled(rows);
  }catch(e){ console.error('recordUsage failed (non-fatal):', e.message); }
}

// The visitor's latest message as plain text (content may be a string or content blocks).
function lastUserText(msgs){
  const m = [...(msgs || [])].reverse().find(x => x && x.role === 'user');
  if(!m) return '';
  const c = m.content;
  return (typeof c === 'string' ? c : Array.isArray(c) ? c.filter(b => b && b.type === 'text').map(b => b.text).join(' ') : '').replace(/\s+/g, ' ').trim();
}

// Set per request (one request at a time per function instance): where the answer will be shown.
let REQ_CHANNEL = 'web';
// The part of one model response that is the answer to read out: the text after its last tool or search block.
// A response that is still working (it called one of our tools, or paused mid-search) has no answer yet, so it gives ''.
// A response with no tool blocks at all is plain text and is kept whole.
function answerText(content, stillWorking){
  if(stillWorking) return '';
  const isTool = b => b && b.type !== 'text' && b.type !== 'thinking' && b.type !== 'redacted_thinking';
  let last = -1;
  content.forEach((b, i) => { if(isTool(b)) last = i; });
  const parts = content.slice(last + 1).filter(b => b.type === 'text').map(b => b.text);
  if(!parts.join('').trim() && last >= 0) return '';
  return parts.join('\n\n');
}
module.exports.answerText = answerText;

const WHATSAPP_STYLE = "You are replying inside WhatsApp, on a phone. Keep it short: usually 1 to 3 short sentences, " +
  "never more than about 500 characters. Give the direct answer first (the place, price, time or yes/no), then stop. " +
  "List at most 3 options, one per line, each just name and price or the key detail. No headings, no long intros, no " +
  "closing summaries, and don't repeat the question back. If there's more worth knowing, end with one short offer such as " +
  "\"Want more options?\" instead of including it. " +
  "For a trip or day plan: do all your lookups in ONE round of tool calls (several at once), then answer. Give a short plan, " +
  "one line per day naming 2 or 3 places, no times, no long tips, then offer to go into any day in detail. " +
  "A long plan will not finish in time on WhatsApp. " +
  "Never describe what you are doing or about to do (no \"Let me look that up\", no \"I'll check the web\"), and never comment on your own earlier answers or tools: write only the answer itself. Speak as \"I\" and start straight with the answer: never open with \"I can now\", \"Now I can\", \"Here's what I found\" or any remark about earlier messages in the chat, and never say \"AVA's data\"; if something is not in what you found, say plainly \"I don't have that\" and offer what you do have.";

async function callClaude(messages, opts){
  opts = opts || {};
  const controller = new AbortController();
  const timer = opts.timeoutMs ? setTimeout(() => controller.abort(), opts.timeoutMs) : null;
  const body = {
    model: opts.model || CHAT_MODEL,
    max_tokens: REQ_CHANNEL === 'whatsapp' ? (opts.noTools ? 600 : 700) : 1000,   // the lookup round (several tool calls at once) needs room; only the final plain-text answer is kept short
    system: [
      { type: 'text', text: buildSystemPrompt(), cache_control: { type: 'ephemeral', ttl: CACHE_TTL } },
      // after the cached block, so the cache is shared with the website
      ...(REQ_CHANNEL === 'whatsapp' ? [{ type: 'text', text: WHATSAPP_STYLE }] : []),
    ],
    messages,
    // WhatsApp has about 11 seconds: thinking tokens eat the reply cap and the clock (the answer call came back as thinking only, no text)
    ...(REQ_CHANNEL === 'whatsapp' ? { thinking: { type: 'between_tools' } } : {}),
    tools: (opts.model ? TOOLS.filter(t => !t.type) : TOOLS).filter(t => !(REQ_CHANNEL === 'whatsapp' && t.name === 'generate_lucky_numbers')),   // nothing lottery-related is offered on the WhatsApp number (Meta restricts gambling content)
  };
  // Deterministic, not prompt-hope: tool_choice none makes it impossible for
  // the model to start a web search or another lookup, so a late call can
  // only ever be a plain-text answer from what is already in hand.
  if(opts.noTools){
    body.tool_choice = { type: 'none' };
    body.system.push({ type: 'text', text: "Time is short. Answer now in plain text from what you already have. Do not search or look anything up. If AVA's data had nothing on what was asked, say it isn't in AVA's data yet and that you couldn't verify it in time — never claim it doesn't exist." });
  }
  let res;
  const post = () => fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
    signal: controller.signal,
  });
  try{
    res = await post();
    if(res.status === 400 && body.thinking){
      // safety net: if the API refuses the thinking setting for this model, retry once without it rather than failing the answer
      const t400 = await res.clone().text().catch(() => '');
      if(/thinking/i.test(t400)){ console.log('Thinking setting refused, retrying without it:', t400.slice(0, 200)); delete body.thinking; res = await post(); }
    }
  } finally {
    if(timer) clearTimeout(timer);
  }
  if(!res.ok){
    const errBody = await res.text().catch(() => '');
    const apiErr = new Error(`Anthropic request failed: ${res.status} ${errBody}`.trim());
    apiErr.status = res.status;
    apiErr.body = errBody;
    throw apiErr;
  }
  const data = await res.json();
  if(!(data.content || []).some(b => b.type === 'text' && b.text)){
    console.log(`Model reply had no text — stop_reason: ${data.stop_reason}, blocks: ${(data.content || []).map(b => b.type + (b.name ? ':' + b.name : '')).join(',') || 'none'}, output tokens: ${data.usage && data.usage.output_tokens}`);
  }
  if(data.usage && REQ){
    REQ.input += data.usage.input_tokens || 0;
    REQ.output += data.usage.output_tokens || 0;
    REQ.cacheRead += data.usage.cache_read_input_tokens || 0;
    REQ.cacheWrite += data.usage.cache_creation_input_tokens || 0;
    REQ.webSearches += (data.usage.server_tool_use && data.usage.server_tool_use.web_search_requests) || 0;
  }
  if(data.usage){
    console.log(`Anthropic usage — input: ${data.usage.input_tokens}, output: ${data.usage.output_tokens}` +
      (data.usage.cache_read_input_tokens ? `, cache_read: ${data.usage.cache_read_input_tokens}` : '') +
      (data.usage.cache_creation_input_tokens ? `, cache_creation: ${data.usage.cache_creation_input_tokens}` : ''));
  }
  return data;
}

// Returns { skipped: true } or { timedOut: true } instead of throwing when the
// budget is gone, so the caller can answer with what it already has.
async function callWithBudget(messages, startTime){
  const remaining = HARD_MS - (Date.now() - startTime);
  if(remaining < MIN_CALL_MS) return { skipped: true };
  const elapsed = Date.now() - startTime;
  const allowTools = elapsed < SOFT_MS;
  try{
    // While tools are allowed, leave RESERVE_MS spare so a slow web search
    // can be cut off and still be followed by a quick plain-text answer.
    const timeoutMs = allowTools ? Math.max(remaining - RESERVE_MS, MIN_CALL_MS) : remaining;
    return await callClaude(messages, { timeoutMs, noTools: !allowTools });
  } catch(err){
    if(err.name !== 'AbortError'){
      // A transient failure (overloaded, rate limited, server error, network, or the model not found) is retried once on the backup
      // model if there is time. A bad key or no credit would fail the same way, so those are not retried.
      await logHealth('model_error', { status: err.status || 0, message: String(err.message || '').slice(0, 200), model: CHAT_MODEL });
      const rem = HARD_MS - (Date.now() - startTime);
      if(isTransientModelError(err) && FALLBACK_MODEL && FALLBACK_MODEL !== CHAT_MODEL && rem >= MIN_CALL_MS){
        try{
          const r = await callClaude(messages, { timeoutMs: rem, noTools: !allowTools, model: FALLBACK_MODEL });
          await logHealth('model_fallback', { model: FALLBACK_MODEL });
          return r;
        } catch(err3){
          if(err3.name !== 'AbortError'){ await logHealth('model_error', { status: err3.status || 0, message: String(err3.message || '').slice(0, 200), model: FALLBACK_MODEL }); throw err; }
          await logHealth('model_timeout', { model: FALLBACK_MODEL });
          return { timedOut: true };
        }
      }
      throw err;
    }
    await logHealth('model_timeout', { model: CHAT_MODEL });
    console.log(`Budget: Claude call aborted after ${Date.now() - startTime}ms (tools ${allowTools ? 'allowed' : 'disabled'})`);
    const rem2 = HARD_MS - (Date.now() - startTime);
    if(allowTools && rem2 >= MIN_CALL_MS){
      try{
        return await callClaude(messages, { timeoutMs: rem2, noTools: true });
      } catch(err2){
        if(err2.name !== 'AbortError') throw err2;
      }
    }
    return { timedOut: true };
  }
}

// Used only when Claude is unavailable: spot "list my business on AVA" so the form still appears.
const SIGNUP_INTENT = /\b(what|how)\b[^.?!]{0,30}\bava\b[^.?!]{0,30}\b(do|help|offer|benefit)\b[^.?!]{0,30}\b(business\w*|shops?|stores?|compan\w+|taxis?|drivers?|farmers?|vendors?|restaurants?|bars?|bakery|bakeries|salons?|hotels?|us|me)\b|\bbenefits?\b[^.?!]{0,30}\b(listing|ava)\b[^.?!]{0,30}\b(business|shop|store)\b|\b(list|add|register|put|advertis\w*|promote|sign\s*up|join|subscribe)\b[^.?!]{0,50}\b(business|shop|store|company|restaurant|bar|salon|service|products?|stall)\b|\bhow (do|can|could) (i|we) (get|be|become)\b[^.?!]{0,30}\b(on|listed on|part of|found on)\b[^.?!]{0,15}\bava\b|\bwith ava\b[^.?!]{0,30}\b(list|advertis|register|join)|\b(list|advertis\w*|register|join)\b[^.?!]{0,30}\bwith ava\b/i;
const ON_A_BREAK = "AVA is on a break, brb in a bit \ud83e\udd9c";
// Worth trying the backup model: overloaded (529), rate limited (429), server errors, a dropped connection, or the model name gone (404).
function isTransientModelError(err){
  const st = err && err.status;
  if(!st) return !!err && err.name !== 'AbortError';   // fetch failed before any HTTP answer
  return st === 429 || st === 404 || st >= 500;
}
function isClaudeUnavailable(err){
  const st = err && err.status;
  if(!st) return false;
  const body = String(err.body || '').toLowerCase();
  if(st === 400) return body.includes('credit balance') || body.includes('billing');
  return st === 401 || st === 402 || st === 403 || st === 429 || st >= 500;
}

exports.handler = async (event) => {
  if(event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  if(event.httpMethod !== 'POST') return { statusCode: 405, headers: CORS, body: JSON.stringify({ error: 'Method not allowed' }) };

  let body;
  try{ body = JSON.parse(event.body || '{}'); } catch(e){
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Invalid JSON' }) };
  }
  REQ_CHANNEL = body.channel === 'whatsapp' ? 'whatsapp' : 'web';
  HEALTH_ST = null;
  try{ const nb = require('@netlify/blobs'); nb.connectLambda(event); HEALTH_ST = health.store(nb.getStore); } catch(e){ /* logging is optional */ }
  // WhatsApp (Twilio) drops the reply after about 15 seconds, so the whole request has to finish inside that:
  // a slow lookup must end in a short honest answer, never a timeout the person has to resend.
  // A long WhatsApp answer (body.long) is run in a background function, which Twilio does not wait for, and sent as a second message.
  if(REQ_CHANNEL === 'whatsapp' && body.long === true){ HARD_MS = 70000; SOFT_MS = 25000; RESERVE_MS = 6000; MIN_CALL_MS = 4000; }
  else if(REQ_CHANNEL === 'whatsapp'){ HARD_MS = 11500; SOFT_MS = 3000; RESERVE_MS = 3500; MIN_CALL_MS = 3000; }
  else { HARD_MS = 21000; SOFT_MS = 8000; RESERVE_MS = 6000; MIN_CALL_MS = 4000; }

  // A real "Send enquiry" button click, not a conversational message —
  // deliberately bypasses Claude and the whole tool-calling loop entirely.
  // Relying on a long conversation to correctly remember contact details
  // turned out to be genuinely unreliable in real use; a direct form
  // submission with everything needed in one call isn't.
  if(body.action === 'send_enquiry'){
    const avaCore = require('./ava-core.js');
    if(!body.listing_id || !body.requester_contact || !body.details){
      return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'listing_id, requester_contact, and details are required' }) };
    }
    const result = await avaCore.requestFromBusiness(
      body.listing_id, body.offer_id || null, body.requester_name || null,
      body.requester_contact, body.details
    );
    return { statusCode: 200, headers: CORS, body: JSON.stringify(result) };
  }

  // A real "List my business" form submission: straight to the database, never through Claude, so it
  // keeps working when Claude is down and no details depend on the model remembering them.
  if(body.action === 'business_signup'){
    const avaCore = require('./ava-core.js');
    const h = event.headers || {};
    const ip = String(h['x-nf-client-connection-ip'] || h['x-forwarded-for'] || '').split(',')[0].trim();
    const result = await avaCore.submitBusinessLead(body, { ip });
    return { statusCode: result.ok ? 200 : 400, headers: CORS, body: JSON.stringify(result) };
  }

  const incoming = body.messages;
  const deviceId = body.deviceId || null;
  if(!Array.isArray(incoming) || !incoming.length){
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'messages array is required' }) };
  }

  const startTime = Date.now();
  REQ = newReq();
  { const hh = event.headers || {}; const key = hh['x-agent-key'] || hh['X-Agent-Key'];
    REQ.skipLog = body.qa === true && !!process.env.ADMIN_SECRET && key === process.env.ADMIN_SECRET; }
  try{
    // Cost control: only the last few turns go to Claude. Older turns are
    // re-billed on every request, and rarely matter for a concierge chat.
    let messages = incoming.slice(-MAX_HISTORY_MESSAGES);
    while(messages.length > 1 && messages[0].role !== 'user') messages.shift();
    let budgetExceeded = false;
    let deepDives = null;
    let placeCards = null;
    let routeMap = null;
    let signupCard = false;
    // Photo cards (free-licence photos only; the credit is always shown with the picture).
    const addPlaceCard = (name, sub, url, credit, source) => {
      if(!url || !credit) return;
      placeCards = placeCards || [];
      if(placeCards.length < 3 && !placeCards.some(c => c.photo_url === url)) placeCards.push({ name, sub: sub || '', photo_url: url, credit, source: source || '' });
    };
    const addDeepDive = (slug, title) => {
      if(!slug) return;
      deepDives = deepDives || [];
      if(!deepDives.some(d => d.slug === slug)) deepDives.push({ slug, title: title || slug });
    };

    // "Own data first", enforced in code rather than left to prompt wording.
    // A short message that names one of AVA's own researched places ("moon
    // hole") is matched against the places table BEFORE Claude runs, and the
    // match is handed to Claude as context. That removes the lookup round
    // trip and the temptation to start a slow web search for something AVA
    // already has. Request-scoped only: stored history is never altered.
    try{
      const lastMsg = messages[messages.length - 1];
      if(lastMsg && lastMsg.role === 'user' && typeof lastMsg.content === 'string' && lastMsg.content.length <= 60){
        const cleaned = lastMsg.content.trim()
          .replace(/^(tell me about|what is|what's|where is|where's|info on|information on|show me|about)\s+/i, '')
          .replace(/[?!.]+$/, '').trim();
        if(cleaned && cleaned.split(/\s+/).length <= 5){
          const hits = await avaCore.findPointOfInterestByName(cleaned);
          if(hits){
            const ctx = hits.map(p => `"${p.name}" (${String(p.category || '').replace('_', ' ')}, ${p.island}): ${String(p.description || '').slice(0, 800)}${p.source_url ? ` [source: ${p.source_url}]` : ''}`).join('\n');
            messages = messages.slice(0, -1).concat([{ role: 'user', content: `${lastMsg.content}\n\n[Context from AVA's own verified places database, already looked up for this message — answer from it directly and do not search the web: \n${ctx}]` }]);
            console.log(`Prefetch matched ${hits.length} place(s) for "${cleaned}"`);
          }
        }
      }
    } catch(prefetchErr){
      console.error('place prefetch failed (non-fatal):', prefetchErr.message);
    }
    let finalText = '';
    let linkCard = null;
    let retailResults = [];
    let newsResults = null;
    let ferryResults = null;
    let luckyNumbers = null;
    let directoryResults = null;
    let menuHits = null;   // restaurants whose menu matched a dish: kept first in the cards
    let loops = 0;
    // Request-scoped, not module-level — a warm function instance can
    // serve different users' concurrent requests, so this must reset for
    // every invocation, never leak across them. Caps full-document fetches
    // at one per request: a phrase like "the whole story" can reasonably
    // lead Claude to fetch multiple full documents sequentially across
    // loop iterations, which would silently rebuild the exact same
    // combined-size problem this was built to prevent, just spread across
    // several tool calls instead of one.
    let deepDiveFullTextCount = 0;
    const CUSTOM_TOOL_NAMES = ['get_deep_link', 'query_retail_price', 'query_multiple_retail_prices', 'query_news', 'query_economic_data', 'query_imf_data', 'query_ferry_schedule', 'query_cruise_schedule', 'generate_lucky_numbers', 'query_directory', 'query_health_data', 'query_scholarships', 'query_reference_knowledge', 'query_deep_dive', 'search_knowledge_base', 'query_weather', 'query_marine_conditions', 'query_fuel_context', 'query_points_of_interest', 'query_events', 'search_google_places', 'get_directions', 'plan_trip', 'query_taxi_fare', 'query_bus_fare', 'query_settlement_classification', 'offer_business_signup', 'query_menu_items', 'query_public_services', 'query_live_streams', 'query_tours', 'query_registration_schedule', 'query_legal_info', 'estimate_landed_cost', 'check_vat', 'check_loan'];

    while(loops < 4){
      loops++;
      const data = await callWithBudget(messages, startTime);
      if(data.skipped || data.timedOut){ budgetExceeded = true; break; }
      const toolUseBlocks = (data.content || []).filter(b => b.type === 'tool_use' && CUSTOM_TOOL_NAMES.includes(b.name));
      // Only the words she writes AFTER her lookups are the answer. Text written before or between tool calls is her
      // thinking out loud ("Let me look that up", "neither tool had it, so I'll search the web"), and a pause_turn
      // response is not finished yet, so none of that is kept for the person to read.
      const textBlocks = answerText(data.content || [], toolUseBlocks.length > 0 || data.stop_reason === 'pause_turn');
      if(textBlocks) finalText += (finalText ? '\n\n' : '') + textBlocks;

      if(toolUseBlocks.length){
        // Every tool_use block in this turn MUST get a matching tool_result in the
        // next message — Anthropic's API rejects the request otherwise. Process
        // all of them, not just the first, even if Claude asked for several at once.
        const runToolUse = async (toolUse) => {
          let content = 'Unknown tool.';
          let retailResultEntry = null;
          const toolStartTime = Date.now();
          if(REQ) REQ.tools.add(toolUse.name);

          if(toolUse.name === 'get_deep_link'){
            const link = avaCore.buildDeepLink(toolUse.input.service_type, toolUse.input);
            if(link) linkCard = link;
            content = link ? `Link generated: ${link.url}` : 'Could not generate a link for that service type.';
          }

          else if(toolUse.name === 'query_news'){
            const newsData = await avaCore.queryNewsDB(toolUse.input.topic);
            if(newsData.results && newsData.results.length) newsResults = newsData.results;
            content = newsData.results && newsData.results.length
              ? newsData.results.map(a => `"${a.topic}" (${a.published_at ? new Date(a.published_at).toDateString() : 'undated'}): ${a.body} [source: ${a.source_url}]`).join('\n\n')
              : (newsData.note || 'No published articles found on that topic.');
          }

          else if(toolUse.name === 'query_retail_price'){
            const priceData = await avaCore.queryRetailPriceDB(toolUse.input.product_name);
            noteShown('price', (priceData.results || []).map(r => r.listing_id));
            await avaCore.logProductInterest(toolUse.input.product_name, deviceId);
            // Returned rather than pushed directly — multiple price lookups
            // now run in parallel, and pushing here would let whichever one
            // happens to finish first determine display order, rather than
            // the order the person actually asked for their items in.
            retailResultEntry = {
              product: toolUse.input.product_name,
              results: priceData.results || [],
              note: (!priceData.results || !priceData.results.length) ? (priceData.note || 'No results found.') : null,
            };
            content = priceData.results && priceData.results.length
              ? `Found ${priceData.results.length} offer(s), all prices in EC$ (Eastern Caribbean dollars), cheapest first (normalized by price per lb or per gallon where the unit could be parsed, so this correctly compares different package sizes — e.g. a 10kg bag vs a 5lb bag): ` + priceData.results.map(r => {
                  const loc = [r.parish, r.island].filter(Boolean).join(', ');
                  const normalized = r.price_per_standard_unit ? ` [≈ $${r.price_per_standard_unit}/${r.standard_unit_type === 'weight_lb' ? 'lb' : 'gallon'}]` : '';
                  return `${r.retailer}: $${r.price}${r.unit ? '/' + r.unit : ''}${normalized}${loc ? ` (${loc})` : ''}${r.phone ? `, phone ${r.phone}` : ''}${r.previous_price ? ` (price changed on ${r.previous_price.changed_on}: was $${r.previous_price.was})` : ''}${r.source ? ` [${r.source}]` : ''}`;
                }).join('; ')
              : (priceData.note || 'No results found in the database for that product.');
          }

          else if(toolUse.name === 'query_multiple_retail_prices'){
            const multiData = await avaCore.queryMultipleRetailPrices(toolUse.input.product_names);
            noteShown('price', (multiData.items || []).flatMap(i => (i.results || []).map(r => r.listing_id)));
            await Promise.all((toolUse.input.product_names || []).map(name => avaCore.logProductInterest(name, deviceId)));
            // An array here rather than a single object — handled in the
            // post-processing step below alongside the single-item case.
            retailResultEntry = multiData.items;
            content = multiData.items.map(item =>
              item.results.length
                ? `${item.product}: ` + item.results.map(r => `${r.retailer}: $${r.price}${r.unit ? '/' + r.unit : ''}`).join(', ')
                : `${item.product}: ${item.note || 'No results found.'}`
            ).join('\n');
          }

          else if(toolUse.name === 'query_economic_data'){
            const econData = await avaCore.queryEconomicData(toolUse.input.indicator);
            content = econData.values && econData.values.length
              ? `${econData.indicator} (source: World Bank): ` + econData.values.map(v => `${v.year}: ${v.value}`).join(', ')
              : (econData.note || 'No data available for that indicator.');
          }

          else if(toolUse.name === 'query_imf_data'){
            const imfData = await avaCore.queryImfData(toolUse.input.indicator);
            content = imfData.values && imfData.values.length
              ? `${imfData.indicator} (source: IMF World Economic Outlook): ` + imfData.values.map(v => `${v.year}: ${v.value}`).join(', ') + '. Note: recent and future years in IMF WEO data are often forecasts, not confirmed actuals — say so if relevant.'
              : (imfData.note || 'No data available for that indicator.');
          }

          else if(toolUse.name === 'query_ferry_schedule'){
            const ferryData = await avaCore.queryFerrySchedule(toolUse.input.destination, toolUse.input.day_of_week, toolUse.input.origin);
            if(ferryData.results && ferryData.results.length) ferryResults = ferryData.results;
            content = ferryData.results && ferryData.results.length
              ? `Sailings found: ` + ferryData.results.map(s => `${s.operator}: ${s.origin} → ${s.destination} at ${s.departure_time}${s.fare_economy ? `, $${s.fare_economy} EC` : ''}`).join('; ') + '. Remind the person schedules can change — worth confirming directly before travel.'
              : (ferryData.note || 'No ferry data available for that route.');
          }

          else if(toolUse.name === 'query_cruise_schedule'){
            const cr = await avaCore.queryCruiseSchedule(toolUse.input || {});
            content = require('./cruise-query.js').asText(cr);
          }

          else if(toolUse.name === 'generate_lucky_numbers'){
            const lucky = avaCore.generateLuckyNumbers(toolUse.input.game);
            if(lucky.note){
              content = lucky.note;
            } else if(lucky.game === '3D'){
              luckyNumbers = lucky;
              content = `3D: Big-D ${lucky.bigD}, Mid-D ${lucky.midD}, Little-D ${lucky.littleD}. Make clear these are random for-fun numbers, not a real draw result.`;
            } else if(lucky.game === 'Play 4'){
              luckyNumbers = lucky;
              content = `Play 4: ${lucky.digits.join(' ')}. Make clear these are random for-fun numbers, not a real draw result.`;
            } else {
              luckyNumbers = lucky;
              content = `${lucky.game}: ${lucky.numbers.join(', ')}${lucky.bonusBall ? `, Bonus Ball ${lucky.bonusBall}` : ''}, letter ${lucky.bonusLetter}. Make clear these are random for-fun numbers, not a real draw result.`;
            }
          }

          else if(toolUse.name === 'query_directory'){
            const dirData = await avaCore.queryDirectory(toolUse.input.category, toolUse.input.island, toolUse.input.business_name);
            if(dirData.results && dirData.results.length) directoryResults = menuHits ? [...menuHits, ...dirData.results.filter(d => !menuHits.some(m => m.id === d.id))] : dirData.results;
            noteShown('directory', (dirData.results || []).slice(0, 10).map(d => d.id));
            // A business asked about by name (a few results at most): include its whole AVA menu, if it has one.
            let menuText = '';
            if(dirData.results && dirData.results.length && dirData.results.length <= 3){
              const menus = await avaCore.getMenus(dirData.results.map(d => d.id));
              const withMenu = dirData.results.filter(d => menus[d.id]);
              if(withMenu.length){
                const cards = withMenu.map(d => {
                  const items = menus[d.id].menu_items.flatMap(s => (s.items || []).map(i => ({ name: i.name, price: i.price || null, note: i.note || null, section: s.title || null })));
                  return { id: d.id, name: d.name, island: d.island, address: d.address, items: items.slice(0, 8), more: Math.max(0, items.length - 8), all: items };
                });
                menuHits = [...cards.map(({ all, ...c }) => c), ...(menuHits || []).filter(m => !cards.some(c => c.id === m.id))];
                menuText = '\n\n' + cards.map(c => `${c.name}'s full menu on AVA (AVA page: https://askvincy.com/l/${c.id}): ` + c.all.map(i => `${i.name}${i.price ? ' EC$' + String(i.price).replace(/^(EC)?\$/i, '') : ''}${i.section ? ` [section: ${i.section}]` : ''}${i.note ? ` (${i.note})` : ''}`).join('; ')).join('\n') +
                  '\nThat is the complete menu: use it to answer about dishes, prices and what suits the person (e.g. which dishes have no meat), using the descriptions. A menu card with the first few dishes and View menu / Place order buttons is shown below your answer.';
              }
            }
            content = dirData.results && dirData.results.length
              ? `Found ${dirData.results.length}: ` + dirData.results.map(d => `${d.name} (listing_id: ${d.id})${d.island ? ` (${d.island})` : ''}${d.phone ? `, ${d.phone}` : ''}${d.is_top_pick ? ` [one of AVA's top picks, chosen by AVA's team because: ${d.top_pick_note || 'no reason given'} (say "one of AVA's top picks", never "admin-curated")]` : ''}`).join('; ') + menuText +
                (dirData.results.length >= 50 ? '\n\nNote: this hit the 50-result display limit — there may be more not shown. If relevant, tell the person you can narrow by island.' : '')
              : (dirData.note || 'No listings found.');
          }

          else if(toolUse.name === 'query_public_services'){
            const psData = await publicServices.lookup(toolUse.input.query, toolUse.input.island);
            content = publicServices.describeForModel(psData);
            // A number AVA did not have: logged for the phone-number agent, which looks for it and leaves a draft for approval.
            if(!psData.results.length && String(toolUse.input.query || '').trim().length >= 3) await avaCore.logUnansweredQuery('phone number: ' + String(toolUse.input.query).trim().slice(0, 150), 'public_service_phone');
          }

          else if(toolUse.name === 'estimate_landed_cost'){
            content = landedChat.estimate(toolUse.input);
          }
          else if(toolUse.name === 'check_vat'){
            content = vatCore.describeForModel(vatCore.check(toolUse.input));
          }
          else if(toolUse.name === 'check_loan'){
            content = debtCore.describeForModel(debtCore.check(toolUse.input));
          }
          else if(toolUse.name === 'query_legal_info'){
            await legal.refreshOverrides(supabase);
            content = legal.describeForModel(legal.lookup(toolUse.input.query));
          }
          else if(toolUse.name === 'query_registration_schedule'){
            content = electoral.describeForModel(electoral.lookup(toolUse.input.place));
          }

          else if(toolUse.name === 'query_tours'){
            content = tours.describeForModel(await tours.listTours(), toolUse.input.query);
          }

          else if(toolUse.name === 'query_live_streams'){
            content = liveStreams.describeForModel(await liveStreams.lookup(toolUse.input.query));
          }

          else if(toolUse.name === 'query_menu_items'){
            const mData = await avaCore.queryMenuItems(toolUse.input.dish, toolUse.input.island);
            if(mData.results && mData.results.length){ menuHits = mData.results; directoryResults = [...mData.results]; }
            noteShown('directory', (mData.results || []).slice(0, 10).map(d => d.id));
            content = mData.results && mData.results.length
              ? `Found ${mData.results.length} restaurant menu(s): ` + mData.results.map(d => `${d.name} (listing_id: ${d.id}, AVA page: https://askvincy.com/l/${d.id})${d.island ? ` (${d.island})` : ''}${d.phone ? `, ${d.phone}` : ''} lists ${d.items.map(i => `${i.name}${i.price ? ' EC$' + String(i.price).replace(/^(EC)?\$/i, '') : ''}${i.section ? ` [section: ${i.section}]` : ''}${i.note ? ` (${i.note})` : ''}`).join('; ')}${d.more ? `; and ${d.more} more` : ''}`).join(' | ') + '\n\nThe text in brackets is the restaurant\'s own description of each dish: use it to describe dishes and answer questions about them (what it comes with, whether it has pasta, etc.) instead of saying you can\'t confirm. A menu card listing these dishes, prices and descriptions, with View menu and Place order buttons, is shown below your answer, so keep your reply short: name the restaurant(s) as a markdown link to the AVA page, like [Name](the AVA page URL above), and highlight a few dishes rather than repeating the whole list.'
              : (mData.note || 'No menu lists that item.');
          }

          else if(toolUse.name === 'query_points_of_interest'){
            const poiData = await avaCore.queryPointsOfInterest(toolUse.input.category, toolUse.input.island, toolUse.input.place_name);
            content = poiData.results && poiData.results.length
              ? poiData.results.map(p => `"${p.name}" (${p.category.replace('_', ' ')}, ${p.island}): ${p.description}${p.source_url ? ` [source: ${p.source_url}]` : ''}`).join('\n\n')
              : (poiData.note || 'No attractions found.');
            // Cards only when the answer is about a few specific places, never a long list.
            if(poiData.results && poiData.results.length && poiData.results.length <= 3){
              poiData.results.forEach(p => addPlaceCard(p.name, p.island, p.photo_url, p.photo_credit, p.photo_source_url));
            }
          }

          else if(toolUse.name === 'search_google_places'){
            const gp = await avaCore.searchGooglePlaces(toolUse.input.query, toolUse.input.island);
            content = gp.results
              ? 'From Google Maps (not an AVA-checked listing):\n' + gp.results.map(p => `${p.name}${p.type ? ' (' + p.type + ')' : ''}${p.address ? ', ' + p.address : ''}${p.maps_url ? ' [Google Maps: ' + p.maps_url + ']' : ''}`).join('\n')
              : (gp.note || 'Nothing found.');
          }

          else if(toolUse.name === 'get_directions'){
            const dir = await avaCore.queryDirections(toolUse.input.origin, toolUse.input.destination);
            if(dir.map) routeMap = dir.map;
            content = dir.steps ? `${dir.summary}\n\n${dir.steps.join('\n')}\n\nUse ONLY these landmarks. Where it says no mapped landmark, do not invent one.` : (dir.note || 'No directions available.');
          }

          else if(toolUse.name === 'offer_business_signup'){
            signupCard = true;
            content = "A 'List my business' button is now shown under your reply; tapping it opens a short form (business name, contact name, phone or WhatsApp, what they sell or offer) and the AVA team follows up personally. TRUE FACTS about what AVA does for a listed business (use only these; do not add benefits that are not listed): (1) Be found, in front of the right buyers: AVA strategically places a business's products in front of buyers based on price and location, so when people ask in plain words for prices, places, events and services, the business's current prices and details appear in the answer, matched to what the buyer wants and where they are, next to other shops' prices, with photos. Always include this point, in these terms. (2) Easy to update: the owner sends a photo of a price tag, shelf or flyer straight to AVA, or uploads a full stock list as an Excel file; AVA reads it and the owner confirms before it goes live. Prices show how recent they are. (3) A business page with address, phone, website, current prices and events, with a share link that shows a neat preview card on WhatsApp and Facebook. (4) Customer enquiries: a 'Send enquiry' button on listings passes the customer's message to the business. (5) Events: businesses and promoters can list events, which appear when people ask what is on. (6) Clothing items can show a 'See it on you' outfit preview so shoppers can see how they might look. (7) Local to Saint Vincent and the Grenadines. (8) For TAXI DRIVERS and taxi companies (and similar service providers): they can be listed in AVA's directory under taxi services, so visitors searching for a taxi find their name, phone and area; they can set up the listing and post their rates the same way; their page has a share link and an enquiry button so passengers can message them; and because AVA shows passengers the official Ministry fares (airport, Kingstown, cruise ship berth) and an honest distance-based estimate elsewhere, passengers arrive knowing roughly what a fair fare is. Pre-booked jobs: customers can post an airport pick-up or transfer ahead of time on AVA's Jobs page (https://askvincy.com/jobs/), giving the date and details; the AVA dispatcher reviews each job before it goes out to drivers, so drivers can pick up pre-booked airport and transfer work through AVA. Share the Jobs page link when asked how drivers get this work or how a customer books a transfer ahead. Do not say AVA dispatches taxis instantly, runs a ride-hailing service, guarantees passengers or sets the price. For other trades, tailor to these same real features and do not invent others. (9) For RESTAURANTS, bars, bakeries and food stalls: the owner texts their menu to AVA, one item per line with its price, and AVA draws a clean menu board for their AVA page, showing the restaurant's name, logo, contact details and the date it was last updated. They approve it with a YES before it goes live, and can send a new menu any time to replace the old one (for example for daily specials). They can choose between four looks (teal, chalkboard, cream or sunset), add their logo, and set their own contact line. Customers see the menu on the restaurant's AVA page with a Place order button: the customer types their order, name and phone number and it is sent straight to the restaurant, and the restaurant contacts them to confirm the order and the price. There is also a Share menu button so the menu can be sent on WhatsApp or Facebook with a preview of the menu board. Customers can also search by dish: when someone asks AVA where to get, for example, fried chicken or roti, AVA searches every restaurant's current menu and shows the restaurants that list that dish, with the item, its price and a link to open the menu and order, so a restaurant with a current menu is found for the dishes it serves. The menu is also written out as text on the restaurant's page, so Google can find its dishes and prices, and AVA has public food pages listing who serves each dish (search engines take time and ranking is never guaranteed). The restaurant can also get a printable poster, in A4 and a square size for social media, with a QR code: customers scan it with their phone camera and land on the restaurant's AVA page and menu. AVA does not take payment for orders and does not deliver. Do not say that AVA posts menus to Facebook for the restaurant, that orders are guaranteed, or that a restaurant will rank first in Google or in AVA's answers. Limits to be honest about: AVA does not take payments, make bookings or deliver; it connects customers with the business. Do not promise sales, customers or traffic numbers. Listing is a paid monthly subscription: do not quote a price or promise a start date, the AVA team confirms pricing when they get in touch. The same form is at https://askvincy.com/#list for anyone who needs it. Never name Telegram or any messaging app in your reply: say owners send things to AVA, and that the AVA team explains how when they get in touch. Reply briefly and warmly, do not ask for their details here.";
          }

          else if(toolUse.name === 'query_events'){
            const evData = await avaCore.queryEvents(toolUse.input.island, toolUse.input.keyword);
            noteShown('event', (evData.results || []).map(e => e.listing_id));
            content = evData.results && evData.results.length
              ? evData.results.map(e => `${e.title} — ${e.when}${e.venue ? ' at ' + e.venue : ''}${e.island ? ' (' + e.island + ')' : ''}. Organiser: ${e.organiser || 'unknown'}.${e.description ? ' ' + e.description : ''}${e.ticket_price != null ? ' Ticket: EC$' + e.ticket_price + '.' : ''}${e.ticket_info ? ' ' + e.ticket_info : ''}${e.flyer_url ? ' [flyer: ' + e.flyer_url + ']' : ''}`).join('\n\n')
              : (evData.note || 'No upcoming events listed.');
          }

          else if(toolUse.name === 'query_taxi_fare'){
            const fareData = await avaCore.queryTaxiFare(toolUse.input.origin, toolUse.input.destination);
            if(fareData.type === 'official' && fareData.origin_type === 'airport'){
              content = `REAL OFFICIAL RATE (Ministry of Transport and Works, AIA to ${fareData.place}): EC$${fareData.regular_fare} regular, EC$${fareData.after_hours_fare} after hours, for 1-3 passengers, plus EC$${fareData.additional_passenger_fee} per additional passenger. State this confidently as the official government rate.`;
            } else if(fareData.type === 'official' && fareData.origin_type === 'kingstown'){
              content = `REAL OFFICIAL RATE (Ministry of Transport and Works, Kingstown to ${fareData.place}): EC$${fareData.regular_fare} regular, EC$${fareData.after_hours_fare} after hours — PER PASSENGER, not flat for the group. State this confidently as the official government rate, and be clear it's per person.`;
            } else if(fareData.type === 'official_tiered'){
              const tierText = fareData.tiers.map(t => `${t.passenger_tier.replace(/_/g, ' ')} passengers, ${t.trip_type}: EC$${t.regular_fare} regular${t.after_hours_fare ? `, EC$${t.after_hours_fare} after hours` : ' (no after-hours rate published for return trips)'}`).join('; ');
              content = `REAL OFFICIAL RATES (Ministry of Transport and Works, Cruise Ship Berth to ${fareData.place}): ${tierText}. State these confidently as official government rates.`;
            } else if(fareData.type === 'estimate'){
              const caveat = fareData.long_distance_caveat
                ? ' This is a genuinely long route — the derived rate is well-verified for shorter and medium trips, but real fares for long, remote routes (mountainous leeward/far-windward roads) don\'t scale perfectly linearly, so treat this figure as rougher than a shorter-trip estimate.'
                : '';
              content = `ESTIMATE ONLY, NOT AN OFFICIAL RATE — the official tables only cover specific published routes. Based on the REAL driving distance (${fareData.real_distance_miles} miles, from Google Maps) between "${fareData.origin}" and "${fareData.destination}", applying the same per-mile rate implied by the official table: roughly EC$${fareData.estimated_fare}.${caveat} You MUST tell the person this is an estimate, not a confirmed rate.`;
            } else {
              content = fareData.note || 'No taxi fare data available for this route.';
            }
          }

          else if(toolUse.name === 'query_bus_fare'){
            const busData = await avaCore.queryBusFare(toolUse.input.origin, toolUse.input.destination);
            if(busData.type === 'official'){
              content = `REAL OFFICIAL BUS FARE (Ministry of Transport and Works, ${busData.hub} to ${busData.place}): EC$${busData.regular_fare} regular. School children in uniform pay 50%: EC$${busData.student_fare}. State this confidently as the official government rate.`;
            } else {
              content = busData.note || 'No bus fare data available for this route.';
            }
          }

          else if(toolUse.name === 'query_settlement_classification'){
            const settlementData = await avaCore.querySettlementClassification(toolUse.input.place);
            if(settlementData.type === 'official'){
              content = `Official classification (National Physical Development Plan, 2021 draft): ${settlementData.name} is designated a ${settlementData.typology}, with a "${settlementData.spatial_strategy}" spatial strategy. Note this is a 2021 DRAFT planning document, not necessarily final/adopted policy — mention this is planning classification, not a tourist or business fact.`;
            } else {
              content = settlementData.note || 'No classification data available for this place.';
            }
          }

          else if(toolUse.name === 'plan_trip'){
            const plan = await avaCore.planTrip(
              toolUse.input.origin, toolUse.input.destination, toolUse.input.departure_date,
              toolUse.input.total_budget, toolUse.input.island
            );
            const flightsText = Array.isArray(plan.flights) && plan.flights.length
              ? plan.flights.map(f => `${f.airline}: $${f.price} ${f.currency}, departs ${f.departsAt}`).join('; ')
              : (plan.flights && plan.flights.error ? `Flight search failed: ${plan.flights.error}` : 'No flights found for this route/date.');
            const accomText = plan.accommodation.results && plan.accommodation.results.length
              ? plan.accommodation.results.map(a => a.name).join(', ')
              : "No accommodation listings in AVA's directory yet for this island — be honest about this gap rather than inventing options.";
            const carText = plan.car_rental.results && plan.car_rental.results.length
              ? plan.car_rental.results.map(c => c.name).join(', ')
              : "No car rental listings in AVA's directory yet for this island — be honest about this gap rather than inventing options.";
            const foodText = plan.food.results && plan.food.results.length
              ? plan.food.results.map(f => f.name).join(', ')
              : "No restaurant listings found for this island.";

            content = `Trip plan for a $${toolUse.input.total_budget} total budget:

Budget split: flights $${plan.budget_split.flights.toFixed(0)}, accommodation $${plan.budget_split.accommodation.toFixed(0)}, car rental $${plan.budget_split.car_rental.toFixed(0)}, food $${plan.budget_split.food.toFixed(0)}.

Flights (live from Duffel): ${flightsText}

Accommodation (from AVA's own local directory, not international chains): ${accomText}

Car rental (from AVA's own local directory, not international chains): ${carText}

Food (from AVA's own local directory): ${foodText}

IMPORTANT: accommodation and car rental come from AVA's own directory and may be sparse or empty right now — never invent listings that weren't returned. Present the budget split as a starting suggestion, not a fixed rule — mention the person can adjust it.`;
          }

          else if(toolUse.name === 'query_health_data'){
            const healthData = await avaCore.queryHealthData(toolUse.input.indicator);
            content = healthData.values && healthData.values.length
              ? `${healthData.indicator} (source: WHO Global Health Observatory): ` + healthData.values.map(v => `${v.year}: ${v.value}`).join(', ')
              : (healthData.note || 'No data available for that indicator.');
          }

          else if(toolUse.name === 'query_weather'){
            const weatherData = await avaCore.queryWeather();
            content = weatherData.current
              ? `Current in Kingstown, SVG (source: Open-Meteo): ${weatherData.current.temperature_c}°C, wind ${weatherData.current.wind_speed_kmh} km/h from ${weatherData.current.wind_direction_deg}°, precipitation ${weatherData.current.precipitation_mm}mm. Next few days: ` + weatherData.daily.map(d => `${d.date}: ${d.low_c}-${d.high_c}°C, ${d.precipitation_mm}mm rain`).join('; ')
              : (weatherData.note || 'No weather data available.');
          }

          else if(toolUse.name === 'query_marine_conditions'){
            const marineData = await avaCore.queryMarineConditions();
            content = marineData.wave_height_m !== undefined && marineData.wave_height_m !== null
              ? `Current marine conditions off SVG (source: Open-Meteo Marine, ICON Wave model): wave height ${marineData.wave_height_m}m from ${marineData.wave_direction_deg}°, wave period ${marineData.wave_period_s}s. Swell: ${marineData.swell_wave_height_m}m height, ${marineData.swell_wave_period_s}s period. Wind waves: ${marineData.wind_wave_height_m}m.`
              : (marineData.note || 'No marine conditions data available.');
          }

          else if(toolUse.name === 'query_fuel_context'){
            const fuelData = await avaCore.queryFuelContext();
            content = fuelData.recent_surcharge_news
              ? `Most recent actual VINLEC surcharge announcement from AVA's news database: "${fuelData.recent_surcharge_news.topic}" (${new Date(fuelData.recent_surcharge_news.published_at).toDateString()}) — ${fuelData.recent_surcharge_news.body} [source: ${fuelData.recent_surcharge_news.source_url}].

Real regulatory context: VINLEC's fuel surcharge is not arbitrary — it is governed by the Electricity Supply Act, with two separate internal VINLEC sections vetting the calculation. The government has set relief thresholds: if the surcharge exceeds EC$0.71/kWh, VINLEC must provide a 50% matching discount; above EC$0.77/kWh, a full 100% match applies.

IMPORTANT — how to use this: report the most recently announced rate as a fact about the past only. Do NOT predict, forecast, or imply what the surcharge will do next. Even VINLEC's own CEO has publicly said he "cannot offer a guarantee due to the volatility of global markets" and can only be "hopeful." If asked for an outlook, share the real most-recent rate and the real mechanism, and be explicit that you can't responsibly predict direction — that would require guessing at a genuinely volatile global market that professionals themselves won't forecast confidently.`
              : (fuelData.note || 'No fuel surcharge data available.');
          }

          else if(toolUse.name === 'query_scholarships'){
            const scholarshipData = await avaCore.queryScholarships();
            content = scholarshipData.results && scholarshipData.results.length
              ? scholarshipData.results.map(s => {
                  const verified = s.last_verified_at ? new Date(s.last_verified_at).toDateString() : 'unknown date';
                  return `"${s.name}" (${s.provider || 'provider unknown'}): ${s.description || ''} Eligibility: ${s.eligibility || 'not specified'}. Deadline: ${s.deadline || 'not specified'}. Apply: ${s.apply_url || 'see source'}. [Last verified ${verified} — mention this date and suggest confirming directly before applying, since deadlines can change]`;
                }).join('\n\n')
              : (scholarshipData.note || 'No scholarship data available.');
          }

          else if(toolUse.name === 'query_reference_knowledge'){
            const refData = await avaCore.queryReferenceKnowledge(toolUse.input.category);
            if(refData.result){
              const dds = await avaCore.listDeepDives(toolUse.input.category);
              dds.forEach(d => addDeepDive(d.slug, d.title));
            }
            content = refData.result
              ? `${refData.result.title}: ${refData.result.summary} [Source: ${refData.result.source_url || 'unknown'}, last verified ${refData.result.last_verified_at ? new Date(refData.result.last_verified_at).toDateString() : 'unknown'}]`
              : (refData.note || 'No reference content available.');
          }

          else if(toolUse.name === 'query_deep_dive'){
            if(deepDiveFullTextCount >= 1){
              // Checked and incremented synchronously, before any await —
              // safe even if Claude requested two documents in the same
              // batch, since JS never interleaves between two synchronous
              // statements. Applies to every call now, not just
              // slug-specific ones — a no-slug call also returns a full
              // document's body eagerly, so it counts against the cap too.
              content = 'Only one full deep-dive document can be retrieved per request. Please synthesize your answer from the document already retrieved, or mention by name that more exists, rather than fetching another full document.';
            } else {
              deepDiveFullTextCount++;
              const deepData = await avaCore.queryDeepDive(toolUse.input.category, toolUse.input.slug);
              if(deepData.result){
                const othersNote = deepData.others && deepData.others.length
                  ? ` (${deepData.others.length} more document${deepData.others.length > 1 ? 's' : ''} also exist${deepData.others.length > 1 ? '' : 's'} for this category: ${deepData.others.map(d => `"${d.title}" (slug: ${d.slug})`).join(', ')} — mention these by name if relevant, don't fetch them unless the person specifically asks for one)`
                  : '';
                // Truncated specifically here, not in queryDeepDive itself —
                // MCP clients call that function directly too, and don't
                // share this Netlify-timeout constraint, so they should
                // still get the complete document. This dispatch path is
                // the one actually at risk: a real production 504 traced
                // directly to a full ~15,000-character document being added
                // on top of an already-substantial prior conversation
                // history (the previous turn's own generated response),
                // for both the tool-decision call and the final synthesis —
                // a combination never exercised by earlier fresh-conversation
                // testing, which only ever measured the document in isolation.
                addDeepDive(deepData.result.slug, deepData.result.title);
                if(!String(deepData.result.slug).startsWith('wildlife-')) addPlaceCard(deepData.result.title, '', deepData.result.photo_url, deepData.result.photo_credit, deepData.result.photo_source_url);
                (deepData.others || []).forEach(o => addDeepDive(o.slug, o.title));
                // Only an excerpt goes to Claude. The complete document is
                // served by a button that reads it straight from the database
                // (no Claude involved), so the answer here stays short and
                // fast instead of a long retelling that risks the timeout.
                const MAX_DEEP_DIVE_CHARS = 2500;
                let bodyText = deepData.result.body;
                let truncationNote = '';
                if(bodyText.length > MAX_DEEP_DIVE_CHARS){
                  bodyText = bodyText.slice(0, MAX_DEEP_DIVE_CHARS);
                  truncationNote = `\n\n[This is only an excerpt. The person is being shown a button under your reply that opens the complete document, so write a brief summary (about 150 words) of the highlights and tell them they can tap the button below to read all of it. Do not say or imply this excerpt is the whole document.]`;
                }
                content = `=== ${deepData.result.title} ===\n${bodyText}${truncationNote}\n[Source: ${deepData.result.source_url || 'unknown'}]${othersNote}`;
              } else {
                content = deepData.note || 'No deep-dive content available.';
              }
            }
          }

          else if(toolUse.name === 'search_knowledge_base'){
            const hasDeepBudget = deepDiveFullTextCount < 1;
            const searchData = await avaCore.searchKnowledgeBase(toolUse.input.query);
            const parts = [];
            if(searchData.referenceMatch){
              const r = searchData.referenceMatch;
              parts.push(`Reference (${r.category}): ${r.title} — ${r.summary} [Source: ${r.source_url || 'unknown'}]`);
            }
            if(searchData.deepDiveMatch){
              // Shares the exact same cap as query_deep_dive — both draw
              // full document bodies from the same table, so the size risk
              // is identical regardless of which tool actually fetched it.
              if(hasDeepBudget){
                deepDiveFullTextCount++;
                const d = searchData.deepDiveMatch;
                addDeepDive(d.slug, d.title);
                const MAX_DEEP_DIVE_CHARS = 2500;
                let bodyText = d.body;
                let truncationNote = '';
                if(bodyText.length > MAX_DEEP_DIVE_CHARS){
                  bodyText = bodyText.slice(0, MAX_DEEP_DIVE_CHARS);
                  truncationNote = `\n\n[Excerpt only. The person is being shown a button under your reply that opens the complete document — summarize briefly and point them to it. Do not imply this excerpt is the whole document.]`;
                }
                parts.push(`Deep-dive document (${d.category}): === ${d.title} ===\n${bodyText}${truncationNote}\n[Source: ${d.source_url || 'unknown'}]`);
              } else {
                addDeepDive(searchData.deepDiveMatch.slug, searchData.deepDiveMatch.title);
                parts.push(`A matching deep-dive document ("${searchData.deepDiveMatch.title}") also exists, but a full document has already been retrieved this request — mention it by name if relevant, don't fetch its full text.`);
              }
            }
            if(searchData.otherDeepDives && searchData.otherDeepDives.length){
              parts.push(`Other documents that also mention this (titles only): ${searchData.otherDeepDives.map(o => `"${o.title}"`).join('; ')}. If the person wants more, name them or ask which they want.`);
            }
            content = parts.length ? parts.join('\n\n') : (searchData.note || 'Nothing found.');
          }

          const toolElapsedMs = Date.now() - toolStartTime;
          console.log(`Tool timing — ${toolUse.name}: ${toolElapsedMs}ms — input: ${JSON.stringify(toolUse.input)} — returned: ${String(content).slice(0, 400)}`);

          return { toolUse, content, retailResultEntry };
        };
        // One failed lookup must not sink the whole answer: the model is told the lookup failed and answers around it, and the failure is logged.
        const toolExecutions = await Promise.all(toolUseBlocks.map(async (toolUse) => {
          try{ return await runToolUse(toolUse); }
          catch(toolErr){
            console.error(`Tool failed — ${toolUse.name}:`, toolErr && toolErr.message);
            await logHealth('tool_error', { tool: toolUse.name, message: String((toolErr && toolErr.message) || toolErr).slice(0, 200) });
            return { toolUse, content: 'That lookup failed just now. Tell the person you could not check it right now and to try again in a moment. Do not guess the answer.', retailResultEntry: null };
          }
        }));

        // Promise.all preserves input order in its output regardless of
        // which call actually finished first, so rebuilding both arrays
        // here — rather than pushing inside the parallel section above —
        // guarantees results land in the same order the person asked for
        // their items in, not whichever database round-trip happened to
        // come back first.
        const toolResults = toolExecutions.map(({ toolUse, content }) => ({ type: 'tool_result', tool_use_id: toolUse.id, content }));
        toolExecutions.forEach(({ retailResultEntry }) => {
          if(Array.isArray(retailResultEntry)) retailResults.push(...retailResultEntry);
          else if(retailResultEntry) retailResults.push(retailResultEntry);
        });

        messages = messages.concat([
          { role: 'assistant', content: data.content },
          { role: 'user', content: toolResults },
        ]);
        continue;
      }

      if(data.stop_reason === 'pause_turn'){
        // A server-side web search paused the turn partway. Hand the partial
        // response straight back so it can finish — previously this fell
        // through and ended the request, sometimes with no text at all. The
        // loop cap and the time budget still bound how long this can go on.
        messages = messages.concat([{ role: 'assistant', content: data.content }]);
        continue;
      }

      if(data.stop_reason === 'tool_use'){
        // a web_search call resolves within the same response chain server-side (Anthropic-hosted);
        // if we land here it means no further custom tool is pending — stop rather than loop forever.
        break;
      }
      break;
    }

    // Last attempt: the loop can end with no text at all (a search that
    // finished without writing anything, the loop cap reached right after a
    // tool call, and similar). Rather than show the generic "couldn't work
    // that out" reply when there is still time, make one final plain-text
    // call that cannot use any tool and must answer from what is in hand.
    if(!finalText && !budgetExceeded){
      const remaining = HARD_MS - (Date.now() - startTime);
      if(remaining >= MIN_CALL_MS){
        try{
          let lastMsgs = messages;
          const tail = lastMsgs[lastMsgs.length - 1];
          if(tail && tail.role === 'assistant'){
            lastMsgs = lastMsgs.concat([{ role: 'user', content: 'Please answer now, in plain text, from what you have.' }]);
          }
          const lastData = await callClaude(lastMsgs, { timeoutMs: remaining, noTools: true });
          const lastText = (lastData.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n\n');
          if(lastText){
            finalText = lastText;
            console.log(`Last-attempt answer used after ${Date.now() - startTime}ms`);
          }
        } catch(lastErr){
          console.log('Last-attempt call failed (non-fatal):', lastErr.name, lastErr.message);
        }
      }
    }

    if(budgetExceeded){
      console.log(`Budget exceeded after ${Date.now() - startTime}ms — answering with what was gathered`);
      const haveCards = !!(directoryResults || (retailResults && retailResults.length) || newsResults || ferryResults || luckyNumbers || linkCard);
      const slowNote = haveCards
        ? "I'm running slower than usual on this one, so I couldn't finish my full answer — here's what I found so far."
        : "That one is taking longer than usual and I couldn't finish in time. Please try again, or ask it a little more specifically.";
      finalText = finalText ? `${finalText}\n\n_${slowNote}_` : slowNote;
    }
    if(!finalText) finalText = "I couldn't quite work that one out — could you rephrase, or ask something more specific?";
    // Wildlife questions: show the photo of the species asked about (not a generic guide photo).
    if(deepDives && deepDives.some(d => String(d.slug).startsWith('wildlife-'))){
      try{
        const lastIn = incoming[incoming.length - 1];
        const asked = lastIn && typeof lastIn.content === 'string' ? lastIn.content : '';
        const found = await avaCore.matchSpeciesPhotos(asked, 2);
        found.forEach(sp => addPlaceCard(sp.common_name, sp.scientific_name || '', sp.photo_url, sp.photo_credit, sp.photo_source_url));
      } catch(e){ console.error('species photo match failed (non-fatal):', e.message); }
    }
    await recordUsage(true, null, startTime, deviceId, lastUserText(incoming));
    // A signed snapshot the visitor can choose to share. Nothing is stored unless they press Share.
    let share = null;
    try{
      if(!budgetExceeded){
        const lastIn = incoming[incoming.length - 1];
        const q = lastIn && lastIn.role === 'user' && typeof lastIn.content === 'string' ? lastIn.content.slice(0, 300) : '';
        const snap = JSON.stringify({
          v: 1, q, text: finalText, at: new Date().toISOString(),
          linkCard, retailResults: retailResults.length ? retailResults : null, newsResults, ferryResults, luckyNumbers,
          directoryResults, placeCards, routeMap, signupCard: signupCard || undefined,
        });
        if(snap.length < 150000) share = { payload: snap, sig: shareCore.signPayload(snap) };
      }
    } catch(e){ console.error('share snapshot failed (non-fatal):', e.message); }
    // Each menu card carries the restaurant's whole menu, so "View menu" can open it right in the chat.
    let menuResults = null;
    if(menuHits && menuHits.length){
      const top = menuHits.slice(0, 4);
      let full = {};
      try{ full = await avaCore.getMenus(top.map(m => m.id)); }catch(e){ /* the card still shows the matching dishes */ }
      menuResults = top.map(m => ({ id: m.id, name: m.name, island: m.island, address: m.address, items: m.items, more: m.more || 0,
        menu: full[m.id] ? full[m.id].menu_items.map(s => ({ title: s.title || 'Menu', items: (s.items || []).map(i => ({ name: i.name, price: i.price || null, note: i.note || null })) })) : null }));
    }
    return { statusCode: 200, headers: CORS, body: JSON.stringify({ text: finalText, slow: budgetExceeded || undefined, linkCard, retailResults: retailResults.length ? retailResults : null, newsResults, ferryResults, luckyNumbers, directoryResults, menuResults, deepDives, placeCards, routeMap, signupCard: signupCard || undefined, share }) };
  } catch(err){
    console.error('ava-chat error:', err);
    await recordUsage(false, err && err.message, startTime, deviceId);
    // Claude itself is unavailable (out of credit, bad key, rate limit, overloaded or down):
    // say so in AVA's own voice instead of a generic error, and let the page keep it out of the conversation history.
    if(isClaudeUnavailable(err)){
      const lastTxt = (() => { const m = Array.isArray(incoming) ? incoming[incoming.length - 1] : null; return m && m.role === 'user' && typeof m.content === 'string' ? m.content.slice(0, 300) : ''; })();
      if(SIGNUP_INTENT.test(lastTxt)){
        return { statusCode: 200, headers: CORS, body: JSON.stringify({ text: "AVA helps local businesses get found: AVA strategically places your products in front of buyers based on price and location, so people who ask for prices, places and events in plain words see yours. You can post prices by sending a photo or a stock list, restaurants can publish a menu with a Place order button, and every business gets a page with a share link and customer enquiries. Fill in the short form below and the AVA team will tell you more. \ud83e\udd9c", signupCard: true }) };
      }
      return { statusCode: 200, headers: CORS, body: JSON.stringify({ unavailable: true, text: ON_A_BREAK }) };
    }
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'Something went wrong. Please try again in a moment.' }) };
  }
};

// Exported alongside the handler so these can be called directly by a
// future MCP server tool, without going through Claude's conversational
// loop or duplicating any logic — the same principle already applied to
// getProductInterestSummary in admin-interest.js.
//
// Deliberately NOT exported: callClaude (Anthropic-specific orchestration,
// the one piece that genuinely isn't reusable across agent frameworks —
// see the earlier cross-compatibility discussion), buildSystemPrompt
// (Claude-conversation-specific), hashDeviceId/logUnansweredQuery/
// logProductInterest (internal side-effects, not queryable capabilities),
// and the small numeric helpers used only internally by generateLuckyNumbers.
exports.queryRetailPriceDB = avaCore.queryRetailPriceDB;
exports.queryNewsDB = avaCore.queryNewsDB;
exports.queryEconomicData = avaCore.queryEconomicData;
exports.queryImfData = avaCore.queryImfData;
exports.queryFerrySchedule = avaCore.queryFerrySchedule;
exports.generateLuckyNumbers = avaCore.generateLuckyNumbers;
exports.queryDirectory = avaCore.queryDirectory;
exports.queryHealthData = avaCore.queryHealthData;
exports.queryFuelContext = avaCore.queryFuelContext;
exports.queryWeather = avaCore.queryWeather;
exports.queryMarineConditions = avaCore.queryMarineConditions;
exports.queryScholarships = avaCore.queryScholarships;
exports.queryReferenceKnowledge = avaCore.queryReferenceKnowledge;
exports.queryPointsOfInterest = avaCore.queryPointsOfInterest;
exports.planTrip = avaCore.planTrip;
exports.queryTaxiFare = avaCore.queryTaxiFare;
exports.queryBusFare = avaCore.queryBusFare;
exports.querySettlementClassification = avaCore.querySettlementClassification;
exports.buildDeepLink = avaCore.buildDeepLink;
