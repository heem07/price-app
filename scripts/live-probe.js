// live-probe.js — measures what each store adapter can actually do as a
// non-browser client (Node fetch), the same shape the phone's native HTTP
// bridge would use. One query per store, hard timeout, no retries.
//
// Usage: node scripts/live-probe.js [query]
// Output: table + /tmp/live-probe.json
//
// Stores on the do-not-probe list (fattuta, raneen, jumia, 2b, noon, rayashop,
// sigma-computer, sharafdg, dubai phone, elshawwa) are never called here.

const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const QUERY = process.argv[2] || 'سخان';
const TIMEOUT_MS = 12000;

// name -> adapter file, kind (store = live product search, flyer = poster feed)
const TARGETS = [
  ['spinneys', 'spinneys.js', 'store'],
  ['amazon', 'amazon.js', 'store'],
  ['awadserag', 'awadserag.js', 'store'],
  ['elghazawy', 'elghazawy.js', 'store'],
  ['seoudi', 'seoudi.js', 'store'],
  ['hyperone', 'hyperone.js', 'store'],
  ['dream2000', 'dream2000.js', 'store'],
  ['kimostore', 'kimostore.js', 'store'],
  ['smartkoshk', 'smartkoshk.js', 'store'],
  ['compumarts', 'compumarts.js', 'store'],
  ['darelcomputer', 'darelcomputer.js', 'store'],
  ['prifix', 'prifix.js', 'store'],
  ['zoka', 'zoka.js', 'store'],
  ['tradeline', 'tradeline.js', 'store'],
  ['btech', 'btech.js', 'store'],
  ['farmbox', 'farmbox.js', 'store'],
  ['telegram-siam', 'telegram-siam.js', 'store'],
  ['bim-flyers', 'bim-flyers.js', 'flyer'],
  ['tsawq-flyers', 'tsawq-flyers.js', 'flyer'],
  ['clicflyer-flyers', 'clicflyer-flyers.js', 'flyer'],
];

const withTimeout = (p, ms) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error('timeout ' + ms + 'ms')), ms)),
]);

(async () => {
  const rows = [];
  for (const [name, file, kind] of TARGETS) {
    const row = { name, kind, ms: null, ok: false, count: 0, sample: null, error: null };
    const t0 = Date.now();
    try {
      const mod = require(path.join(ROOT, 'adapters', file));
      const fn = mod.search || (mod.default && mod.default.search);
      if (typeof fn !== 'function') throw new Error('no search() export');
      const res = await withTimeout(Promise.resolve(fn(QUERY)), TIMEOUT_MS);
      row.ms = Date.now() - t0;
      const arr = Array.isArray(res) ? res : (res && res.results) || [];
      row.ok = true;
      row.count = arr.length;
      if (arr[0]) row.sample = { title: String(arr[0].title || '').slice(0, 60), price: arr[0].price, store: arr[0].store };
    } catch (e) {
      row.ms = Date.now() - t0;
      row.error = String(e && e.message || e).slice(0, 160);
    }
    rows.push(row);
    const state = row.ok ? 'OK ' + row.count + ' results' : 'FAIL ' + row.error;
    console.log([row.name.padEnd(18), String(row.ms).padStart(6) + 'ms', state].join(' | '));
  }
  fs.writeFileSync('/tmp/live-probe.json', JSON.stringify({ query: QUERY, at: new Date().toISOString(), rows }, null, 1));
  const ok = rows.filter((r) => r.ok && r.count > 0);
  console.log('\n' + ok.length + '/' + rows.length + ' stores returned results for "' + QUERY + '"');
  console.log('under 5s: ' + rows.filter((r) => r.ok && r.ms < 5000).length);
})();
