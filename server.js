// Price comparison app — zero-dependency Node server.
// Runs with plain `node server.js` on Windows, Mac or Linux. No npm install needed.
// Serves the phone UI (PWA) and the /api/search endpoint that asks every store adapter.

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const { CATEGORIES, labelOf } = require('./categories');
const { mergeDuplicates } = require('./compare');
const units = require('./units');
const basket = require('./basket');
const statusLedger = require('./status');

const CANONICAL_FILE = path.join(__dirname, 'canonical-db.json');
const BASKETS_FILE = path.join(__dirname, 'baskets.json');
const STALE_AFTER_H = 26; // a source/run older than this is flagged, never hidden

// Store adapters. Each exports { name, search(query, opts) -> [{store,title,price,currency,url,image,category}] }.
// opts.category is a category id from categories.js (or null for no filter).
const adapters = [
  require('./adapters/spinneys'),
  require('./adapters/amazon'),
  require('./adapters/raneen'),
  require('./adapters/farmbox'),
  require('./adapters/bim-flyers'),
  require('./adapters/tsawq-flyers'),
  require('./adapters/clicflyer-flyers'),
  require('./adapters/telegram-siam'),
  require('./adapters/awadserag'),
  require('./adapters/elghazawy'),
  require('./adapters/btech'),
  require('./adapters/seoudi'),
  require('./adapters/hyperone'),
  require('./adapters/gourmet'),
  require('./adapters/dream2000'),
  require('./adapters/darelcomputer'),
  require('./adapters/kimostore'),
  require('./adapters/smartkoshk'),
  require('./adapters/compumarts'),
  require('./adapters/prifix'),
  require('./adapters/zoka'),
  require('./adapters/tradeline'),
  require('./adapters/manual-flyers'),
  // Add new stores here as separate files in ./adapters, one store per file.
];
const manualFlyers = require('./adapters/manual-flyers');
const flyerCore = require('./adapters/flyer-core');

// Adapters that read the store live at search time (farm box posts and flyers are NOT live).
const LIVE_STORES = new Set(['Spinneys', 'Amazon.eg', 'Raneen', 'عوض سراج (المنصورة)', 'الغزاوي (الزقازيق)', 'بي تك', 'سعودي', 'هايبر وان', 'دريم 2000', 'دار الكمبيوتر', 'كيمو ستور', 'سمارت كشك', 'كومبيومارتس', 'بريفيكس', 'زوكا', 'تريدلاين']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function handleSearch(q, catId) {
  const opts = { category: catId || null };
  const settled = await Promise.allSettled(adapters.map((a) => a.search(q, opts)));
  const stores = [];
  let results = [];
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') {
      results.push(...s.value);
      stores.push({ name: adapters[i].name, ok: true, items: s.value });
    } else {
      stores.push({ name: adapters[i].name, ok: false, error: String(s.reason && s.reason.message || s.reason) });
    }
  });
  // Category filter: only items whose source tagged them with the picked category.
  // Items with no known category are excluded from a filtered view, not guessed in.
  if (catId) results = results.filter((r) => r.category === catId);
  // Same product at the same chain from two sources (direct + Fattuta):
  // keep the more accurate price (fresher observation; first-party wins ties).
  results = mergeDuplicates(results, new Date().toISOString().slice(0, 10));
  // Honest comparison: attach pack size + price per kg/liter/piece (consultation
  // point 2). Sort stays by absolute price; the UI shows unit price beside it.
  for (const r of results) units.enrich(r);
  results.sort((a, b) => a.price - b.price);
  // Live sources return the price as shown by the store at search time; stamp it.
  const checkedAt = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
  for (const r of results) if (LIVE_STORES.has(r.store)) r.checked = checkedAt;
  for (const r of results) r.catLabel = labelOf(r.category);
  const storesOut = stores.map((s) => {
    if (!s.ok) return { name: s.name, ok: false, error: s.error };
    return { name: s.name, ok: true, count: s.items.filter((r) => !catId || r.category === catId).length };
  });
  return { query: q, category: catId || null, results, stores: storesOut };
}

// Product images are proxied through us: some CDNs (Raneen's) block requests they
// fingerprint as bots, and plain server-side fetches work. Allowlist of image hosts only.
const IMAGE_HOSTS = new Set([
  'www.raneen.com', 'raneen.com',
  'mcprod.spinneys-egypt.com',
  'm.media-amazon.com', 'images-eu.ssl-images-amazon.com',
  'www.awadserag.com',
  'elghazawy.b-cdn.net',
  'media.btech.com',
  'mcprod.seoudisupermarket.com',
  'mcprod.hyperone.com.eg',
  'gourmetegypt.com', 'www.gourmetegypt.com',
  'dream2000.com',
  'cdn.shopify.com',
]);

async function handleImage(u, res) {
  const target = u.searchParams.get('u');
  let t;
  try { t = new URL(target); } catch { res.writeHead(400); return res.end('bad url'); }
  if (t.protocol !== 'https:' || !IMAGE_HOSTS.has(t.host)) {
    res.writeHead(403); return res.end('host not allowed');
  }
  try {
    const r = await fetch(t, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0' },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) { res.writeHead(r.status); return res.end('upstream ' + r.status); }
    res.writeHead(200, {
      'Content-Type': r.headers.get('content-type') || 'image/jpeg',
      'Cache-Control': 'public, max-age=86400',
    });
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    res.writeHead(502); res.end('image fetch failed');
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/api/img') return handleImage(u, res);
    // Manual flyer upload: POST /api/flyer?store=<name> with the image as the raw body.
    // For shops with no readable source (Taj Mahal, El Naqeeti): the user photographs
    // the paper flyer, Gemini reads it, and the products join search for 7 days.
    if (u.pathname === '/api/flyer' && req.method === 'POST') {
      const store = (u.searchParams.get('store') || '').trim().slice(0, 60);
      if (!store) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'missing store name' }));
      }
      const mime = (req.headers['content-type'] || '').split(';')[0].trim();
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'body must be a jpeg/png/webp image' }));
      }
      const key = flyerCore.getKey();
      if (!key) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'no Gemini API key configured (set GEMINI_API_KEY or config.json)' }));
      }
      const chunks = [];
      let size = 0;
      for await (const c of req) {
        size += c.length;
        if (size > 15 * 1024 * 1024) {
          res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'image too large (max 15 MB)' }));
        }
        chunks.push(c);
      }
      try {
        const { items, model, validFrom, validUntil } = await flyerCore.extractBuffer(Buffer.concat(chunks), mime, key);
        // Hallucination guard: cross-check every extracted price against the
        // catalog; deeper than 70% off or above shelf price = misread, dropped.
        const { kept, rejected } = require('./validate').validateItems(items);
        if (rejected.length) console.log(`flyer validation: dropped ${rejected.length}/${items.length} suspicious items from ${store}`);
        manualFlyers.add({ id: 'f' + Date.now(), store, ts: Date.now(), model, items: kept, validFrom, validUntil });
        const state = flyerCore.validityState(validFrom, validUntil);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: true, store, count: kept.length, rejected: rejected.length, model, validFrom, validUntil, state }));
      } catch (e) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'could not read the flyer: ' + String(e && e.message || e) }));
      }
    }
    // ---- Pipeline health (consultation point 4): honest staleness, no silent failure ----
    if (u.pathname === '/api/health') {
      const s = statusLedger.read();
      const now = Date.now();
      const ageH = (iso) => (iso ? (now - new Date(iso).getTime()) / 36e5 : null);
      const runs = {};
      for (const [k, v] of Object.entries(s.runs || {})) {
        runs[k] = Object.assign({}, v, { ageHours: ageH(v.at) != null ? +ageH(v.at).toFixed(1) : null, stale: ageH(v.at) == null || ageH(v.at) > STALE_AFTER_H });
      }
      const sources = {};
      for (const [k, v] of Object.entries(s.sources || {})) {
        sources[k] = Object.assign({}, v, { ageHours: ageH(v.at) != null ? +ageH(v.at).toFixed(1) : null, stale: ageH(v.at) == null || ageH(v.at) > 3 * 24 });
      }
      const lastSnapshot = s.runs && s.runs.snapshot && s.runs.snapshot.at;
      const banner = !lastSnapshot || ageH(lastSnapshot) > STALE_AFTER_H
        ? 'الأسعار مش متجددة من أكتر من يوم — شغّل التحديث من الكمبيوتر.'
        : null;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ ok: !banner, banner, runs, sources }));
    }
    // ---- Deals & fake-discount detector (consultation points 5+7) ----
    // Reads canonical-db.json (built by canonical.js after each catalog run).
    // A "sale" is judged against OUR 30-day median, never the crossed-out "was".
    if (u.pathname === '/api/deals') {
      let db = null;
      try { db = JSON.parse(fs.readFileSync(CANONICAL_FILE, 'utf8')); } catch {}
      if (!db) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ built: null, drops: [], fakeSales: [], gaps: [], note: 'canonical-db لسه ما اتبناش — شغّل node canonical.js بعد أول تحديث.' }));
      }
      const drops = [], fakeSales = [], gaps = [];
      for (const p of db.products) {
        for (const o of p.offers) {
          if (o.priceDrop) drops.push({ product: p.title, store: o.store, title: o.title, price: o.price, median30: o.median30, url: o.url, size: o.size, unitPrice: o.unitPrice });
          if (o.fakeSale) fakeSales.push({ product: p.title, store: o.store, title: o.title, price: o.price, was: o.old, median30: o.median30, url: o.url });
        }
        // cross-store gap: same product, 2+ stores, priced by unit when possible
        if (p.stores > 1 && p.offers.length > 1) {
          const priced = p.offers.filter((o) => o.price);
          if (priced.length > 1) {
            const lo = priced[0], hi = priced[priced.length - 1];
            const pct = (hi.price - lo.price) / hi.price;
            if (pct >= 0.15 && hi.price - lo.price >= 5) {
              gaps.push({ product: p.title, cheapest: { store: lo.store, price: lo.price, url: lo.url }, priciest: { store: hi.store, price: hi.price }, savePct: +(pct * 100).toFixed(0), saveEgp: +(hi.price - lo.price).toFixed(2) });
            }
          }
        }
      }
      drops.sort((a, b) => (b.median30 - b.price) - (a.median30 - a.price));
      gaps.sort((a, b) => b.saveEgp - a.saveEgp);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ built: db.built, drops: drops.slice(0, 50), fakeSales: fakeSales.slice(0, 50), gaps: gaps.slice(0, 50), historyNote: 'كاشف الخصومات الوهمية بيشتغل بعد ٣ أيام من تجميع التاريخ على الأقل.' }));
    }
    // ---- Per-user watchlists over the shared catalog (Egypt-wide adaptation):
    // every device keeps its own basket; the catalog stays shared. ----
    if (u.pathname === '/api/watchlist') {
      const uid = (u.searchParams.get('u') || 'default').replace(/[^\w-]/g, '').slice(0, 40) || 'default';
      let baskets = {};
      try { baskets = JSON.parse(fs.readFileSync(BASKETS_FILE, 'utf8')); } catch {}
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ user: uid, items: baskets[uid] || require('./watchlist.json') }));
      }
      if (req.method === 'POST') {
        const chunks = [];
        let size = 0;
        for await (const c of req) { size += c.length; if (size > 65536) break; chunks.push(c); }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
        const items = body && Array.isArray(body.items) ? body.items.slice(0, 200) : null;
        if (!items) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'body must be {items:[...]}' }));
        }
        baskets[uid] = items;
        fs.writeFileSync(BASKETS_FILE, JSON.stringify(baskets));
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: true, user: uid, count: items.length }));
      }
    }
    // ---- Basket optimizer (consultation point 6): cheapest store / 2-store split ----
    if (u.pathname === '/api/basket') {
      const raw = (u.searchParams.get('items') || '').split(/[،,]/).map((s) => s.trim()).filter(Boolean);
      if (!raw.length) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'missing items (comma separated)' }));
      }
      const plan = basket.optimize(raw.slice(0, 30));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(plan));
    }
    if (u.pathname === '/api/categories') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
      return res.end(JSON.stringify(CATEGORIES.map((c) => ({ id: c.id, label: c.label }))));
    }
    if (u.pathname === '/api/search') {
      const q = (u.searchParams.get('q') || '').trim();
      if (!q) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'missing q' }));
      }
      let catId = (u.searchParams.get('cat') || '').trim() || null;
      if (catId && !CATEGORIES.some((c) => c.id === catId)) catId = null;
      const data = await handleSearch(q, catId);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(data));
    }
    // Static files
    let p = u.pathname === '/' ? '/index.html' : u.pathname;
    const file = path.join(PUBLIC, path.normalize(p).replace(/^([/\\])+/, ''));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: String(e && e.message || e) }));
  }
});

server.listen(PORT, () => {
  console.log('Price comparison app running:');
  console.log('  On this computer:  http://localhost:' + PORT);
  console.log('  On your phone (same Wi-Fi):  http://<this-computer-IP>:' + PORT);
});
