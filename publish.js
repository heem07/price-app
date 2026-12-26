// publish.js — builds the phone bundle in dist/ (the thing the phone installs).
//
// Design (2026-12-05):
//   - The phone runs ONE installed app. Code updates and data updates are separate:
//       version.json  small stamp, checked on every launch
//       prices.json   the data (products + offers)
//     The client re-downloads prices.json only when the stamp changes, so a new
//     price run reaches the phone with no reinstall and no tap.
//   - No backend, no accounts, no paid services: the bundle is static files.
//   - Notes leave the phone through a WhatsApp share link (no server needed).
//
// Run after canonical.js:  node publish.js
// Output: dist/index.html, dist/prices.json, dist/version.json,
//         dist/manifest.webmanifest, dist/sw.js, dist/icon.svg

const fs = require('fs');
const path = require('path');
// Which home-screen shelf a product belongs to, decided in one place. The bundle carries
// the shelf id on every product (`c`) and the shelf list in version.json, because the
// app filters its catalogue by it: a product with no `c` exists but can never be reached
// from a shelf, and the home screen counts only what it can reach.
const { SHELVES, shelfForOffers } = require('./shelves');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');
const SCHEMA = 1;

// Freshness is counted from the offers themselves, never assumed from the run time.
function summarizeFreshness(products, today) {
  let newest = null, oldest = null, withDate = 0, withoutDate = 0, todayCount = 0;
  for (const p of products) {
    for (const o of p.o || []) {
      const d = o.seen || null;
      if (!d) { withoutDate++; continue; }
      withDate++;
      if (!newest || d > newest) newest = d;
      if (!oldest || d < oldest) oldest = d;
      if (today && d === today) todayCount++;
    }
  }
  return { newestSeen: newest, oldestSeen: oldest, offersWithDate: withDate, offersWithoutDate: withoutDate, checkedToday: todayCount };
}

// ---- Price freshness ------------------------------------------------------
// One rule: a date belongs to the offer that was actually fetched. Nothing here
// invents a date, and nothing here decides a price is "still valid" on its own.
//
// Ranking rule (approved 2026-12-06): a price may only be presented as the
// cheapest when it is recent enough to trust. A price is demoted to "check it"
// when either
//   - it is older than its category TTL, or
//   - it is more than 48h older than the freshest competitor for the same product.
// A price with no date at all is always "check it".
const DAY_MS = 86400000;
const TTL_DAYS = { electronics: 3, pharmacy: 7, grocery: 2 };
const ELECTRONICS = /لابتوب|لاب توب|موبايل|تليفون|شاشه|شاشة|تلفزيون|غساله|غسالة|ثلاجه|ثلاجة|بوتاجاز|مكيف|تكييف|سماعه|سماعة|هارد|رام|بروسيسور|كاميرا|طابعه|طابعة|ميكروويف|خلاط|مروحه|مروحة|اير فراير|ريسيفر|راوتر|باور بانك|شاحن|كيبورد|ماوس/i;
const PHARMACY = /دواء|اقراص|أقراص|كبسول|شراب|امبول|أمبول|كريم|مرهم|قطره|قطرة|فيتامين|مكمل|لبوس|بخاخ|سيروم|واقي شمس/i;

function ttlDays(title) {
  if (ELECTRONICS.test(title)) return TTL_DAYS.electronics;
  if (PHARMACY.test(title)) return TTL_DAYS.pharmacy;
  return TTL_DAYS.grocery;
}

// 'n' checked today, 'r' recent, 'o' stale, 'u' no date at all.
function freshnessState(seen, newestSeen, today, ttl) {
  if (!seen) return 'u';
  const age = (Date.parse(today) - Date.parse(seen)) / DAY_MS;
  if (!(age >= 0)) return 'u';
  if (age > ttl) return 'o';
  if (newestSeen && (Date.parse(newestSeen) - Date.parse(seen)) / DAY_MS > 2) return 'o';
  return age < 1 ? 'n' : 'r';
}

function build() {
  let canon;
  try { canon = JSON.parse(fs.readFileSync(path.join(ROOT, 'canonical-db.json'), 'utf8')); }
  catch { console.log('canonical-db.json missing — run node canonical.js first'); process.exit(1); }
  let status = { runs: {}, sources: {} };
  try { status = JSON.parse(fs.readFileSync(path.join(ROOT, 'status.json'), 'utf8')); } catch {}

  const { failedPairs, demoteFailedShelf } = require('./freshness');

// Slim payload: per product keep title/size + best 5 offers by price.
  const FAILED = failedPairs(status);

  const products = canon.products.map((p) => ({
    t: p.title,
    s: p.size || null,
    c: shelfForOffers(p.offers),
    // One picture per product: the first store offer that carries one. The crawlers have
    // always captured it; this line is what was missing between the crawl and the app.
    i: ((p.offers || []).map((o) => o.img).filter(Boolean)[0]) || null,
    o: (() => {
      const ttl = ttlDays(p.title);
      const seenList = (p.offers || []).map((o) => o.last).filter(Boolean).sort();
      const newestSeen = seenList.length ? seenList[seenList.length - 1] : null;
      const today = new Date().toISOString().slice(0, 10);
      return (p.offers || [])
        .map((o) => {
          const x = { st: o.store, p: o.price, u: o.url || null };
          // When this price was actually checked. Carried prices keep their own date.
          if (o.last) x.seen = o.last;
          if (o.snap) x.snap = o.snap;
          if (o.unitPrice) x.up = o.unitPrice;
          // Wholesale dozen price, carried for display only. It never enters the ranking.
          if (o.wz) x.wz = o.wz;
          if (o.fakeSale) x.fake = 1;
          if (o.priceDrop) x.drop = 1;
          // A sold-out row is not a price you can buy at. Flag it so the app can say so
          // instead of presenting it as the cheapest thing on the shelf.
          if (o.stock === 'out') x.out = 1;
          x.f = freshnessState(o.last, newestSeen, today, ttl);
          // The shelf that this price came from failed in the run that stamped it:
          // the date is not a successful check, so it cannot read as one.
          x.f = demoteFailedShelf(x.f, o, FAILED);
          return x;
        })
        // A price we cannot stand behind never outranks one we can, however low it is.
        .sort((a, b) => {
          // A sold-out row never outranks one you can actually buy, whatever its price.
          const oa = a.out ? 1 : 0, ob = b.out ? 1 : 0;
          if (oa !== ob) return oa - ob;
          const ea = a.f === 'n' || a.f === 'r' ? 0 : 1;
          const eb = b.f === 'n' || b.f === 'r' ? 0 : 1;
          return ea - eb || (a.p || 0) - (b.p || 0);
        })
        .slice(0, 3);
    })(),
  })).filter((p) => p.o.length);

  const built = canon.built;
  const verified = (status.runs && status.runs.snapshot && status.runs.snapshot.at) || canon.built;
  // Catalog sync time is not price freshness: this says when the file was built,
  // the per-offer seen/snap says when each price was last actually checked.
  const syncedAt = new Date().toISOString();
  const freshness = summarizeFreshness(products, syncedAt.slice(0, 10));
  // Counted over the products actually in the bundle, never assumed from the run.
  const shelves = {};
  for (const sh of SHELVES) shelves[sh.id] = 0;
  for (const p of products) if (p.c) shelves[p.c] = (shelves[p.c] || 0) + 1;

  fs.mkdirSync(DIST, { recursive: true });
  const prices = { schema: SCHEMA, built, verified, syncedAt, count: products.length, freshness, shelves, shelfList: SHELVES, products };
  fs.writeFileSync(path.join(DIST, 'prices.json'), JSON.stringify(prices));
  fs.writeFileSync(path.join(DIST, 'version.json'), JSON.stringify({ schema: SCHEMA, built, verified, syncedAt, count: products.length, freshness, shelves, shelfList: SHELVES }));

  // ---- small search index -------------------------------------------------
  // The phone used to download the whole prices.json (tens of MB) just to search it.
  // This index carries only what a search needs: the normalized name, the product id
  // and the normalized size. No prices, no offers, no images. It is split by the first
  // character of the name, so typing "برسيل" loads one small file, not the catalogue.
  const NORMIDX = (s) => (s || '').toLowerCase()
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[\u064B-\u0652]/g, '').replace(/\s+/g, ' ').trim();
  const shardOf = (n) => {
    const c = (n || '#').charAt(0);
    return /[a-z0-9\u0621-\u064A]/.test(c) ? c : '_';
  };
  const sizeKey = (p) => {
    if (!p.s || !(p.s.qty > 0)) return '';
    const base = p.s.base === 'g' ? 'g' : (p.s.base === 'ml' ? 'ml' : String(p.s.base || ''));
    return String(Math.round(p.s.qty * 1000) / 1000) + base;
  };
  const shards = new Map();
  products.forEach((p, i) => {
    const nm = NORMIDX(p.t);
    const k = shardOf(nm);
    if (!shards.has(k)) shards.set(k, []);
    shards.get(k).push([nm, i, sizeKey(p)]);
  });
  const idxDir = path.join(DIST, 'idx');
  const datDir = path.join(DIST, 'dat');
  fs.rmSync(idxDir, { recursive: true, force: true });
  fs.rmSync(datDir, { recursive: true, force: true });
  fs.mkdirSync(idxDir, { recursive: true });
  fs.mkdirSync(datDir, { recursive: true });
  // File names are ASCII on purpose: these are published as GitHub release assets,
  // where an Arabic file name has to be percent-encoded and is easy to break.
  // manifest.json maps a shard letter to its two file names.
  const manifest = {};
  let idxBytes = 0, datBytes = 0, n = 0;
  for (const [k, arr] of shards) {
    // Release assets are flat, so the two kinds never share a name: i05 is the index
    // shard, d05 is the same shard's product details.
    const num = String(++n).padStart(2, '0');
    manifest[k] = num;
    const ibody = JSON.stringify(arr);
    const rows = arr.map(([, id]) => products[id]);
    const dbody = JSON.stringify(rows);
    fs.writeFileSync(path.join(idxDir, 'i' + num + '.json'), ibody);
    fs.writeFileSync(path.join(datDir, 'd' + num + '.json'), dbody);
    idxBytes += Buffer.byteLength(ibody);
    datBytes += Buffer.byteLength(dbody);
  }
  fs.writeFileSync(path.join(idxDir, 'manifest.json'), JSON.stringify(manifest));

  // Assets live in public/ locally and at the repo root in CI; copy whichever exists.
  for (const name of ['icon.svg', 'icon-192.png', 'icon-512.png', 'manifest.webmanifest']) {
    for (const dir of ['public', '.']) {
      const src = path.join(ROOT, dir, name);
      if (fs.existsSync(src)) { fs.copyFileSync(src, path.join(DIST, name)); break; }
    }
  }

  // Split the inline template into three real files, so a code change only
  // replaces app.js/style.css and the data file stays untouched.
  const styleMatch = HTML.match(/<style>([\s\S]*?)<\/style>/);
  const scriptMatch = HTML.match(/<script>([\s\S]*?)<\/script>/);
  if (!styleMatch || !scriptMatch) throw new Error('template markers missing');
  const css = styleMatch[1].trim();
  const js = scriptMatch[1].trim();
  const html = HTML
    .replace(styleMatch[0], '<link rel="stylesheet" href="./style.css">')
    .replace(scriptMatch[0], '<script src="./app.js" defer></script>');

  fs.writeFileSync(path.join(DIST, 'index.html'), html);
  fs.writeFileSync(path.join(DIST, 'app.js'), js + '\n');
  fs.writeFileSync(path.join(DIST, 'style.css'), css + '\n');
  // GitHub Pages: skip Jekyll so files are served exactly as built.
  fs.writeFileSync(path.join(DIST, '.nojekyll'), '');
  fs.writeFileSync(path.join(DIST, 'sw.js'), SW);

  const kb = Math.round(fs.statSync(path.join(DIST, 'prices.json')).size / 1024);
  console.log(`publish: dist/ built — ${products.length} products, prices.json ${kb} KB, idx ${Math.round(idxBytes / 1024)} KB + dat ${Math.round(datBytes / 1024)} KB in ${shards.size} shards, built ${built}`);
}

const SW = `// App shell cache + data freshness. Code changes ship as a new cache name;
// data (prices.json/version.json) is always fetched from the network first.
const CACHE = 'priceapp-shell-v1';
const SHELL = ['./', './index.html', './app.js', './style.css', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.endsWith('prices.json') || url.pathname.endsWith('version.json')) {
    e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
    return;
  }
  e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
`;

const HTML = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0d6e4f">
<title>قارن الأسعار</title>
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icon.svg">
<style>
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;font-family:system-ui,"Segoe UI",Tahoma,sans-serif;background:#f4f6f5;color:#1c2b26;padding-bottom:64px}
header{background:#0d6e4f;color:#fff;padding:12px 16px;position:sticky;top:0;z-index:5}
header h1{margin:0;font-size:18px;font-weight:700}
#stamp{font-size:11px;opacity:.85;margin-top:3px}
main{padding:12px;max-width:640px;margin:0 auto}
input[type=search],textarea{width:100%;padding:12px;font-size:16px;border:1px solid #cfd8d4;border-radius:10px;background:#fff;font-family:inherit}
textarea{min-height:70px;resize:vertical}
#count{font-size:12px;color:#33463f;margin:8px 2px}
ul#results{list-style:none;padding:0;margin:0}
ul#results>li{background:#fff;border-radius:12px;padding:10px 12px;margin-bottom:8px;box-shadow:0 1px 2px rgba(0,0,0,.06)}
.pt{font-weight:600;font-size:14px;line-height:1.35}
.sz{font-size:11px;color:#5a6b64;margin-top:2px}
.offer{display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-top:1px dashed #e3eae7;font-size:13px;align-items:center}
.st{color:#33463f}
.price{color:#0d6e4f;font-weight:700;white-space:nowrap}
.unit{font-size:10px;color:#7a5c00;background:#fdf3d7;border-radius:8px;padding:1px 5px;white-space:nowrap}
.fake{color:#9a3b26;font-weight:700;font-size:11px}
.drop{color:#0d6e4f;font-weight:700;font-size:11px}
a{color:#2b6cb0;text-decoration:none}
.row{display:flex;gap:8px;margin-top:8px}
.row.tight{margin-top:6px;justify-content:flex-start}
.row.tight button{padding:6px 10px;font-size:12px}
button{font-family:inherit;font-size:13px;padding:9px 12px;border-radius:10px;border:1px solid #cfd8d4;background:#fff;color:#1c2b26}
button.primary{background:#0d6e4f;color:#fff;border-color:#0d6e4f}
button.ghost{background:#f4f6f5}
nav{position:fixed;bottom:0;left:0;right:0;display:flex;background:#fff;border-top:1px solid #e3eae7;padding:6px;gap:6px;z-index:6}
nav button{flex:1;border:none;background:none;font-size:12px;padding:8px 4px;color:#5a6b64}
nav button.on{color:#0d6e4f;font-weight:700}
.hidden{display:none}
.empty{font-size:13px;color:#5a6b64;text-align:center;padding:24px 8px}
#state{display:none;background:#fff;border:1px solid #e3eae7;border-radius:12px;padding:14px;margin-bottom:10px;font-size:13px;text-align:center;line-height:1.7}
#state.on{display:block}
#state .spin{display:inline-block;width:14px;height:14px;border:2px solid #cfd8d4;border-top-color:#0d6e4f;border-radius:50%;animation:sp .8s linear infinite;vertical-align:-2px;margin-left:6px}
@keyframes sp{to{transform:rotate(360deg)}}
#retry{margin-top:10px}
#toast{position:fixed;bottom:76px;right:50%;transform:translateX(50%);background:#1c2b26;color:#fff;font-size:12px;padding:8px 14px;border-radius:20px;opacity:0;transition:opacity .25s;pointer-events:none}
#toast.on{opacity:.95}
.note{border:1px solid #e3eae7;border-radius:10px;padding:8px;margin-bottom:8px;font-size:13px;background:#fff}
.note small{color:#5a6b64;font-size:11px}
</style>
</head>
<body>
<header>
  <h1>قارن الأسعار</h1>
  <div id="stamp">بنحمّل الأسعار…</div>
</header>
<main>
  <section id="v-search">
    <div id="state"><span id="stateText"></span><span class="spin"></span><div id="retryWrap"><button id="retry" class="primary">إعادة المحاولة</button></div></div>
    <input id="q" type="search" placeholder="اكتب اسم المنتج…" autocomplete="off" disabled>
    <div id="count"></div>
    <ul id="results"></ul>
  </section>

  <section id="v-saved" class="hidden">
    <ul id="savedList" style="list-style:none;padding:0;margin:0"></ul>
  </section>

  <section id="v-notes" class="hidden">
    <div class="row" style="margin-bottom:10px">
      <button class="primary" id="newNote">ملاحظة جديدة</button>
    </div>
    <div id="noteBox" class="hidden" style="background:#fff;border-radius:12px;padding:10px;margin-bottom:10px">
      <textarea id="noteText" placeholder="اكتب ملاحظتك… (مثال: السعر غلط، أو المنتج مش موجود)"></textarea>
      <div class="row">
        <button class="primary" id="sendNote">ابعتها واتساب</button>
        <button class="ghost" id="cancelNote">إلغاء</button>
      </div>
    </div>
    <div id="notesList"></div>
  </section>
</main>
<nav>
  <button data-v="search" class="on">بحث</button>
  <button data-v="saved">قائمتي</button>
  <button data-v="notes">ملاحظاتي</button>
</nav>
<div id="toast"></div>
<script>
const $ = (id) => document.getElementById(id);
const norm = (s) => (s || '').toLowerCase()
  .replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c))
  .replace(/[ً-ْٰ]/g, '').replace(/[أإآٱ]/g, 'ا')
  .replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\\s+/g, ' ').trim();
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = (n) => (n == null ? '' : Number(n).toLocaleString('en-US', {maximumFractionDigits: 0}));
const sizeTxt = (s) => {
  if (!s || !s.qty) return '';
  const b = s.base;
  if (b === 'g') return (s.qty >= 1000 ? (s.qty / 1000) + ' كجم' : s.qty + ' جم');
  if (b === 'ml') return (s.qty >= 1000 ? (s.qty / 1000) + ' لتر' : s.qty + ' مل');
  return s.qty + ' قطعة';
};
const toast = (m) => { const t = $('toast'); t.textContent = m; t.classList.add('on'); setTimeout(() => t.classList.remove('on'), 2200); };
const LS = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

let DATA = null, VIEW = 'search';
let saved = LS.get('saved', []);      // [{t, best, store}]
let notes = LS.get('notes', []);      // [{ts, text, product}]

function stampLine(d) {
  const v = new Date(d.verified || d.built);
  const dt = v.toLocaleDateString('ar-EG') + ' ' + v.toLocaleTimeString('ar-EG', {hour: '2-digit', minute: '2-digit'});
  $('stamp').textContent = 'آخر تحديث للأسعار: ' + dt + ' · ' + fmt(d.count) + ' منتج';
}

async function loadData(force) {
  const r = await fetch('prices.json', force ? {cache: 'no-store'} : {});
  if (!r.ok) throw new Error('http ' + r.status);
  DATA = await r.json();
  for (const p of DATA.products) p._n = norm(p.t);
  LS.set('built', DATA.built);
  stampLine(DATA);
  render();
}

async function checkUpdate() {
  try {
    const r = await fetch('version.json', {cache: 'no-store'});
    if (!r.ok) return;
    const v = await r.json();
    if (v.built && v.built !== LS.get('built', null)) {
      await loadData(true);
      toast('تم تحديث الأسعار');
    }
  } catch {}
}

function productLi(p) {
  const isSaved = saved.some((s) => s.t === p.t);
  const offers = p.o.map((o) =>
    '<div class="offer"><span class="st">' + esc(o.st) + (o.u ? ' <a href="' + esc(o.u) + '" target="_blank" rel="noopener">فتح</a>' : '') + '</span>' +
    '<span><span class="price">' + fmt(o.p) + ' ج</span>' +
    (o.up ? ' <span class="unit">' + o.up.value + ' ج/' + esc(o.up.per) + '</span>' : '') +
    (o.fake ? ' <span class="fake">خصم وهمي؟</span>' : '') +
    (o.drop ? ' <span class="drop">نزل</span>' : '') +
    '</span></div>').join('');
  const best = p.o[0];
  return '<li><div class="pt">' + esc(p.t) + '</div>' +
    (sizeTxt(p.s) ? '<div class="sz">' + sizeTxt(p.s) + '</div>' : '') +
    offers +
    '<div class="row tight"><button data-save="' + esc(p.t) + '" data-best="' + best.p + '" data-store="' + esc(best.st) + '">' +
    (isSaved ? 'محفوظ ✓' : 'احفظها') + '</button></div></li>';
}

function render() {
  if (!DATA) return;
  if (VIEW === 'search') {
    const q = norm($('q').value);
    const ul = $('results');
    if (q.length < 2) { ul.innerHTML = ''; $('count').textContent = ''; return; }
    const toks = q.split(' ').filter(Boolean);
    const all = DATA.products.filter((p) => toks.every((t) => /^[0-9]+$/.test(t)
      ? new RegExp('(?:^|[^0-9])' + t + '(?![0-9])').test(p._n)
      : p._n.includes(t)))
      .sort((a, b) => (b.o.length - a.o.length) || ((a.o[0] ? a.o[0].p : 0) - (b.o[0] ? b.o[0].p : 0)));
    const hits = all.slice(0, 30);
    $('count').textContent = all.length
      ? (all.length > hits.length ? 'لقينا ' + all.length + ' منتج، بنعرض أول ' + hits.length : 'لقينا ' + all.length + ' منتج')
      : 'مفيش نتايج للكلمة دي';
    ul.innerHTML = hits.map(productLi).join('');
  }
  if (VIEW === 'saved') {
    const ul = $('savedList');
    ul.innerHTML = saved.length
      ? saved.map((s) => '<li style="background:#fff;border-radius:12px;padding:10px 12px;margin-bottom:8px"><div class="pt">' + esc(s.t) + '</div><div class="sz">أرخص: ' + fmt(s.best) + ' ج عند ' + esc(s.store || '') + '</div><div class="row"><button data-unsave="' + esc(s.t) + '">شيلها</button></div></li>').join('')
      : '<div class="empty">لسه محفظتش حاجة. دوّر على منتج واضغط «احفظها».</div>';
  }
  if (VIEW === 'notes') {
    $('notesList').innerHTML = notes.length
      ? notes.slice().reverse().map((n) => '<div class="note"><div>' + esc(n.text) + '</div><small>' + new Date(n.ts).toLocaleString('ar-EG') + (n.product ? ' · ' + esc(n.product) : '') + '</small></div>').join('')
      : '<div class="empty">مفيش ملاحظات.</div>';
  }
}

document.addEventListener('click', (e) => {
  const t = e.target;
  if (t.dataset && t.dataset.save) {
    const title = t.dataset.save;
    if (!saved.some((s) => s.t === title)) {
      saved.push({t: title, best: Number(t.dataset.best), store: t.dataset.store});
      LS.set('saved', saved); t.textContent = 'محفوظ ✓'; toast('اتحفظت في قائمتك');
    }
  }
  if (t.dataset && t.dataset.unsave) {
    saved = saved.filter((s) => s.t !== t.dataset.unsave);
    LS.set('saved', saved); render();
  }
  if (t.dataset && t.dataset.v) {
    VIEW = t.dataset.v;
    document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === VIEW));
    ['search', 'saved', 'notes'].forEach((v) => $('v-' + v).classList.toggle('hidden', v !== VIEW));
    render();
  }
});

$('q').addEventListener('input', render);

$('newNote').addEventListener('click', () => $('noteBox').classList.toggle('hidden'));
$('cancelNote').addEventListener('click', () => { $('noteBox').classList.add('hidden'); $('noteText').value = ''; });
$('sendNote').addEventListener('click', () => {
  const txt = $('noteText').value.trim();
  if (!txt) { toast('اكتب الملاحظة الأول'); return; }
  notes.push({ts: Date.now(), text: txt});
  LS.set('notes', notes);
  $('noteText').value = ''; $('noteBox').classList.add('hidden');
  render();
  window.location.href = 'https://wa.me/?text=' + encodeURIComponent('ملاحظة على تطبيق الأسعار: ' + txt);
});

const qs = new URLSearchParams(location.search);
const initialQ = qs.get('q');
if (initialQ) $('q').value = initialQ;
const initialV = qs.get('v');
if (initialV && ['saved', 'notes'].includes(initialV)) {
  VIEW = initialV;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === VIEW));
  ['search', 'saved', 'notes'].forEach((v) => $('v-' + v).classList.toggle('hidden', v !== VIEW));
}

function setState(text, busy, retry) {
  const el = $('state');
  if (!text) { el.classList.remove('on'); return; }
  $('stateText').textContent = text;
  el.classList.add('on');
  el.querySelector('.spin').style.display = busy ? 'inline-block' : 'none';
  $('retryWrap').style.display = retry ? 'block' : 'none';
}

async function boot() {
  $('q').disabled = true;
  setState(DATA ? '' : 'بنحمّل الأسعار. الملف حوالي ٢ ميجا، بياخد لحظات أول مرة وبعدها بيتخزن على الموبايل.', true, false);
  try {
    await loadData(false);
    $('q').disabled = false;
    setState('');
    checkUpdate();
  } catch (e) {
    setState('معرفناش نحمّل الأسعار. اتأكد إن فيه نت وجرب تاني.', false, true);
  }
}

$('retry').addEventListener('click', boot);
boot();
document.addEventListener('visibilitychange', () => { if (!document.hidden && DATA) checkUpdate(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
</script>
</body>
</html>`;

build();
