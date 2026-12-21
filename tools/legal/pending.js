// Lists guides/procedures that are drafted but not yet approved, so they can be checked against the source.
// Approve by setting "reviewed": true (and optionally "reviewed_by") on the entry in netlify/functions/legal-data/entries.json.
const d = require('../../netlify/functions/legal-data/entries.json');
const p = d.entries.filter(e => (e.kind === 'guide' || e.kind === 'procedure') && e.reviewed !== true);
p.forEach(e => console.log('\n[' + e.id + '] ' + e.title + '\n' + e.summary + '\nSource: ' + e.source_label + ' ' + e.source_url));
console.log('\n' + p.length + ' pending.');
