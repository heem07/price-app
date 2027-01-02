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
// When each store was last CRAWLED, finished or not. The rotation used to sort by
// last-completed, and the two big Magento stores need about four runs to finish a pass,
// so they never completed, stayed at the front every run, and starved the eleven small
// stores: on 2026-12-09 two of eight rounds did anything at all and both went to seoudi
// and hyperone, which added 3 products between them in three days.
const TOUCHED_FILE = path.join(DB_DIR, '_touched.json');
function loadTouched() {
  try { return JSON.parse(fs.readFileSync(TOUCHED_FILE, 'utf8')); } catch { return {}; }
}
function saveTouched(m) {
  fs.mkdirSync(DB_DIR, { recursive: true });
  fs.writeFileSync(TOUCHED_FILE, JSON.stringify(m, null, 1));
}
// Per-run request ceiling for the stores big enough to eat a whole budget on their own.
const STORE_CAP = { seoudi: 10, hyperone: 10, gourmet: 10 };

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

// ---------- Magento (Spinneys + Seoudi): empty-search pagination, 100/page ----------
const MAGENTO_QUERY = `query C($p: Int!, $s: Int!) {
  products(search: "", pageSize: $s, currentPage: $p) {
    total_count
    items { name sku url_key stock_status image { url } price_range { minimum_price { final_price { value } regular_price { value } } } }
  }
}`;
const SIZE = 100;

async function crawlMagento(endpoint, site, cursor, budget, errors) {
  const found = [];
  let used = 0;
  const total = cursor.total || 9999;
  while (used < budget) {
    const page = cursor.nextPage;
    if (page * SIZE - SIZE >= total && cursor.total) break;
    let data;
    try {
      data = await getJSON(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Store': 'default', 'User-Agent': UA['User-Agent'] },
        body: JSON.stringify({ query: MAGENTO_QUERY, variables: { p: page, s: SIZE } }),
        signal: AbortSignal.timeout(25000),
      });
    } catch (e) { errors.push(`magento page ${page}: ${e.message}`); break; }
    used++;
    const prod = data && data.data && data.data.products;
    const items = prod ? prod.items : [];
    if (prod && prod.total_count) cursor.total = prod.total_count;
    if (!items.length) { cursor.done = true; break; }
    for (const it of items) {
      const mp = it.price_range && it.price_range.minimum_price;
      const fp = mp && mp.final_price, reg = mp && mp.regular_price;
      if (!it.sku || !fp || !(fp.value > 0)) continue;
      found.push({
        id: it.sku, title: it.name, price: fp.value,
        stock: it.stock_status === 'OUT_OF_STOCK' ? 'out' : null,
        oldPrice: reg && reg.value > fp.value ? reg.value : null,
        url: it.url_key ? site + it.url_key : null,
        image: it.image ? it.image.url : null,
      });
    }
    cursor.nextPage = page + 1;
    if (cursor.total && cursor.nextPage * SIZE - SIZE >= cursor.total) { cursor.done = true; break; }
    await sleep(POLITE_MS);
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
      // The shelf this row came from: publish needs it to tell a checked price from a
      // price that only got a date while its shelf was returning 500.
      found.push({ id: link, title: nm[1].trim(), price, oldPrice: null, url: link, image: im ? im[1] : null, cat: slug });
    }
    cursor.next++;
    await sleep(POLITE_MS);
  }
  if (cursor.next >= cursor.slugs.length) cursor.done = true;
  return { found, used };
}

// ---------- Amazon (marketplace, search-driven) ----------
// Amazon publishes no catalogue to walk: /s?k=<query> is the only public surface, about
// 20 items a page, and its pages carry no category we can trust (verified 2026-11-25).
// So this source is walked query by query over the list below — the staples the app is
// asked for most, then the common electronics — and its rows accumulate in
// products-db/amazon.json keyed by ASIN. Nothing here decides a shelf: that is
// shelves.js, which keeps Amazon on its own shelf.
const AMAZON_QUERIES = [
  // supermarket staples
  'زيت', 'زيت عباد الشمس', 'أرز', 'سكر', 'مكرونة', 'شاي', 'قهوة', 'نسكافيه', 'لبن', 'حليب',
  'جبنة', 'زبدة', 'عسل', 'تونة', 'صلصة', 'دقيق', 'ملح', 'مياه معدنية', 'عصير',
  'شامبو', 'صابون', 'معجون أسنان', 'مسحوق غسيل', 'مناديل', 'حفاضات', 'فوط صحية',
  'سيريلاك', 'حليب أطفال', 'بطاريات', 'أكياس قمامة',
  // electronics and home
  'لابتوب', 'موبايل سامسونج', 'شاشة', 'سماعة بلوتوث', 'ماوس', 'كيبورد', 'راوتر',
  'مكواة', 'خلاط', 'ميكروويف', 'غلاية', 'مكنسة', 'تلفزيون', 'حلة ضغط',
];
// Its own budget, in queries, never taken from the shared REQUEST_BUDGET above: Amazon
// is the source most likely to block, and a block must not starve the stores that can
// finish a full pass. The cursor keeps its place, so a full pass over the list is just
// several runs.
const AMAZON_REQUESTS = 12;    // queries per run; a full pass over the list is ~4 runs
const AMAZON_POLITE_MS = 2500; // slower than the rest: Amazon throttles a fast client

async function crawlAmazon(cursor, budget, errors) {
  const found = [];
  let used = 0;
  let adapter;
  try { adapter = require('./adapters/amazon'); }
  catch (e) { errors.push('adapter load: ' + e.message); return { found, used }; }
  if (!Number.isInteger(cursor.q) || cursor.q < 0 || cursor.q >= AMAZON_QUERIES.length) cursor.q = 0;
  while (used < budget) {
    const query = AMAZON_QUERIES[cursor.q];
    let items = [];
    let failure = null;
    try { items = await adapter.search(query); }
    catch (e) {
      failure = e;
      errors.push(`amazon/search: "${query}": ${e.message}`);
    }
    used++;
    for (const it of items) {
      const asin = String(it.url || '').split('/dp/')[1];
      if (!asin || !(it.price > 0)) continue;
      found.push({ id: asin, title: it.title, price: it.price, oldPrice: null, url: it.url, image: it.image, cat: it.category || null });
    }
    // The cursor moves on even after a failure, so a query Amazon will not answer is
    // skipped until the list comes round to it again, not retried on every run.
    cursor.q = (cursor.q + 1) % AMAZON_QUERIES.length;
    // A captcha or a rate limit ends this run: asking again is what gets us blocked.
    if (failure && /captcha|HTTP (429|503)/i.test(String(failure.message))) break;
    if (used < budget) await sleep(AMAZON_POLITE_MS);
  }
  return { found, used };
}

(async () => {
  const only = process.argv[2];
  if (only === '--reset') { saveState({}); console.log('state reset'); return; }
  const errors = [];
  // Amazon's failures are its own: they must not mark the whole catalog run failed.
  const amazonErrors = [];
  const state = loadState();
  const complete = loadComplete();
  // A single-store invocation is a dedicated pass: it gets STORE_GRANT requests
  // instead of the shared ceiling, so the big Magento stores (seoudi, hyperone)
  // can actually finish instead of starving at the end of every shared run.
  let budget = only && only !== '--reset' ? (parseInt(process.env.STORE_GRANT || '', 10) || REQUEST_BUDGET) : REQUEST_BUDGET;
  const jobs = [
    ['spinneys', (c, b) => crawlMagento('https://mcprod.spinneys-egypt.com/graphql', 'https://spinneys-egypt.com/en/', c, b, errors)],
    ['seoudi', (c, b) => crawlMagento('https://mcprod.seoudisupermarket.com/graphql', 'https://seoudisupermarket.com/en/', c, b, errors)],
    ['hyperone', (c, b) => crawlMagento('https://mcprod.hyperone.com.eg/graphql', 'https://www.hyperone.com.eg/en/product/', c, b, errors)],
    // Gourmet Egypt: Magento GraphQL, public, 8,963 products on 2026-12-17 (verified).
    // Its search is English-only, but the full-catalogue paging below is language-free.
    ['gourmet', (c, b) => crawlMagento('https://gourmetegypt.com/graphql', 'https://gourmetegypt.com/', c, b, errors)],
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
  // Least recently TOUCHED first: never-crawled stores go to the front, then whichever
  // was crawled longest ago, finished or not. That gives every store a turn each day
  // instead of letting the two that never finish hold the front of the queue.
  const touched = loadTouched();
  jobs.sort((a, b) => {
    const ta = touched[a[0]] || '';
    const tb = touched[b[0]] || '';
    if (!ta && !tb) {
      const ca = complete[a[0]] || '';
      const cb = complete[b[0]] || '';
      if (!ca && !cb) return 0;
      if (!ca) return -1;
      if (!cb) return 1;
      return ca < cb ? -1 : 1;
    }
    if (!ta) return -1;
    if (!tb) return 1;
    return ta < tb ? -1 : ta > tb ? 1 : 0;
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
    const cap = only ? budget : STORE_CAP[key];
    const grant = cap ? Math.min(budget, cap) : budget;
    const { found, used } = await fn(cursor, grant);
    budget -= used;
    touched[key] = new Date().toISOString();
    saveTouched(touched);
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
  // A single-store invocation (the Amazon step) must not overwrite the rotation's own
  // record with an "ok" it did not earn: it did not crawl those stores.
  if (!only) status.record('catalog', { ok: errors.length === 0, errors, detail: pending.length ? 'pending: ' + pending.join(', ') : 'all complete' });

  // Amazon runs as its own invocation (the data workflow's dedicated step), never inside
  // the shared rotation: the rotation calls catalog.js up to 30 times per data run, and
  // twelve Amazon queries on every one of those calls would be a hammer, not a crawl.
  if (only === 'amazon' || process.env.AMAZON === '1') {
    const amazonCursor = state.amazon || { q: 0 };
    const amazonBudget = parseInt(process.env.AMAZON_GRANT || '', 10) || AMAZON_REQUESTS;
    const { found, used } = await crawlAmazon(amazonCursor, amazonBudget, amazonErrors);
    state.amazon = amazonCursor;
    touched.amazon = new Date().toISOString();
    saveTouched(touched);
    saveState(state);
    const { total, fresh } = upsert('amazon', found);
    status.recordSource('amazon', total);
    status.record('amazon', {
      ok: used > 0 && amazonErrors.length === 0,
      errors: amazonErrors,
      detail: `${found.length} offers this run, next query: ${AMAZON_QUERIES[amazonCursor.q]}`,
    });
    console.log(`amazon: +${found.length} offers this run (db ${total}, ${fresh} new), ${used} queries, resumes at "${AMAZON_QUERIES[amazonCursor.q]}"`);
    if (amazonErrors.length) console.log('amazon errors: ' + amazonErrors.join(' | '));
  }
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
