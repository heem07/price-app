// Pharmacy pilot — Gardenia, Hair Care (530) and Baby (708) only.
//
// Its own budget, its own cursor, its own store file. It never touches the
// 13-store rotation's requests, and it stays off until WOO_STORES=1.
// Nothing here publishes: it only fills products-db/gardenia.json, which
// canonical reads like any other store. The pharmacy prices reach the app only
// when the data workflow runs canonical and publish, which is a separate decision.
//
// WooCommerce Store API: public, no key, no login. Prices arrive in minor units.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DB_DIR = path.join(ROOT, 'products-db');
const CURSOR_FILE = path.join(DB_DIR, '_pilot.json');
const BASE = 'https://gardeniapharmacies.com';
const CATS = [
  { id: 530, name: 'Hair Care' },
  { id: 708, name: 'Baby' },
];
const PER = 100;
const POLITE_MS = 450;
const BUDGET = Number(process.env.PILOT_BUDGET || 28);
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0', 'Accept-Language': 'ar-EG,ar;q=0.9' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function loadCursor() {
  try { return JSON.parse(fs.readFileSync(CURSOR_FILE, 'utf8')); }
  catch { return { cat: 0, page: 1, done: false }; }
}
function saveCursor(c) {
  fs.mkdirSync(DB_DIR, { recursive: true });
  fs.writeFileSync(CURSOR_FILE, JSON.stringify(c, null, 1));
}

async function fetchPage(cat, page) {
  const url = `${BASE}/wp-json/wc/store/products?per_page=${PER}&page=${page}&category=${cat}`;
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('http ' + r.status);
  return r.json();
}

async function main() {
  if (process.env.WOO_STORES !== '1') {
    console.log('pilot: skipped (WOO_STORES is not 1) — nothing crawled, nothing written');
    return;
  }
  const cursor = loadCursor();
  if (cursor.done) { console.log('pilot: already complete; reset products-db/_pilot.json to run again'); return; }

  const { upsert } = require('../db-upsert');
  let used = 0, rows = 0;
  const perCat = {};
  while (used < BUDGET && !cursor.done) {
    const cat = CATS[cursor.cat];
    if (!cat) { cursor.done = true; break; }
    let list;
    try { list = await fetchPage(cat.id, cursor.page); }
    catch (e) { console.log(`pilot: ${cat.name} page ${cursor.page} failed: ${e.message}`); break; }
    used++;
    if (!Array.isArray(list) || !list.length) {
      cursor.cat++; cursor.page = 1;
      continue;
    }
    const found = [];
    for (const p of list) {
      const pr = p.prices || {};
      const minor = typeof pr.currency_minor_unit === 'number' ? pr.currency_minor_unit : 2;
      const scale = Math.pow(10, minor);
      const price = pr.price != null ? Number(pr.price) / scale : NaN;
      if (!(price > 0) || p.is_in_stock === false) continue;
      const reg = pr.regular_price != null ? Number(pr.regular_price) / scale : null;
      found.push({
        id: String(p.id),
        title: (p.name || '').trim(),
        price,
        oldPrice: reg && reg > price ? reg : null,
        url: p.permalink || BASE,
        image: (p.images && p.images[0] && p.images[0].src) || null,
      });
    }
    const res = upsert(DB_DIR, 'gardenia', found, today());
    rows += found.length;
    perCat[cat.name] = (perCat[cat.name] || 0) + found.length;
    console.log(`pilot: ${cat.name} page ${cursor.page} -> ${found.length} rows, store total ${res.total}`);
    if (list.length < PER) { cursor.cat++; cursor.page = 1; }
    else cursor.page++;
    saveCursor(cursor);
    await sleep(POLITE_MS);
  }
  console.log(`pilot: requests=${used} rows=${rows} perCategory=${JSON.stringify(perCat)} done=${cursor.done}`);
}

main().catch((e) => { console.error('pilot: failed:', e.message); process.exit(1); });
