// Usage: node tools/electoral/load.js schedule.pdf "https://electoral.gov.vc/...pdf"
// Reads the Electoral Office registration schedule PDF (real text, via pdftotext), writes
// netlify/functions/electoral-data/schedule.json and prints every line that looks wrong, for Rohan to check before it is merged.
const { execFileSync } = require('child_process');
const fs = require('fs'); const path = require('path');
const { parseSchedule } = require('../../netlify/functions/electoral-core.js');
const [pdf, url] = process.argv.slice(2);
if (!pdf) { console.error('give the PDF path'); process.exit(1); }
const text = execFileSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8' });
const { entries, warnings } = parseSchedule(text);
const out = { source: url || null, loaded_at: new Date().toISOString().slice(0, 10), entries };
fs.writeFileSync(path.join(__dirname, '../../netlify/functions/electoral-data/schedule.json'), JSON.stringify(out, null, 1));
const cons = [...new Set(entries.map((e) => e.constituency))];
console.log(`${entries.length} lines, ${cons.length} constituencies: ${cons.join(', ')}`);
console.log(warnings.length ? `CHECK THESE ${warnings.length}:\n` + warnings.join('\n') : 'no problems found');
