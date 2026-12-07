// Full-catalog crawler — grows the product database toward "every product".
// Public endpoints only, sequential, ~450ms between requests.
// RESUMABLE: each invocation crawls at most REQUEST_BUDGET requests, saves a
// per-store cursor in products-db/_state.json, and exits. Run it repeatedly
// (snapshot.bat loops it) until it prints "all complete" — a full pass takes
// ~230 requests, i.e. about 6 invocations of ~2 minutes each.
// Output: products-db/<store>.json — upserted per product id with first/last
// seen dates and a per-day price map, so price history accumulates per product.

const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DB_DIR = path.join(ROOT, 'products-db');
const STATE_FILE = path.join(DB_DIR, '_state.json');
// When each store last finished a full pass. Survives --reset on purpose: the
// cursors restart, the history of who finished when does not.
const COMPLETE_FILE = path.join(DB_DIR, '_complete.json');
function loadComplete() {
  try { return JSON.parse(fs.readFileSync(COMPLETE_FILE, 'utf8')); } catch { return {}; }
}
function saveComplete(m) {
  fs.mkdirSync(DB_DIR, { recursive: true });
  fs.writeFileSync(COMPLETE_FILE, JSON.stringify(m, null, 1));
}
function coverageOf(jobs, state, complete) {
  return jobs.map(([k]) => {
    let products = 0;
    try { products = Object.keys(JSON.parse(fs.readFileSync(path.join(DB_DIR, k + '.json'), 'utf8')).products || {}).length; } catch {}
    return { store: k, products, lastComplete: complete[k] || null, finishedThisPass: !!(state[k] && state[k].done) };
  });
}
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0', 'Accept-Language': 'ar-EG,ar;q=0.9' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const POLITE_MS = 450;
const REQUEST_BUDGET = 40; // per invocation; keeps every run under ~2 minutes

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}
function saveState(s) {
  fs.mkdirSync(DB_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(s));
}

const { upsert: dbUpsert } = require('./db-upsert');
function upsert(storeFile, found) {
  return dbUpsert(DB_DIR, storeFile, found, today());
}

async function getJSON(url, opts) {
  const res = await fetch(url, opts);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}
async function getText(url) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.text();
}

// ---------- Magento (Spinneys, Seoudi, HyperOne) --------------------------------
// Two phases per store, grocery first.
// Phase 1 walks the store's own grocery categories by category id. The empty-search
// endpoint we used before only returns products that are visible to search and caps
// at 10,000, which is why the grocery shelves arrived about a quarter full.
// Phase 2 takes the rest of the catalogue through the empty search, as before.
const SIZE = 100;
const GROCERY = /grocery|food|dairy|cheese|egg|fruit|vegetable|beverage|drink|juice|frozen|meat|poultry|fish|bakery|cleaning|household|cupboard|coffee|tea|water|snack|sweet|chocolate|biscuit|breakfast|cooking|sauce|spice|rice|pasta|oil|baby|health|beauty|personal care|fresh/i;
const CATS_QUERY = `{categories(filters:{},pageSize:1000){items{uid name level children_count product_count}}}`;
const MAGENTO_QUERY = `query C($p: Int!, $s: Int!) {
  products(search: "", pageSize: $s, currentPage: $p) {
    total_count
    items { name sku url_key categories { name } image { url } price_range { minimum_price { final_price { value } regular_price { value } } } }
  }
}`;
const CAT_QUERY = `query K($c: String!, $p: Int!, $s: Int!) {
  products(filter: { category_uid: { eq: $c } }, pageSize: $s, currentPage: $p) {
    total_count
    items { name sku url_key categories { name } image { url } price_range { minimum_price { final_price { value } regular_price { value } } } }
  }
}`;

function magentoRow(it, site) {
  const mp = it.price_range && it.price_range.minimum_price;
  const fp = mp && mp.final_price, reg = mp && mp.regular_price;
  if (!it.sku || !fp || !(fp.value > 0)) return null;
  return {
    id: it.sku, title: it.name, price: fp.value,
    oldPrice: reg && reg.value > fp.value ? reg.value : null,
    url: it.url_key ? site + it.url_key : null,
    image: it.image ? it.image.url : null,
    cats: (it.categories || []).map((c) => c.name).filter(Boolean).slice(0, 8),
  };
}

async function magentoPost(endpoint, query, variables) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Store': 'default', 'User-Agent': UA['User-Agent'] },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

async function crawlMagento(endpoint, site, cursor, budget, errors) {
  const found = [];
  let used = 0;
  if (!cursor.phase) cursor.phase = 'cats';
  if (cursor.phase === 'cats' && !cursor.cats) {
    try {
      const data = await magentoPost(endpoint, CATS_QUERY, {});
      used++;
      const items = (((data || {}).data || {}).categories || {}).items || [];
      const pick = (lvl) => items.filter((c) => c.level === lvl && c.product_count > 0 && GROCERY.test(c.name));
      const list = pick(2).length ? pick(2) : pick(3);
      cursor.cats = list.map((c) => ({ uid: c.uid, name: c.name, count: c.product_count }));
      cursor.ci = 0; cursor.cpage = 1;
      if (!cursor.cats.length) cursor.phase = 'all';
      else console.log(`  grocery categories: ${cursor.cats.length} (${cursor.cats.reduce((a, c) => a + c.count, 0)} listings)`);
    } catch (e) {
      errors.push('magento categories: ' + e.message);
      cursor.cats = []; cursor.phase = 'all';
    }
  }
  // Phase 1 - the grocery shelves, page by page, by category id.
  while (used < budget && cursor.phase === 'cats') {
    const cat = (cursor.cats || [])[cursor.ci];
    if (!cat) { cursor.phase = 'all'; cursor.nextPage = cursor.nextPage || 1; break; }
    let prod;
    try {
      const data = await magentoPost(endpoint, CAT_QUERY, { c: cat.uid, p: cursor.cpage, s: SIZE });
      prod = ((data || {}).data || {}).products;
    } catch (e) {
      errors.push(`magento ${cat.name} page ${cursor.cpage}: ${e.message}`);
      cursor.ci++; cursor.cpage = 1; await sleep(POLITE_MS); continue;
    }
    used++;
    const items = prod ? prod.items : [];
    if (!items.length) { cursor.ci++; cursor.cpage = 1; continue; }
    for (const it of items) { const row = magentoRow(it, site); if (row) found.push(row); }
    cursor.cpage++;
    if (prod && prod.total_count && (cursor.cpage - 1) * SIZE >= prod.total_count) { cursor.ci++; cursor.cpage = 1; }
    await sleep(POLITE_MS);
  }
  // Phase 2 - the rest of the catalogue through the search index, as before.
  if (cursor.phase === 'all') {
    if (!cursor.nextPage) cursor.nextPage = 1;
    while (used < budget) {
      const page = cursor.nextPage;
      if (cursor.total && page * SIZE - SIZE >= cursor.total) { cursor.done = true; break; }
      let prod;
      try {
        const data = await magentoPost(endpoint, MAGENTO_QUERY, { p: page, s: SIZE });
        prod = ((data || {}).data || {}).products;
      } catch (e) { errors.push(`magento page ${page}: ${e.message}`); break; }
      used++;
      const items = prod ? prod.items : [];
      if (prod && prod.total_count) cursor.total = prod.total_count;
      if (!items.length) { cursor.done = true; break; }
      for (const it of items) { const row = magentoRow(it, site); if (row) found.push(row); }
      cursor.nextPage = page + 1;
      if (cursor.total && cursor.nextPage * SIZE - SIZE >= cursor.total) { cursor.done = true; break; }
      await sleep(POLITE_MS);
    }
  }
  return { found, used };
}

// ---------- Awad Siraj (Odoo): /shop repeats the same 60 products on every
// page past the end (verified) — stop at the first page adding nothing new. ----------
// ---------- Shopify (Dream2000): public /products.json pagination, 250/page ----------
// WooCommerce Store API: public, no key, no login. Prices come in minor units.
async function crawlWoo(base, cursor, budget, errors) {
  const found = [];
  let used = 0;
  const PER = 100;
  while (used < budget && !cursor.done) {
    try {
      const data = await getJSON(`${base}/wp-json/wc/store/products?per_page=${PER}&page=${cursor.nextPage}`, { headers: UA, signal: AbortSignal.timeout(30000) });
      used++;
      const list = Array.isArray(data) ? data : [];
      if (!list.length) { cursor.done = true; break; }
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
          url: p.permalink || base,
          image: (p.images && p.images[0] && p.images[0].src) || null,
          cats: (p.categories || []).map((c) => c.name).filter(Boolean).slice(0, 8),
        });
      }
      if (list.length < PER) { cursor.done = true; break; }
      cursor.nextPage++;
      await sleep(POLITE_MS);
    } catch (e) {
      errors.push(`woo page ${cursor.nextPage}: ${e.message}`);
      break;
    }
  }
  return { found, used };
}

async function crawlShopify(base, cursor, budget, errors) {
  const found = [];
  let used = 0;
  while (used < budget && !cursor.done) {
    try {
      const data = await getJSON(`${base}/products.json?limit=250&page=${cursor.nextPage}`, { headers: UA, signal: AbortSignal.timeout(30000) });
      used++;
      const list = data.products || [];
      if (!list.length) { cursor.done = true; break; }
      for (const p of list) {
        for (const v of p.variants || []) {
          const price = parseFloat(v.price);
          if (!(price > 0) || v.available === false) continue;
          const title = (p.title + (v.title && v.title !== 'Default Title' ? ' ' + v.title : '')).trim();
          found.push({
            id: String(v.id || p.id),
            title,
            price,
            oldPrice: v.compare_at_price ? parseFloat(v.compare_at_price) : null,
            url: base + '/products/' + p.handle,
            image: (p.images && p.images[0] && p.images[0].src) || null,
            cats: p.product_type ? [p.product_type] : [],
          });
        }
      }
      if (list.length < 250) { cursor.done = true; break; }
      cursor.nextPage++;
      await sleep(POLITE_MS);
    } catch (e) {
      errors.push(`shopify page ${cursor.nextPage}: ${e.message}`);
      break;
    }
  }
  return { found, used };
}

async function crawlAwad(cursor, budget, errors) {
  const found = [];
  const seen = new Set();
  let used = 0;
  const BASE = 'https://www.awadserag.com';
  if (!cursor.nextPage) cursor.nextPage = 1;
  for (let page = cursor.nextPage; page <= 80 && used < budget; page++) {
    let html;
    try { html = await getText(BASE + (page === 1 ? '/shop' : `/shop/page/${page}`)); }
    catch (e) { errors.push(`awad page ${page}: ${e.message}`); break; }
    used++;
    let added = 0;
    for (const card of html.split('oe_product oe_image_full').slice(1)) {
      const nm = card.match(/itemprop="name" title="([^"]+)" href="([^"]+)"/);
      const pr = card.match(/product_price[\s\S]*?oe_currency_value[^>]*>([\d,.]+)/);
      if (!nm || !pr) continue;
      const price = parseFloat(pr[1].replace(/,/g, ''));
      if (!(price > 0)) continue;
      const url = BASE + nm[2].split('?')[0];
      if (seen.has(url)) continue;
      seen.add(url);
      added++;
      const im = card.match(/<img src="([^"]+)"/);
      found.push({ id: url, title: nm[1], price, oldPrice: null, url, image: im ? (im[1].startsWith('http') ? im[1] : BASE + im[1]) : null });
    }
    if (added === 0) { cursor.done = true; break; }
    cursor.nextPage = page + 1;
    await sleep(POLITE_MS);
  }
  return { found, used };
}

// ---------- Elghazawy: homepage lists /sub-category/*, each is one full page ----------
async function crawlGhazawy(cursor, budget, errors) {
  const found = [];
  let used = 0;
  const BASE = 'https://elghazawy.com';
  if (!cursor.slugs) {
    try {
      const home = await getText(BASE + '/');
      used++;
      cursor.slugs = [...new Set([...home.matchAll(/href="\/sub-category\/([a-z0-9-]+)"/g)].map((m) => m[1]))];
      cursor.next = 0;
    } catch (e) { errors.push('ghazawy home: ' + e.message); return { found, used }; }
  }
  while (used < budget && cursor.next < cursor.slugs.length) {
    const slug = cursor.slugs[cursor.next];
    let html;
    try { html = await getText(`${BASE}/sub-category/${slug}`); }
    catch (e) { errors.push(`ghazawy ${slug}: ${e.message}`); cursor.next++; continue; }
    used++;
    const cardRe = /<a[^>]*href="(https:\/\/elghazawy\.com\/ar\/product\/[^"]+)"[\s\S]*?<\/a>/g;
    for (const card of html.matchAll(cardRe)) {
      const block = card[0], link = card[1];
      const nm = block.match(/<p>([^<]{3,120})<\/p>/);
      const pr = block.match(/<h4[^>]*>([\d,]+)\s*جنيه<\/h4>/);
      if (!nm || !pr) continue;
      const price = parseFloat(pr[1].replace(/,/g, ''));
      if (!(price > 0)) continue;
      const im = block.match(/data-src="(https:\/\/elghazawy\.b-cdn\.net\/[^"]+)"/);
      found.push({ id: link, title: nm[1].trim(), price, oldPrice: null, url: link, image: im ? im[1] : null, cats: [slug] });
    }
    cursor.next++;
    await sleep(POLITE_MS);
  }
  if (cursor.next >= cursor.slugs.length) cursor.done = true;
  return { found, used };
}

(async () => {
  const only = process.argv[2];
  if (only === '--reset') { saveState({}); console.log('state reset'); return; }
  const errors = [];
  const state = loadState();
  const complete = loadComplete();
  let budget = REQUEST_BUDGET;
  const jobs = [
    ['spinneys', (c, b) => crawlMagento('https://mcprod.spinneys-egypt.com/graphql', 'https://spinneys-egypt.com/en/', c, b, errors)],
    ['seoudi', (c, b) => crawlMagento('https://mcprod.seoudisupermarket.com/graphql', 'https://seoudisupermarket.com/en/', c, b, errors)],
    ['hyperone', (c, b) => crawlMagento('https://mcprod.hyperone.com.eg/graphql', 'https://hyperone.com.eg/', c, b, errors)],
    ['awadserag', (c, b) => crawlAwad(c, b, errors)],
    ['dream2000', (c, b) => crawlShopify('https://dream2000.com', c, b, errors)],
    ['darelcomputer', (c, b) => crawlShopify('https://dar-elcomputer.com', c, b, errors)],
    ['kimostore', (c, b) => crawlShopify('https://kimostore.net', c, b, errors)],
    ['smartkoshk', (c, b) => crawlShopify('https://smartkoshk.com', c, b, errors)],
    ['compumarts', (c, b) => crawlShopify('https://compumarts.com', c, b, errors)],
    ['prifix', (c, b) => crawlShopify('https://prifix.com', c, b, errors)],
    ['zoka', (c, b) => crawlShopify('https://zoka.co', c, b, errors)],
    ['tradeline', (c, b) => crawlShopify('https://tradelinestores.com', c, b, errors)],
    ['elghazawy', (c, b) => crawlGhazawy(c, b, errors)],
  ];
  // Pharmacy stores (WooCommerce Store API). Held out of the default rotation
  // until the owner approves a new store category; enable with WOO_STORES=1.
  if (process.env.WOO_STORES === '1' || only === 'gardenia' || only === 'elsaeed') {
    jobs.push(['gardenia', (c, b) => crawlWoo('https://gardeniapharmacies.com', c, b, errors)]);
    jobs.push(['elsaeed', (c, b) => crawlWoo('https://elsaeedpharmacyeg.com', c, b, errors)]);
  }
  // Least recently completed first: a store that has never finished goes to the
  // front, then whichever finished longest ago. Every store gets a full pass over
  // a few days instead of the same four getting one every day.
  jobs.sort((a, b) => {
    const ca = complete[a[0]] || '';
    const cb = complete[b[0]] || '';
    if (!ca && !cb) return 0;
    if (!ca) return -1;
    if (!cb) return 1;
    return ca < cb ? -1 : ca > cb ? 1 : 0;
  });
  if (only === '--coverage') {
    for (const c of coverageOf(jobs, state, complete)) {
      console.log(`${c.store}\t${c.products}\t${c.lastComplete || 'never'}\t${c.finishedThisPass ? 'done this pass' : 'partial'}`);
    }
    return;
  }
  for (const [key, fn] of jobs) {
    if (only && key !== only) continue;
    const cursor = state[key] || { nextPage: 1, done: false };
    if (cursor.done) { console.log(`${key}: already complete (run with --reset to recrawl)`); continue; }
    if (budget <= 0) { console.log(`${key}: budget spent, resume next run`); break; }
    const { found, used } = await fn(cursor, budget);
    budget -= used;
    state[key] = cursor;
    const { total, fresh } = upsert(key, found);
    console.log(`${key}: +${found.length} products this run (db ${total}, ${fresh} new), ${used} requests, ${cursor.done ? 'COMPLETE' : 'resumes at page/slot ' + (cursor.nextPage || cursor.next)}`);
    if (cursor.done) { complete[key] = new Date().toISOString(); saveComplete(complete); }
    saveState(state);
  }
  const pending = jobs.filter(([k]) => !(state[k] && state[k].done)).map(([k]) => k);
  console.log(pending.length ? 'pending: ' + pending.join(', ') : 'all complete');
  console.log('coverage: ' + coverageOf(jobs, state, complete)
    .map((c) => `${c.store}=${c.products}@${c.lastComplete ? c.lastComplete.slice(0, 10) : 'never'}`)
    .join(' '));
  if (errors.length) console.log('errors: ' + errors.join(' | '));
  // Health ledger + per-source counts for /api/health.
  const status = require('./status');
  for (const [key] of jobs) {
    if (only && key !== only) continue;
    try {
      const db = JSON.parse(fs.readFileSync(path.join(DB_DIR, key + '.json'), 'utf8'));
      status.recordSource(key, Object.keys(db.products || {}).length);
    } catch {}
  }
  status.record('catalog', { ok: errors.length === 0, errors, detail: pending.length ? 'pending: ' + pending.join(', ') : 'all complete' });
  // Rebuild the canonical product layer whenever the catalog moved.
  if (pending.length === 0) {
    try {
      require('child_process').execFileSync(process.execPath, [path.join(ROOT, 'canonical.js')], { stdio: 'inherit' });
      status.record('canonical', { ok: true, detail: 'rebuilt' });
    } catch (e) {
      status.record('canonical', { ok: false, errors: [String(e.message || e)] });
    }
  }
})();
