// Append which El Ghazawy categories returned HTTP 500 in a run, so a pattern
// (one shelf vs the whole store) is visible over days instead of guessed.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const day = process.argv[2] || new Date().toISOString().slice(0, 10);
const hist = path.join(root, 'history', day + '.json');
const out = path.join(root, 'docs', 'ghazawy-500-log.jsonl');
if (!fs.existsSync(hist)) { console.log('no history for ' + day); process.exit(0); }
const h = JSON.parse(fs.readFileSync(hist, 'utf8'));
const errs = (h.errors || []).filter((e) => /ghazawy|غزاوي/i.test(e) && /50\d/.test(e));
const cats = errs.map((e) => e.split(':')[0].trim());
const row = { day, count: cats.length, cats };
fs.appendFileSync(out, JSON.stringify(row) + '\n');
console.log('logged ' + day + ': ' + cats.length + ' ghazawy errors -> ' + cats.join(', '));
