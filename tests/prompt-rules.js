// Guards AVA's instructions against drifting out of step with her tools. These are the mistakes that have actually
// happened: an old rule telling her vehicles pay an "environmental tax" and to send people to the Customs calculator
// (so the landed-cost tool was never used), and an old voter-list rule that overrode the ID-card tool.
// Reads the source file, so it needs no network and no keys.
const fs = require('fs'), path = require('path');
const assert = require('assert');
const src = fs.readFileSync(process.env.AVA_CHAT_SRC || path.join(__dirname, '../netlify/functions/ava-chat.js'), 'utf8');
let pass = 0, fail = 0;
const t = (n, f) => { try { f(); pass++; } catch (e) { fail++; console.log('FAIL', n, '-', e.message); } };

const promptStart = src.indexOf('return `You are AVA');
const promptEnd = src.indexOf('Keep answers to a few short paragraphs');
assert(promptStart > 0 && promptEnd > promptStart, 'could not find the system prompt in ava-chat.js');
const prompt = src.slice(promptStart, promptEnd);

const toolsBlock = src.slice(src.indexOf('const TOOLS = ['), src.indexOf('const CUSTOM_TOOL_NAMES') > 0 ? src.indexOf('const CUSTOM_TOOL_NAMES') : undefined);
const defined = [...src.slice(src.indexOf('const TOOLS = [')).matchAll(/^ {4}name: '([a-z_]+)'/gm)].map(m => m[1]);
const listed = (src.match(/const CUSTOM_TOOL_NAMES = \[([^\]]+)\]/) || [, ''])[1].match(/'([a-z_]+)'/g).map(x => x.replace(/'/g, ''));
const dispatched = [...src.matchAll(/toolUse\.name === '([a-z_]+)'/g)].map(m => m[1]);
const lines = prompt.split('\n').filter(l => l.startsWith('- '));

t('every defined tool is in CUSTOM_TOOL_NAMES', () => { const miss = defined.filter(n => !listed.includes(n)); assert.deepStrictEqual(miss, []); });
t('every name in CUSTOM_TOOL_NAMES has a definition', () => { const miss = listed.filter(n => !defined.includes(n)); assert.deepStrictEqual(miss, []); });
t('every tool has a dispatch branch', () => { const miss = defined.filter(n => !dispatched.includes(n)); assert.deepStrictEqual(miss, []); });
t('the prompt only names tools that exist', () => {
  const named = new Set(prompt.match(/\b(?:query|search|estimate|offer|get|plan|generate)_[a-z_]+\b/g) || []);
  const unknown = [...named].filter(n => !defined.includes(n) && !['search_google_places'].includes(n) || false).filter(n => !defined.includes(n));
  assert.deepStrictEqual(unknown, []);
});
t('deep-link service types named in the prompt exist in the tool enum', () => {
  const enumM = src.match(/service_type: \{ type: 'string', enum: \[([^\]]+)\]/);
  const en = enumM[1].match(/'([a-z_]+)'/g).map(x => x.replace(/'/g, ''));
  const used = [...prompt.matchAll(/service_type \\?"([a-z_]+)\\?"/g)].map(m => m[1]);
  assert.deepStrictEqual(used.filter(u => !en.includes(u)), []);
});
t('no rule says vehicles pay an environmental tax', () => {
  const bad = lines.filter(l => /(vehicles?|cars?)[^.]{0,60}(separate )?environmental (tax|levy)/i.test(l) && !/not an? ['"]?environmental tax/i.test(l));
  assert.deepStrictEqual(bad.map(l => l.slice(0, 80)), []);
});
t('vehicle duty questions go to the estimate tool, not only the calculator link', () => {
  const l = lines.find(x => /customs\/import duty questions/.test(x));
  assert(l && /estimate_landed_cost/.test(l) && /customs_vehicle/.test(l) && /only if/i.test(l));
});
t('ID card and registration go to query_registration_schedule, voter lists to the PDF link, and the two rules say so', () => {
  const idRule = lines.find(x => /query_registration_schedule/.test(x) && /National Identity Card/.test(x));
  const listRule = lines.find(x => /voter_registration/.test(x));
  assert(idRule, 'no ID-card rule');
  assert(listRule && /ONLY for the voter lists/.test(listRule) && /query_registration_schedule/.test(listRule), 'voter-list rule must defer to the schedule tool');
});
t('the legal tool is allowed to give a source link while source lines are otherwise banned', () => {
  const legal = lines.find(x => /query_legal_info/.test(x)); const banned = lines.find(x => /Don't add source lines/.test(x));
  assert(legal && /source link/.test(legal) && banned);
});
t('lottery stays out of the WhatsApp tool list, for the main and the backup model', () => { const l = src.split('\n').find(x => /^\s*tools: /.test(x) && /whatsapp/.test(x)); assert(l && /generate_lucky_numbers/.test(l), 'the tools line must filter generate_lucky_numbers on WhatsApp'); });
t('no rule tells her to give a phone number from memory', () => assert(!lines.some(l => /phone number/i.test(l) && /from (your )?memory/i.test(l) && !/never/i.test(l))));

t('the prompt gives VAT as 16% and never claims a cut to 15%', () => {
  const l = lines.filter(x => /VAT/.test(x)).join(' ');
  assert.ok(/standard VAT is 16%/.test(l), 'prompt must say 16%');
  assert.ok(!/(is|use|to) 15%/.test(l.replace(/Never say it was cut to 15%[^.]*\./, '')), 'prompt must not give 15% as the rate');
});
t('VAT questions use the check_vat tool', () => assert.ok(/check_vat/.test(prompt) && defined.includes('check_vat')));
t('a loan payment question never waits for income', () => assert.ok(/never ask for income before giving the payment/.test(prompt)));
t('WhatsApp trip plans are short and use one round of lookups', () => { const w = src.slice(src.indexOf('const WHATSAPP_STYLE'), src.indexOf('async function callClaude')); assert.ok(/trip or day plan/.test(w) && /ONE round of tool calls/.test(w) && /one line per day/.test(w) && /offer to go into any day/.test(w)); });
t('WhatsApp answer step gets the full time after lookups (no early cut-off)', () => { assert.ok(/REQ_CHANNEL === 'whatsapp'\) \{?\s*\n?\s*HARD_MS = 11500; SOFT_MS = 3000/.test(src) || /HARD_MS = 11500; SOFT_MS = 3000/.test(src)); assert.ok(/'whatsapp' \? \(opts\.noTools \? 600 : 700\) : 1000/.test(src)); });
t('WhatsApp turns thinking off (thinking used up the reply cap), with a retry if the API refuses it', () => { assert.ok(/'whatsapp' \? \{ thinking: \{ type: 'between_tools' \} \}/.test(src)); assert.ok(/delete body\.thinking/.test(src)); });
t('loan questions use check_loan and never give a verdict or a limit', () => { assert.ok(/check_loan/.test(prompt) && defined.includes('check_loan')); assert.ok(/Never give a verdict on whether to borrow/.test(prompt)); assert.ok(/never state any lender's or SVG's limit/.test(prompt)); });
t('a taxi request keeps the first answer as the pick-up and asks only for the missing place', () => { assert.ok(/When someone says they need a taxi/.test(prompt)); assert.ok(/ask only for the other one/.test(prompt)); assert.ok(/You cannot book or send a taxi/.test(prompt)); });
console.log(fail ? `prompt-rules: ${fail} failed, ${pass} passed` : `prompt-rules: all ${pass} pass`);
process.exit(fail ? 1 : 0);
