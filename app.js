const $ = (id) => document.getElementById(id);
const norm = (s) => (s || '').toLowerCase()
  .replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c))
  .replace(/[ً-ْٰ]/g, '').replace(/[أإآٱ]/g, 'ا')
  .replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// Money as the store shows it: piastres when the price has them (49.75, 0.25), whole
// pounds when it does not (54, never "54.00"). Rounding to the pound invented a price the
// store never asked for (DAN OFF 250 ml at Gardenia: 49.75 read as 50, and anything under
// half a pound read as zero).
const fmt = (n) => {
  if (n == null || n === '') return '';
  const v = Number(n);
  if (!isFinite(v)) return '';
  const hasPiastres = Math.abs(v - Math.round(v)) >= 0.005;
  return v.toLocaleString('en-US', hasPiastres
    ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
    : { maximumFractionDigits: 0 });
};
const sizeTxt = (s) => {
  if (!s || !s.qty) return '';
  const b = s.base;
  if (b === 'g') return (s.qty >= 1000 ? (s.qty / 1000) + ' كجم' : s.qty + ' جم');
  if (b === 'ml') return (s.qty >= 1000 ? (s.qty / 1000) + ' لتر' : s.qty + ' مل');
  return s.qty + ' قطعة';
};
// A unit price on a tiny pack is arithmetic, not shopping: 10 ml of perfume divided into
// a litre prints 8,000 ج/لتر and reads like a mistake (owner, 2026-12-17). Under 50 ml or
// 50 g the card shows the price alone and drops the per-unit line.
const tinyPack = (p) => {
  const s = p && p.s;
  if (!s || !(s.qty > 0)) return false;
  if (s.base !== 'g' && s.base !== 'ml') return false;
  return s.qty < 50;
};
const toast = (m) => { const t = $('toast'); t.textContent = m; t.classList.add('on'); setTimeout(() => t.classList.remove('on'), 2200); };
const LS = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

let DATA = null, VIEW = 'home', FILTER = null, PARTIAL = false;
// How many search results are on screen. It grows by a page per tap and resets when the
// query changes, so a broad word like «زيت» (2,400 products) is reachable, not capped.
let SHOW_LIMIT = 30;
// How many products the index matched. The index loads at most 200 rows, but the count
// shown to the shopper is what actually matched, not the size of the download.
let POOL_TOTAL = 0;
const SHOW_STEP = 30;
let LAST_QUERY = '';
let saved = LS.get('saved', []);      // [{t, best, store}]
let notes = LS.get('notes', []);      // [{ts, text, product}]

// Stores the app compares, with Arabic labels. A store that has no price checked today
// is shown as غير متاح rather than quietly disappearing: a missing price must never read
// as "cheaper elsewhere". 'amazon' is tracked but the catalog has no prices from it.
const STORE_AR = {amazon:'أمازون', elghazawy:'الغزاوي', spinneys:'سبينس', seoudi:'سعودي', hyperone:'هايبر وان',
  kimostore:'كيمو ستور', dream2000:'دريم 2000', compumarts:'كمبيو مارتس', gardenia:'جاردينيا',
  awadserag:'عوض سراج', tradeline:'ترايدلاين', darelcomputer:'دار الكمبيوتر', smartkoshk:'سمارت كوشك',
  zoka:'زوكا', siam:'سيام', prifix:'بريفيكس'};
const TRACKED = ['amazon'];                 // tracked stores the catalog may carry no prices from
const storeAr = (id) => STORE_AR[id] || id;
let STORE_LAST = {};                        // st -> newest seen date present in the bundle
let HAS_DATES = false;                      // does this bundle carry check dates at all?

function stampLine(d) {
  const v = new Date(d.verified || d.built);
  const dt = v.toLocaleDateString('ar-EG') + ' ' + v.toLocaleTimeString('ar-EG', {hour: '2-digit', minute: '2-digit'});
  $('stamp').textContent = 'آخر تحديث للأسعار: ' + dt + ' · ' + fmt(d.count) + ' منتج';
}

async function loadData(force, full) {
  // The home screen needs a small file: the grocery comparison pool and the counters.
  // The whole catalogue stays on the server until a search or a shelf actually needs it,
  // so the first screen paints without pulling 34 MB onto a weak phone.
  let r = null;
  if (!full) {
    try {
      const h = await fetch('home.json', force ? {cache: 'no-store'} : {});
      if (h.ok) { r = h; PARTIAL = true; }
    } catch (e) { r = null; }
  }
  if (!r) { r = await fetch('prices.json', force ? {cache: 'no-store'} : {}); PARTIAL = false; }
  if (!r.ok) throw new Error('http ' + r.status);
  DATA = await r.json();
  STORE_LAST = {};
  HAS_DATES = false;
  for (const p of DATA.products) {
    p.o = (p.o || []).slice().sort(offerOrder);
    p._n = norm(p.t);
    for (const o of p.o) if (o.seen) {
      HAS_DATES = true;
      if (!STORE_LAST[o.st] || o.seen > STORE_LAST[o.st]) STORE_LAST[o.st] = o.seen;
    }
    // Best price per kilo/litre among this product's offers, when its offers carry one.
    // Used only to break ties between equally relevant results, never to hide a price.
    let best = null;
    for (const o of p.o) {
      if (!o.up || !(o.up.value > 0)) continue;
      if (!best || o.up.value < best.value) best = { value: o.up.value, per: o.up.per };
    }
    p._u = best;
  }
  LS.set('built', DATA.built);
  stampLine(DATA);
  render();
}

async function checkUpdate() {
  try {
    const r = await fetch('version.json', {cache: 'no-store'});
    if (!r.ok) return;
    const m = await r.json();
    if (m && m.built && m.built !== LS.get('built', null)) {
      await loadData(true);
      toast('تم تحديث الأسعار');
    }
  } catch {}
}

const TODAY = new Date().toISOString().slice(0, 10);
const MONTHS_AR = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
// The exact day a price was last checked, for a price that is too old to trust.
function dateAr(iso) {
  const d = new Date(String(iso || '') + 'T00:00:00Z');
  if (isNaN(d.getTime())) return 'مش معروف';
  return d.getUTCDate() + ' ' + MONTHS_AR[d.getUTCMonth()];
}
const ago = (d) => (d <= 0 ? 'النهاردة' : d === 1 ? 'امبارح' : d === 2 ? 'من يومين' : 'قبل ' + d + ' يوم');

// A price is only shown as trusted when it was checked recently. The state comes
// from the data ('n' today, 'r' recent, 'o' stale, 'u' no date), never guessed here.
// The order a card shows its offers in: a price confirmed today first, the recent ones
// after it, the stale ones after those, and a sold-out row last whatever it costs. Within
// a group the cheaper price comes first. The bundle arrives sorted this way, but the app
// must not depend on it: an older bundle, a shard row or a re-fetched product can be in
// any order, and a stale price at the top of a card reads as today's price.
const OFFER_RANK = { n: 0, r: 1, o: 2, u: 2 };
function offerOrder(a, b) {
  const oa = a.out ? 1 : 0, ob = b.out ? 1 : 0;
  if (oa !== ob) return oa - ob;
  const fa = OFFER_RANK[a.f] === undefined ? 3 : OFFER_RANK[a.f];
  const fb = OFFER_RANK[b.f] === undefined ? 3 : OFFER_RANK[b.f];
  if (fa !== fb) return fa - fb;
  return (a.p || 0) - (b.p || 0);
}

function freshTag(o) {
  // A bundle built before check dates existed cannot say a price is unavailable today;
  // it can only say "review it", which is the honest label.
  if (!HAS_DATES) return '<span class="ft ft-o">راجعه</span>';
  if (!o.seen || o.f === 'u') return '<span class="ft ft-x">غير متاح · تاريخ السعر مش معروف</span>';
  const days = Math.max(0, Math.round((Date.parse(TODAY) - Date.parse(o.seen)) / 86400000));
  // A stale price is still shown, but it must say when it was last updated. "Not
  // available" hides a number the shopper may still want; a date tells them how much
  // to trust it. Both the day and the month are printed, never a vague "days ago".
  if (o.f === 'o') return '<span class="ft ft-x">آخر تحديث ' + dateAr(o.seen) + ' · السعر مش محدَّث</span>';
  if (o.f === 'n' || days === 0) return '<span class="ft ft-n">اتأكد النهاردة</span>';
  return '<span class="ft ft-r">آخر فحص ' + ago(days) + '</span>';
}

// A store whose crawl failed for some categories in the last published run. status.json is
// written by the data run and shipped with the bundle. A failed category is not the same as a
// store being offline, so it gets its own honest line instead of disappearing from the app.
const CAT_AR = {rice:'أرز', sugar:'سكر', milk:'لبن', chicken:'فراخ', cheese:'جبنة', pasta:'مكرونة',
  oil:'زيت', eggs:'بيض', soap:'صابون', flour:'دقيق', detergent:'منظفات', butter:'زبدة', ghee:'سمنة',
  tea:'شاي', water:'مياه', juice:'عصير', yogurt:'زبادي', bread:'عيش', meat:'لحوم', fish:'أسماك',
  phones:'موبايلات', laptop:'لابتوب', makeup:'مكياج', 'hair-care':'عناية بالشعر',
  'personal-care':'عناية شخصية', 'all-fragrances':'عطور', 'skin-care':'عناية بالبشرة',
  'kitchen-appliances':'أجهزة مطبخ', 'big-home-appliances':'أجهزة منزلية',
  'home-appliances':'أجهزة منزلية', 'computer-units':'وحدات كمبيوتر', accessories:'إكسسوارات'};
const catAr = (s) => CAT_AR[s] || String(s).replace(/-/g, ' ');
let TEMP_OFF = {};   // store id -> [Arabic category labels] that failed in the last run

// "elghazawy/rice: El Ghazawy HTTP 500" and "ghazawy phones: HTTP 500" are the two shapes
// the pipeline records. Only server-side failures count; a 404 is a dead page, not a shelf.
function parseFailures(texts) {
  const out = {}, seen = {};
  for (const raw of texts || []) {
    const m = String(raw).match(/^([a-z0-9_-]+)[\/ ]([a-z0-9_-]+):\s*(.*)$/i);
    if (!m) continue;
    const store = m[1] === 'ghazawy' ? 'elghazawy' : m[1];
    const cat = m[2];
    if (!/\b(500|502|503|504|timeout|ETIMEDOUT|ECONNRESET|EAI_AGAIN)\b/i.test(m[3])) continue;
    if (seen[store + '|' + cat]) continue;
    seen[store + '|' + cat] = 1;
    (out[store] = out[store] || []).push(catAr(cat));
  }
  return out;
}

async function loadStatus() {
  try {
    const r = await fetch('status.json', {cache: 'no-store'});
    if (!r.ok) return;
    const s = await r.json();
    const CUTOFF = 36 * 3600 * 1000;
    const now = Date.now();
    if (s && s.failures && typeof s.failures === 'object') {
      // Carry-forward map: "store|category" -> when it last failed. A shelf that failed keeps
      // showing until a run crawls that store cleanly, and the age cutoff stops a dead entry
      // from living forever.
      const out = {};
      for (const [k, when] of Object.entries(s.failures)) {
        const parts = String(k).split('|');
        const store = parts[0], cat = parts[1];
        if (!store || !cat) continue;
        const t = Date.parse(when);
        if (!t || now - t > CUTOFF) continue;
        (out[store] = out[store] || []).push(catAr(cat));
      }
      TEMP_OFF = out;
      return;
    }
    const runs = (s && s.runs) || {};
    const fresh = Object.values(runs).filter((x) => x && x.at && (now - Date.parse(x.at)) < CUTOFF);
    TEMP_OFF = parseFailures(fresh.flatMap((x) => x.errors || []));
  } catch {}
}

// The stores with no price checked today, named, so nothing is missing silently.
function storeStatusLine() {
  if (!HAS_DATES) return 'الأسعار دي من غير تواريخ فحص، فمش بنقدر نقول مين متاح النهاردة — راجعها قبل ما تعتمد عليها';
  const today = TODAY;
  const off = [];
  for (const st of Object.keys(STORE_LAST)) {
    const seen = STORE_LAST[st];
    if (seen && seen < today) {
      const d = Math.max(0, Math.round((Date.parse(today) - Date.parse(seen)) / 86400000));
      off.push(storeAr(st) + ' (آخر سعر ' + ago(d) + ')');
    }
  }
  for (const st of TRACKED) if (!STORE_LAST[st]) off.push(storeAr(st) + ' (مفيش أسعار خالص)');
  const parts = [];
  if (off.length) parts.push('غير متاح النهاردة: ' + off.join(' · '));
  // Named in Arabic, three shelves at most: a long technical list of English category
  // slugs told the shopper nothing and took a tenth of the screen.
  const temp = Object.keys(TEMP_OFF)
    .filter((st) => TEMP_OFF[st] && TEMP_OFF[st].length)
    .map((st) => storeAr(st) + ': ' + TEMP_OFF[st].slice(0, 3).join('، ') + (TEMP_OFF[st].length > 3 ? ' وغيرها' : ''));
  if (temp.length) parts.push('أقسام مش متاحة مؤقتاً: ' + temp.join(' · '));
  return parts.join(' · ');
}
function paintStoreStatus() {
  const el = $('storeStatus');
  if (!el) return;
  // The "غير متاح النهارده" line is honest but it is a report of failure: it belongs
  // where someone is checking a price, not as the first thing a shopper reads.
  const t = VIEW === 'home' ? '' : storeStatusLine();
  el.textContent = t;
  el.classList.toggle('on', !!t);
}

function productLi(p) {
  const isSaved = saved.some((s) => s.t === p.t);
  const bestFresh = p.o[0] && (p.o[0].f === 'n' || p.o[0].f === 'r');
  const tiny = tinyPack(p);
  const offers = p.o.map((o) =>
    '<div class="offer"><span class="st">' + esc(storeAr(o.st)) + (o.u ? ' <a href="' + esc(o.u) + '" target="_blank" rel="noopener">فتح</a>' : '') +
    // Seoudi prices come from the site's default store view, not from a chosen branch:
    // the number can differ by district, so the row says which price this is.
    (o.st === 'seoudi' ? ' <span class="branch">سعر الموقع الأساسي</span>' : '') + '</span>' +
    '<span><span class="price">' + fmt(o.p) + ' ج</span> ' +
    (o.up && !tiny ? ' <span class="unit">' + o.up.value + ' ج/' + esc(o.up.per) + '</span>' : '') +
    (o.wz ? ' <span class="wz">الدستة ' + fmt(o.wz) + ' ج</span>' : '') +
    (o.out ? ' <span class="ft ft-x">خلص</span>' : '') +
    freshTag(o) +

    (o.drop ? ' <span class="drop">نزل</span>' : '') +
    '</span></div>').join('');
  const best = p.o[0];
  // The same product listed under several titles from one store: one card, and the
  // number says how many rows it stands for.
  const alsoLine = p._also ? '<div class="sz">و' + p._also + ' عرض تاني لنفس المنتج</div>' : '';
  const unitLine = (p._u && !tiny) ? (sizeTxt(p.s) ? ' · ' : '') + 'الأوفر ' + p._u.value + ' ج/' + p._u.per : '';
  return '<li><div class="resRow">' + thumb(p, 'resImg', false) + '<div class="resMain">' + '<div class="pt">' + esc(p.t) + '</div>' +
    (sizeTxt(p.s) || unitLine ? '<div class="sz">' + sizeTxt(p.s) + unitLine + '</div>' : '') +
    alsoLine +
    (bestFresh ? '' : '<div class="warnline">أرخص سعر هنا لسه متأكدش — راجعه قبل ما تعتمد عليه</div>') +
    offers +
    '<div class="row tight"><button data-save="' + esc(p.t) + '" data-best="' + best.p + '" data-store="' + esc(best.st) + '">' +
    (isSaved ? 'محفوظ ✓' : 'احفظها') + '</button>' +
    (p._shard ? '<button data-cmp="' + p._shard + ':' + p._pos + '" data-t="' + esc(p.t) + '">شوف كل المتاجر</button>' : '') +
    '</div></div></li>';
}


// The six shelves. Labels come from the data (shelves.js -> bundle), so a label change
// happens in one place; the fallback only covers an older bundle.
const SHELF_FALLBACK = [{id:'sm',ar:'سوبر ماركت'},{id:'el',ar:'إلكترونيات'},{id:'am',ar:'أمازون'},
  {id:'ph',ar:'صيدلية · شعر وطفل'},{id:'pc',ar:'عناية شخصية'},{id:'fv',ar:'فاكهة وخضار'},{id:'cl',ar:'منظفات'}];
const shelfList = () => (DATA && DATA.shelfList && DATA.shelfList.length) ? DATA.shelfList : SHELF_FALLBACK;
const shelfLabel = (id) => (shelfList().find((x) => x.id === id) || {}).ar || id;

// Counts of price states across the whole file, so "عروض النهاردة" says how much of
// what we show was actually checked today.
function priceStats() {
  if (DATA && DATA.stats) return DATA.stats;
  let n = 0, r = 0, old = 0;
  for (const p of DATA.products) for (const x of p.o) {
    if (x.f === 'n') n++; else if (x.f === 'r') r++; else old++;
  }
  return { n, r, old };
}

// Two stores, real prices, and a gap we can stand behind. The home screen leads with
// the biggest genuine saving of the day, in pounds, and every row's badge is the
// difference of the two numbers printed beside it - so the badge always reconciles.
function cmpPairs() {
  const out = [];
  for (const p of DATA.products) {
    if (!p.o || p.o.length < 2) continue;
    // Grocery first: the home screen is a supermarket screen. A laptop with a 4,000
    // pound gap is real, but it is not what a shopper opens this app for.
    if (!['sm', 'cl', 'pc', 'fv'].includes(p.c)) continue;
    const fresh = p.o.filter((x) => x.f === 'n' || x.f === 'r');
    const byStore = [], seenStore = new Set();
    for (const x of fresh) if (!seenStore.has(x.st)) { seenStore.add(x.st); byStore.push(x); }
    if (byStore.length < 2) continue;
    const best = byStore[0], hi = byStore[byStore.length - 1];
    if (!(best.p > 0) || !(hi.p > best.p)) continue;
    const save = (hi.p - best.p) / hi.p;
    // Same size is the only honest basis for a gap. When both sides carry a unit price
    // and they disagree by more than a quarter, the two offers are not the same thing.
    let unitOk = null;
    if (best.up && hi.up && best.up.value > 0 && hi.up.value > 0) {
      const a = best.up.value, b = hi.up.value;
      unitOk = Math.abs(a - b) / Math.max(a, b) <= 0.25;
    }
    if (unitOk === false) continue;
    // No size to check and real money on the line: not a home-screen headline.
    if (unitOk === null && best.p > 5000) continue;
    // Grocery scale only: a 4,000 pound gap on a washing machine is real, but it is not
    // a supermarket saving and it would own the hero every single day.
    if (Math.round(best.p) > 500) continue;
    if (save < 0.05 || save > 0.35) continue;
    // The saving is the difference between the two numbers the card shows, not between
    // rounded ones: 49.75 against 51.25 is 1.50 kept, and 49.75 against 50.25 is 0.50.
    const lo = best.p, high = hi.p;
    const pounds = Math.round((high - lo) * 100) / 100;   // what the shopper actually keeps
    if (pounds < 0.5) continue;                            // a rounding difference is not a saving
    out.push({ p, best, hi, save, lo, high, pounds, key: norm(p.t).split(' ').slice(0, 3).join(' ') });
  }
  out.sort((a, b) => b.pounds - a.pounds);
  const picked = [], keys = new Set();
  for (const x of out) {
    if (keys.has(x.key)) continue;                  // one row per product family
    keys.add(x.key); picked.push(x);
  }
  return picked;
}

// A product we carry from exactly one store: shown plainly, with no saving badge,
// because there is nothing to compare it to.
function oneStorePick(exclude) {
  for (const p of DATA.products) {
    if (!['sm', 'cl', 'pc', 'fv'].includes(p.c)) continue;
    const fresh = (p.o || []).filter((x) => x.f === 'n' || x.f === 'r');
    if (fresh.length !== 1) continue;
    const o = fresh[0];
    if (!(o.p >= 10 && o.p <= 500)) continue;
    if (exclude.has(norm(p.t).split(' ').slice(0, 3).join(' '))) continue;
    return { p, o };
  }
  return null;
}

const money = (n) => fmt(n) + ' ج.م';

function thumb(p, cls, eager) {
  // A row always has a picture box. If the store's image is missing or fails to load,
  // the box shows the product's first letter on the same tile - a deliberate placeholder,
  // never a broken-image icon.
  const src = p && p.i ? String(p.i) : '';
  const letter = esc(String((p && p.t) || '?').trim().charAt(0));
  return '<div class="' + cls + '"><span class="phL">' + letter + '</span>' +
    (src ? '<img loading="' + (eager ? 'eager' : 'lazy') + '"' + (eager ? ' fetchpriority="high"' : '') + ' decoding="async" src="' + esc(src) + '" alt="" onerror="this.remove()">' : '') +
    '</div>';
}

function cmpRow(x, eager) {
  return '<div class="cmp">' + thumb(x.p, 'cmpImg', eager) +
    '<div class="cmpMain">' +
      '<div class="cmpTitle">' + esc(x.p.t) + '</div>' +
      '<div class="cmpLine"><span class="cmpSt">' + esc(x.best.st) + '</span>' +
        '<b>' + fmt(x.lo) + '</b><i>ج.م</i>' + freshTag(x.best) + '</div>' +
      '<div class="cmpLine dim"><span class="cmpSt">' + esc(x.hi.st) + '</span>' +
        '<s>' + fmt(x.high) + '</s><i>ج.م</i>' + freshTag(x.hi) + '</div>' +
    '</div>' +
    '<div class="cmpBadge"><em>وفر</em><strong>' + fmt(x.pounds) + '</strong><span>ج.م</span></div>' +
  '</div>';
}

function oneRow(o) {
  return '<div class="cmp">' + thumb(o.p, 'cmpImg') + '<div class="cmpMain">' +
    '<div class="cmpTitle">' + esc(o.p.t) + '</div>' +
    '<div class="cmpLine"><span class="cmpSt">' + esc(o.o.st) + '</span>' +
      '<b>' + fmt(Math.round(o.o.p)) + '</b><i>ج.م</i>' + freshTag(o.o) + '</div>' +
    '<div class="cmpLine"><span class="oneSt">متجر واحد بس</span></div>' +
  '</div></div>';
}

function heroCard(x) {
  return '<div class="hero">' +
    thumb(x.p, 'heroImg', true) +
    '<div class="heroBody">' +
    '<div class="heroKicker">أكبر توفير النهارده</div>' +
    '<div class="heroTitle">' + esc(x.p.t) + '</div>' +
    '<div class="heroPrice"><b>' + fmt(x.lo) + '</b><i>ج.م</i></div>' +
    '<div class="heroSave"><em>وفر</em><strong>' + fmt(x.pounds) + '</strong> ج.م</div>' +
    // The cheapest store carries its price here as well: without it the saving badge
    // above (115) sat right next to the store name and read as that store's price
    // (owner, 2026-12-17).
    '<div class="heroStore"><span class="tag">الأرخص</span>' + esc(x.best.st) +
      ' <b class="heroStPrice">' + fmt(x.lo) + '</b> ج.م ' + freshTag(x.best) + '</div>' +
    '<div class="heroOther">' + esc(x.hi.st) + ' <s>' + fmt(x.high) + '</s> ج.م ' + freshTag(x.hi) + '</div>' +
    '</div></div>';
}

// The home screen shows three shelves, not six: منظفات and عناية شخصية are folded
// into سوبر ماركت (a shopper looking for soap does not care which of the two we filed
// it under) and فاكهة وخضار is hidden until it actually carries stock.
const HOME_SHELVES = [
  { id: 'sm', label: 'سوبر ماركت', ids: ['sm', 'cl', 'pc'] },
  { id: 'el', label: 'إلكترونيات', ids: ['el'] },
  { id: 'ph', label: 'صيدلية · شعر وطفل', ids: ['ph'] },
  // Amazon's own shelf (owner's decision 2026-12-22): a marketplace, kept out of the
  // shelves above so its catalogue never inflates the grocery and electronics counts.
  { id: 'am', label: 'أمازون', ids: ['am'] },
];

function shelfCounts() {
  const counts = DATA.shelves || {};
  return HOME_SHELVES.map((sh) => ({
    id: sh.id, label: sh.label,
    n: sh.ids.reduce((a, id) => a + (counts[id] || 0), 0),
  })).filter((x) => x.n > 0);
}

// ---- chain flyer deals ---------------------------------------------------
// Snapflyer publishes chain flyers as public pages. Each offer here is a CHAIN flyer
// price with its own validity window — never a branch price. The four chains whose
// Mansoura branch is confirmed carry a small tag; the rest are shown without it.
const FLYER_MANSOURA = new Set(['زهران ماركت', 'مترو ماركت', 'أولاد رجب', 'كارفور']);
let FLYERS = null;

async function loadFlyers() {
  try {
    const r = await fetch('flyer-deals-min.json', {cache: 'no-store'});
    if (!r.ok) return;
    FLYERS = await r.json();
    renderFlyers();
  } catch (e) { /* a missing flyer file must never break the app */ }
}

function flyerCard(o) {
  const store = esc(o.st || '');
  const mansoura = FLYER_MANSOURA.has(o.st) ? ' <span class="fTag">فرع المنصورة</span>' : '';
  const old = o.o && o.o > o.p ? '<s>' + fmt(o.o) + '</s> ' : '';
  const valid = o.vu ? 'صالح حتى ' + esc(o.vu.slice(8, 10) + '/' + o.vu.slice(5, 7)) : 'تاريخ الصلاحية مش معروف';
  // The tile is always there: the flyer's own snippet when it has one, and the product's
  // first letter when it does not — the same rule the search rows follow, so a card never
  // shows an empty gap where a picture should be.
  // No flyer picture on the card: the snippet is cropped from the flyer page and can
  // print a different number than the one we store (a pack price beside a per-piece
  // price, for example). A picture that contradicts the price is worse than no picture,
  // so the tile shows the product's first letter instead.
  const img = '';
  const tile = '<div class="fImg"><span class="fPh">' + esc(String(o.t || '?').trim().charAt(0)) + '</span>' + img + '</div>';
  return '<li class="fCard">' + tile + '<div class="fBody"><div class="fTop"><span class="fName">' + esc(o.t) + '</span>' +
    (o.u ? '<span class="fUnit">' + esc(o.u) + '</span>' : '') + '</div>' +
    '<div class="fPrice">' + old + '<b>' + fmt(o.p) + ' ج</b></div>' +
    '<div class="fMeta"><span class="fStore">' + store + '</span>' + mansoura + '</div>' +
    '<div class="fValid">سعر فلاير السلسلة · ' + valid + '</div></div></li>';
}

function renderFlyers() {
  if (!FLYERS || !FLYERS.offers || !FLYERS.offers.length) return;
  // The block creates its own container, so the page markup does not have to change.
  let box = $('flyerBlock');
  if (!box) {
    box = document.createElement('div');
    box.id = 'flyerBlock';
    const home = $('v-home');
    if (!home) return;
    home.appendChild(box);
  }
  const rows = FLYERS.offers.slice(0, 12);
  box.innerHTML = '<div class="fHead">عروض الفلاير</div>' +
    '<div class="fNote">أسعار فلاير السلسلة، مش سعر فرع. اتأكد من الصلاحية قبل ما تعتمد عليها.</div>' +
    '<ul class="fList">' + rows.map(flyerCard).join('') + '</ul>';
}

// ---- official ceilings and one shop's Telegram prices ---------------------
// Two sources that are not store catalogue prices and must never be read as one:
//   vegmax  — the Dakahlia supply directorate's daily ceiling, published through the
//             press. It is a GUIDANCE MAXIMUM, and it does not appear every day.
//   farmbox — Farmbox Mansoura's own Telegram posts, each row dated by its post.
// Both carry their own date on screen, so an old list can never pass for today's.
let TEXTSRC = null;

async function loadTextSources() {
  try {
    const r = await fetch('text-sources.json', {cache: 'no-store'});
    if (!r.ok) return;
    TEXTSRC = await r.json();
    renderTextSources();
  } catch (e) { /* isolated: a missing file changes nothing else */ }
}

function srcDate(d) { return d ? d.slice(8, 10) + '/' + d.slice(5, 7) : 'تاريخ مش معروف'; }

function renderTextSources() {
  if (!TEXTSRC || !TEXTSRC.sources) return;
  let box = $('textSources');
  if (!box) {
    box = document.createElement('div');
    box.id = 'textSources';
    const home = $('v-home');
    if (!home) return;
    home.appendChild(box);
  }
  const parts = [];
  const v = TEXTSRC.sources.vegmax;
  if (v && v.items && v.items.length) {
    const rows = v.items.slice(0, 14).map((x) =>
      '<li class="tRow"><span class="tName">' + esc(x.name) + '</span><span class="tVal">' +
      // In RTL a "22–28" range renders as 28–22. Spelled out, the order can never flip.
      (x.min === x.max ? fmt(x.min) : 'من ' + fmt(x.min) + ' إلى ' + fmt(x.max)) + ' ج/' + esc(x.unit || 'كجم') + '</span></li>').join('');
    parts.push('<div class="tBlock"><div class="tHead">أسعار الخضروات الرسمية — الدقهلية</div>' +
      '<div class="tNote">حد أقصى استرشادي من مديرية التموين، مش سعر متجر. المنشور بتاريخ ' + srcDate(v.date) + '.</div>' +
      '<ul class="tList">' + rows + '</ul></div>');
  }
  const f = TEXTSRC.sources.farmbox;
  if (f && f.items && f.items.length) {
    const rows = f.items.slice(-12).reverse().map((x) =>
      '<li class="tRow"><span class="tName">' + esc(x.name) + '</span><span class="tVal">' + fmt(x.price) + ' ج</span></li>').join('');
    parts.push('<div class="tBlock"><div class="tHead">فارم بوكس المنصورة (تليجرام)</div>' +
      '<div class="tNote">سعر منشور على قناة المتجر بتاريخ ' + srcDate(f.latest) + ' — مش سعر فرع متأكد.</div>' +
      '<ul class="tList">' + rows + '</ul></div>');
  }
  box.innerHTML = parts.join('');
}

// ---- What got cheaper since the last measurement ------------------------
// "نزل السعر" is not "أرخص سعر" (owner, 2026-12-17). This section lists only the
// offers that are lower than the price we measured for the same item at the same
// store last time, with the difference in pounds and the date we confirmed it.
// drops.json is built from the whole catalogue at data time, so the first screen
// downloads one small file and never the full prices.json.
let DROPS = null, DROPS_TRIED = false, DROPS_SHOW = 8;

function dropsRow(x) {
  const store = STORE_AR[x.st] || x.st;
  const d = Math.round(Number(x.d) * 100) / 100;
  const diff = (d % 1 === 0 ? fmt(d) : d.toFixed(2)) + ' ج.م';
  return '<div class="dropRow">' +
    '<div class="dropTop"><b>' + esc(x.t) + '</b><span class="dropBadge">−' + diff + '</span></div>' +
    '<div class="dropMeta">' + esc(store) + ' · كان ' + fmt(x.pp) + ' ج.م · آخر تأكيد ' + dateAr(x.seen) + '</div>' +
    '</div>';
}

async function renderDrops() {
  const box = $('dropsBox'), sec = $('dropsSec');
  if (!box || !sec) return;
  if (!DROPS_TRIED) {
    DROPS_TRIED = true;
    try {
      const r = await fetch('drops.json', { cache: 'no-store' });
      if (r.ok) DROPS = await r.json();
    } catch (e) { DROPS = null; }
  }
  // A section with nothing in it is worse than no section, but a shopper who was
  // told there are deals deserves to hear it in words when there are none today.
  if (!DROPS) { sec.classList.add('hidden'); return; }
  const sub = $('dropsSub');
  // One sentence that says what the number is and when it was measured. The old line put
  // a missing date in brackets and then repeated itself ("(مش معروف) · وآخر تاريخ...").
  if (sub) sub.textContent = DROPS.baseline
    ? 'الفرق بالجنيه عن آخر قياس يوم ' + dateAr(DROPS.baseline)
    : 'الفرق بالجنيه عن آخر قياس عندنا';
  const items = (DROPS.items || []).filter((x) => x && x.seen && Number(x.d) > 0 && Number(x.p) > 0);
  sec.classList.remove('hidden');
  if (!items.length) { box.innerHTML = '<div class="empty">مفيش عروض جديدة من آخر قياس.</div>'; return; }
  box.innerHTML = items.slice(0, DROPS_SHOW).map(dropsRow).join('') +
    (items.length > DROPS_SHOW
      ? '<button class="more" id="dropsMore">شوف الباقي (' + fmt(items.length - DROPS_SHOW) + ')</button>'
      : '');
  const more = $('dropsMore');
  if (more) more.addEventListener('click', () => { DROPS_SHOW = items.length; renderDrops(); });
}

function renderHome() {
  if (!DATA) return;
  const s = priceStats();
  $('freshChips').innerHTML =
    // Only two counters reach the shopper. The third one (prices that need a review) is
    // our internal bookkeeping: it told the user two thirds of the catalogue was
    // untrustworthy, which is our problem to fix, not theirs (owner, 2026-12-17). Each
    // price already carries its own date when it is old.
    '<div class="chip"><b>' + fmt(s.n) + '</b><span>سعر اتأكد النهاردة</span></div>' +
    '<div class="chip"><b>' + fmt(s.r) + '</b><span>اتأكد قبل كده</span></div>';

  const shown = shelfCounts();
  $('shelfChips').innerHTML = shown.length
    ? shown.map((x) => '<div class="pill" data-shelf="' + x.id + '"><b>' + fmt(x.n) + '</b><span>' + esc(x.label) + '</span></div>').join('')
    : '<div class="empty">الأقسام لسه بتتجهز.</div>';

  const pairs = cmpPairs();
  // The hero is a promise that the price is good today, so it is picked from prices we
  // confirmed today whenever there is one. Older-but-recent is the fallback, and its age
  // is printed rather than hidden.
  const todays = pairs.filter((x) => x.best.f === 'n');
  const hero = (todays.length ? todays : pairs)[0] || null;
  const rest = pairs.filter((x) => x !== hero);
  $('heroBox').innerHTML = hero ? heroCard(hero) : '';
  HOME_ROWS = rest;
  HOME_SHOWN = 0;
  $('cheapList').innerHTML = '';
  const one = oneStorePick(new Set(pairs.map((x) => x.key)));
  HOME_ONE = one;
  appendRows(HOME_PAGE);
  renderFlyers();
  renderTextSources();
  renderDrops();
}

// A shop does not run out of shelf after six items. Rows arrive a page at a time as the
// shopper scrolls; the whole comparison set is already in memory, so this is rendering
// cost only, never another download.
let HOME_ROWS = [], HOME_SHOWN = 0, HOME_ONE = null;
const HOME_PAGE = 14;

function appendRows(n) {
  const ul = $('cheapList');
  if (!ul) return;
  const next = HOME_ROWS.slice(HOME_SHOWN, HOME_SHOWN + n);
  HOME_SHOWN += next.length;
  // The first screen's pictures load at once; everything below waits until it is near.
  // A row that shows a letter tile while its photo is still on the way reads as missing.
  const html = next.map((x, i) => cmpRow(x, HOME_SHOWN + i < HOME_PAGE)).join('');
  ul.insertAdjacentHTML('beforeend', html);
  if (HOME_SHOWN >= HOME_ROWS.length && HOME_ONE) {
    ul.insertAdjacentHTML('beforeend', oneRow(HOME_ONE));
    HOME_ONE = null;
  }
  const more = HOME_SHOWN < HOME_ROWS.length;
  let sentinel = document.getElementById('listMore');
  if (more) {
    if (!sentinel) {
      sentinel = document.createElement('div');
      sentinel.id = 'listMore';
      sentinel.className = 'more';
      sentinel.textContent = 'بحمّل المزيد…';
      ul.appendChild(sentinel);
    }
  } else if (sentinel) sentinel.remove();
  if (!ul.children.length) ul.innerHTML = '<div class="empty">مفيش مقارنات مضمونة النهاردة.</div>';
}

window.addEventListener('scroll', () => {
  if (VIEW !== 'home') return;
  if (HOME_SHOWN >= HOME_ROWS.length) return;
  const nearBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 600;
  if (nearBottom) appendRows(HOME_PAGE);
}, {passive: true});

function go(v) {
  VIEW = v;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === VIEW));
  ['home', 'search', 'saved', 'notes'].forEach((x) => $('v-' + x).classList.toggle('hidden', x !== VIEW));
  render();
}


// ---- Search -------------------------------------------------------------
// The same product is written in Arabic at one store and in Latin at the next
// ("زيت عباد الشمس" at a supermarket, "Sunflower Oil" at the same chain's other
// listing), so a query is tried in both scripts. Nothing here is fuzzy: every word
// of a form must be present, in any order. A wrong match is worse than no match.
const BILINGUAL = [
  ['زيت','oil'], ['عباد الشمس','sunflower'], ['سمن','ghee'], ['لبن','milk'], ['حليب','milk'],
  ['جبنه','cheese'], ['جبن','cheese'], ['زبادي','yogurt'], ['رز','rice'], ['مكرونه','pasta'],
  ['سكر','sugar'], ['دقيق','flour'], ['ارز','rice'], ['ملح','salt'], ['عيش','bread'],
  ['خبز','bread'], ['زبد','butter'], ['زبده','butter'], ['قشطه','cream'], ['عدس','lentils'],
  ['فول','beans'], ['صلصه','sauce'], ['خل','vinegar'], ['ميه','water'], ['دجاج','chicken'],
  ['شعريه','pasta'], ['بسله','peas'], ['لوبيا','beans'], ['شاي','tea'], ['قهوه','coffee'], ['مياه','water'],
  ['عصير','juice'], ['شيبسي','chips'], ['بسكويت','biscuit'], ['شوكولاته','chocolate'],
  ['صابون','soap'], ['شامبو','shampoo'], ['مناديل','tissue'], ['مسحوق','detergent'],
  ['بيض','eggs'], ['فراخ','chicken'], ['لحمه','meat'], ['سمك','fish'], ['بطاطس','potato'],
  ['طماطم','tomato'], ['بصل','onion'], ['تفاح','apple'], ['موز','banana'], ['برتقان','orange'],
  ['فراوله','strawberry'], ['حفاضات','diapers'], ['عسل','honey'], ['تونة','tuna'],
  ['مربى','jam'], ['نسكافيه','nescafe'], ['مكواه','iron'], ['فرن','oven'],
  ['تلاجه','refrigerator'], ['غساله','washing machine'], ['مروحه','fan'], ['خلاط','blender'],
  ['كاتيل','kettle'], ['تلفزيون','tv'], ['شاشه','screen'], ['لابتوب','laptop'],
  ['موبايل','mobile'], ['سماعه','headphone'], ['شاحن','charger'], ['كابل','cable'],
  ['باور بانك','power bank'], ['ماوس','mouse'], ['كيبورد','keyboard'], ['طابعه','printer'],
  ['راوتر','router'], ['كاميرا','camera'], ['ميكروويف','microwave'], ['قلايه','fryer'],
  ['دفايه','heater'], ['مكنسه','vacuum'], ['كريستال','crystal'], ['عافيه','afia'],
  ['جهينه','juhayna'], ['دومتي','domty'], ['بيتي','beyti'], ['نستله','nestle'],
  ['ليبتون','lipton'], ['بيبسي','pepsi'], ['كوكاكولا','coca cola'], ['شيبسي','chipsy'],
  ['ليز','lays'], ['دوريتوس','doritos'], ['كادبوري','cadbury'], ['جالاكسي','galaxy'],
  ['اولكر','ulker'], ['هاينز','heinz'], ['بريل','persil'], ['برسيل','persil'], ['اريال','ariel'],
  ['سيريلاك','cerelac'], ['مفروم','minced'], ['لحم','meat'],
  ['كلوروكس','clorox'], ['سيلك','silk'], ['هيرو','hero'], ['فاين','fine'], ['المراعي','almarai'],
];
// The table is written by hand, so an entry like تونة carries a ة that the normalizer
// turns into ه, and a query typed the same way normalizes to تونه and then matches
// nothing. Normalize every entry once instead of trusting each line to be written in
// normalized form.
const BILINGUAL_PAIRS = BILINGUAL.map(([ar, en]) => [norm(ar), en]);

// Every form of the query worth trying: as typed, plus each known term swapped into
// the other script. Capped, because a long query should not explode into dozens.
function searchForms(qn) {
  const forms = new Set([qn]);
  for (const [ar, en] of BILINGUAL_PAIRS) {
    for (const f of [...forms]) {
      if (f.includes(ar)) forms.add(f.split(ar).join(' ' + en + ' '));
      if (f.includes(en)) forms.add(f.split(en).join(' ' + ar + ' '));
    }
    if (forms.size >= 8) break;
  }
  return [...forms].map((f) => f.split(' ').filter(Boolean)).filter((t) => t.length);
}
const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function tokenHit(pn, t) {
  if (/^[0-9]+$/.test(t)) return new RegExp('(?:^|[^0-9])' + t + '(?![0-9])').test(pn);
  // Three letters or fewer must be a whole word: "أرز" must not match "أرزوم", and
  // "زيت" must not match "زيتون". Longer words may sit inside a longer word.
  if (t.length <= 3) return tokenWord(pn, t);
  return pn.includes(t);
}
function tokenWord(pn, t) {
  return new RegExp('(?:^|[^\\p{L}\\p{N}])' + escRe(t) + '(?![\\p{L}\\p{N}])', 'u').test(pn);
}
function matchForm(pn, forms) {
  for (const f of forms) if (f.every((t) => tokenHit(pn, t))) return f;
  return null;
}
// 3 the whole phrase as typed, 2 every word present as a word, 1 every word present
// inside a longer word, 0 not a match. Ranking puts the exact ones first.
// A shopper types the plural («شامبوهات») while the titles carry the singular («شامبو»).
// Strip the plural ending and try once, but only after the exact query returned nothing,
// so a query that already works never changes, and only when the stem is still a word.
// هات as well as ات: the plural of شامبو is شامبوهات, and stripping only ات leaves
// شامبوه, which matches nothing.
const PLURAL_END = /(هات|ات|ون|ين)$/;
function singularForm(qn) {
  const parts = qn.split(' ').filter(Boolean).map((t) => {
    const m = t.match(PLURAL_END);
    if (!m) return t;
    const stem = t.slice(0, -m[1].length);
    return stem.length >= 3 ? stem : t;
  });
  return parts.join(' ');
}
function phraseHit(pn, qn) {
  return new RegExp('(?:^|[^\\p{L}\\p{N}])' + escRe(qn) + '(?![\\p{L}\\p{N}])', 'u').test(pn);
}
// ---- Ranking -------------------------------------------------------------
// A match is not a ranking. «أرز» is a whole word inside «حلة أرز كهربائي» (a rice
// cooker) and inside "Marvel Golden Long Grain Rice"; the shopper means the grain.
// Three signals decide the order, all read from the title itself, none of them fuzzy:
//   - which form matched: the words as typed, or the other script's word,
//   - where it sits: a translated word only counts as a full match when it heads the
//     title (only size words follow it), because "Rice Cakes" is not rice,
//   - whether the title names a device or a prepared food the query did not ask for.
// Matching stays exactly as strict as before; only the order changes.
const DEVICE = new Set(['حله','قدر','طنجره','مكنه','ماكينه','اله','جهاز','خلاط','مفرمه','محضر','وعاء','صينيه','طقم','مضرب','عصاره','مطحنه','ميزان','توستر','غلايه','كاتيل','ميكروويف','فرن','سخان','محمصه','ثلاجه','فريزر','غساله','مكواه','مروحه','تكييف','براده','سكينه','شوايه','قلايه','بوتاجاز','بوتجاز','مبرد','فلتر','منقي','فلتره','موتور','شفاط','شنطه',
  'cooker','machine','maker','blender','kettle','oven','fryer','pot','pan','steamer','microwave','dispenser','heater','fan','iron','washing','refrigerator','fridge','freezer','vacuum','mixer','grinder','scale','toaster','juicer','dishwasher','airfryer','cooler','filter']);
const DERIVED = new Set(['chips','chipsy','crisps','cake','cakes','pudding','toast','cracker','crackers','biscuit','biscuits','cookie','cookies','wafer','juice','drink','syrup','soup','noodle','noodles','popcorn','cereal','candy','gum','sauce','paste','powder','mix','flavor','flavour','flavored','flavoured',
  'شيبسي','شيبس','كيك','كيكه','بودنج','توست','بسكويت','بسكوت','كوكيز','ويفر','عصير','مشروب','شربات','سوب','نودلز','فشار','كورنفليكس','حلوي','بونبون','علكه','صوص','معجون','بودره','خلطه','نكهه','بطعم']);
const isSizeTok = (t) => /^\d/.test(t) || /^(كجم|كيلو|كغ|جم|جرام|غم|لتر|مل|كيس|قطعه|حبه|عبوه|رول|pcs|pc|pack|kg|ml|l|g)$/i.test(t);

// Where the matched form sits, and whether it heads the title.
function positionOf(pn, form) {
  const toks = pn.split(' ').filter(Boolean);
  const padded = ' ' + toks.join(' ') + ' ';
  const at = padded.indexOf(' ' + form.join(' ') + ' ');
  if (at < 0) {
    let best = 99;
    for (const t of form) { const i = toks.findIndex((x) => x.includes(t)); if (i >= 0 && i < best) best = i; }
    return best === 99 ? null : { idx: best, head: false, ratio: 1 };
  }
  const idx = padded.slice(0, at).trim().split(' ').filter(Boolean).length;
  const after = toks.slice(idx + form.length);
  return { idx, head: after.every((t) => isSizeTok(t) || t === '-' || t === '|'), ratio: toks.length ? idx / toks.length : 1 };
}
function wordPhrase(pn, phrase) {
  return new RegExp('(?:^|[^\\p{L}\\p{N}])' + escRe(phrase) + '(?![\\p{L}\\p{N}])', 'u').test(pn);
}
function scoreOf(pn, forms, typed) {
  const typedPhrase = typed.join(' ');
  if (wordPhrase(pn, typedPhrase)) return { base: 3, form: typed };
  for (const f of forms) {
    if (f.join(' ') === typedPhrase) continue;
    if (wordPhrase(pn, f.join(' '))) {
      const pos = positionOf(pn, f);
      return { base: pos && pos.head ? 3 : 2, form: f };
    }
  }
  for (const f of forms) if (f.every((t) => tokenHit(pn, t))) return { base: 2, form: f };
  for (const f of forms) if (f.every((t) => pn.includes(t))) return { base: 1, form: f };
  return null;
}
function relevanceOf(pn, forms, typed) {
  const m = scoreOf(pn, forms, typed);
  if (!m) return null;
  const pos = positionOf(pn, m.form) || { idx: 99, head: false, ratio: 1 };
  const toks = pn.split(' ');
  const dev = toks.some((t) => DEVICE.has(t) && !m.form.includes(t));
  const derived = toks.some((t) => DERIVED.has(t) && !m.form.includes(t));
  return m.base * 100 + (pos.head ? 60 : 0) - (dev ? 250 : 0) - (derived ? 150 : 0) - Math.round(pos.ratio * 30);
}
// Two results that are equally relevant: the one that is cheaper per kilo or litre wins,
// but only against an offer measured the same way. Never a guess across units.
function unitCmp(a, b) {
  const A = a.p._u, B = b.p._u;
  if (A && B && A.per === B.per) return A.value - B.value;
  if (A && !B) return -1;
  if (!A && B) return 1;
  return 0;
}

// Two rows that are the same thing to a shopper: same cheapest offer (store + price) and
// the same size. The catalog can hold the same product under three titles from one store
// (a duplicate feed row), and thirty cards of "Persil 3.25kg at 270 from seoudi" reads as
// a broken search. One card stands for the group and says how many rows it covers.
// One size, written three ways: "3.25 kg", "3.25 كجم" and "3250 g" are the same amount.
// Without this, two rows of the same product look different and both stay on screen.
function sizeSig(p) {
  let qty = null, base = null;
  if (p && p.s && p.s.qty > 0) { qty = p.s.qty; base = p.s.base; }
  else {
    const t = norm(p && p.t);
    // No \\b here: JavaScript word boundaries are ASCII, so an Arabic unit after a digit
    // never matches one. A negative lookahead does the job for both scripts.
    const m = t.match(/(\d+(?:\.\d+)?)\s*(كجم|كيلو|كغ|جرام|جم|غم|لترات|لتر|مل|liter|litre|kg|ml|g|l)(?![a-z\u0621-\u064A])/);
    if (m) {
      const n = parseFloat(m[1]);
      const u = m[2];
      if (/^(كجم|كيلو|كغ|kg)$/.test(u)) { qty = n * 1000; base = 'g'; }
      else if (/^(جم|جرام|غم|g)$/.test(u)) { qty = n; base = 'g'; }
      else if (/^(لتر|لترات|l|liter|litre)$/.test(u)) { qty = n * 1000; base = 'ml'; }
      else if (/^(مل|ml)$/.test(u)) { qty = n; base = 'ml'; }
    }
  }
  if (qty == null) return '';
  // 3.249999 must not become a different size from 3.25
  return Math.round(qty) + (base || '');
}

function collapseDuplicates(rows) {
 // One card = one product, not one offer: every store's price for the same product
 // lands on one card, cheapest first. Store and price are never part of the key.
 // Records merge when the normalized size matches AND the names are the same product
 // (same colour/scent words, strong word overlap). When in doubt, keep them apart:
 // a wrong merge hides a real product, which is worse than two cards.
 const VARIANTS = new Set(['black','white','color','colour','rose','dark','blue','green','lemon',
 'lavender','original','sensitive','fresh','mint','peach','apple','jasmine','vanilla','gold','silver',
 'red','pink','yellow','اسود','ابيض','ملون','ورد','غامق','ازرق','اخضر','اصفر','احمر','ليمون','لافندر','ياسمين']);
 const words = (s) => new Set(norm(s).replace(/[^\w\u0621-\u064A.]+/g, ' ').split(' ').filter((w) => w.length > 1));
 const variants = (set) => { const v = []; for (const w of set) if (VARIANTS.has(w)) v.push(w); return v.sort().join(','); };
 const overlap = (a, b) => { let n = 0; for (const w of a) if (b.has(w)) n++; return n / Math.max(1, Math.min(a.size, b.size)); };
 const out = [];
 const buckets = new Map();
 for (const x of rows) {
 const sz = sizeSig(x.p) || norm(x.p.t);
 const w = words(x.p.t);
 const v = variants(w);
 const bucket = buckets.get(sz);
 let hit = null;
 if (bucket) for (const cand of bucket) { if (cand.v === v && overlap(cand.w, w) >= 0.85) { hit = cand; break; } }
 if (!hit) {
 const row = { p: Object.assign({}, x.p, { o: (x.p.o || []).slice() }), also: 0, w, v };
 if (bucket) bucket.push(row); else buckets.set(sz, [row]);
 out.push(row);
 continue;
 }
 const have = new Set(hit.p.o.map((o) => o.st + '|' + Math.round(o.p) + '|' + (o.u || '')));
 for (const o of x.p.o || []) {
 const k = o.st + '|' + Math.round(o.p) + '|' + (o.u || '');
 if (have.has(k)) continue;
 have.add(k);
 hit.p.o.push(o);
 }
 hit.also = (hit.also || 0) + 1;
 }
 for (const row of out) row.p.o.sort((a, b) => (a.p - b.p) || String(a.st).localeCompare(String(b.st)));
 return out;
}

function render() {
  if (!DATA) return;
  paintStoreStatus();
  if (VIEW === 'home') { renderHome(); return; }
  if (VIEW === 'search') {
    const qn = norm($('q').value);
    // A new query must not be filtered against the previous query's matches: POOL holds
    // only what the last search found, so it is dropped here and the index answers the
    // new query (all.json and the shards are already in memory, so this costs nothing).
    if (qn !== LAST_QUERY) { LAST_QUERY = qn; SHOW_LIMIT = 30; POOL = null; POOL_TOTAL = 0; }
    const ul = $('results');
    // A search is never answered from the home pool. home.json carries about a thousand
    // products for the first screen; searching it found 198 matches for «زيت» where the
    // catalogue has 2,278, and a shopper who searches on the first launch and sees almost
    // nothing closes the app (measured 2026-12-22). Until the index has answered, the
    // screen says it is looking; a wrong count is worse than a wait.
    if (PARTIAL && !POOL) {
      ul.innerHTML = '';
      $('count').textContent = 'بندوّر…';
      if (qn.length >= 2) {
        // The index answers from all.json and a shard: a couple of megabytes, not 39.
        loadSearchPool(qn).then(render).catch(() => { ensureFull().then(() => { POOL = DATA.products; render(); }); });
      } else if (FILTER) {
        // Opening a shelf still needs the whole catalogue: it has no query to ask the index.
        $('count').textContent = 'بنحمّل كل الأسعار عشان القسم…';
        ensureFull().then(render);
      } else {
        $('count').textContent = '';
      }
      return;
    }
    if (qn.length < 2 && !FILTER) {
      ul.innerHTML = '';
      // Nothing typed is not a failure; spaces only is someone who typed and hit space.
      $('count').textContent = $('q').value.trim() ? 'اكتب اسم المنتج اللي بتدور عليه' : '';
      return;
    }
    const FILTER_IDS = { sm: ['sm', 'cl', 'pc'] };   // merged shelves filter as one
    const ids = FILTER ? (FILTER_IDS[FILTER] || [FILTER]) : null;
    const pool = ids ? DATA.products.filter((p) => ids.includes(p.c)) : (POOL || DATA.products);
    const byCheap = (a, b) => (b.o.length - a.o.length) || ((a.o[0] ? a.o[0].p : 0) - (b.o[0] ? b.o[0].p : 0));
    let list = [], total = 0, msg = '';
    if (qn.length >= 2) {
      const typed = qn.split(' ').filter(Boolean);
      const forms = searchForms(qn);
      const all = [];
      for (const p of pool) {
        const rel = relevanceOf(p._n, forms, typed);
        if (rel !== null) all.push({ p, rel });
      }
      all.sort((a, b) => (b.rel - a.rel) || unitCmp(a, b) || byCheap(a.p, b.p));
      const collapsed = collapseDuplicates(all).filter((x) => !(x.p.o || []).every((o) => o.out));
      // The index matched POOL_TOTAL names; only its top 200 rows are downloaded, so the
      // count the shopper sees is what matched in the catalogue, not what fits in the
      // download. Reporting the download size made «زيت» read 198 where 2,278 matched.
      total = Math.max(collapsed.length, POOL && POOL_TOTAL ? POOL_TOTAL : 0);
      list = collapsed.slice(0, SHOW_LIMIT).map((x) => { x.p._also = x.also; return x.p; });
      // Results are on screen: the "getting ready" banner has done its job and must not
      // sit on top of them.
      setState('');
      if (total) msg = 'لقينا ' + fmt(total) + ' منتج' + (total > list.length ? ' · بنعرض ' + fmt(list.length) : '');
      else {
        // Nothing carries every word. Before giving up, try the singular of a plural query.
        const sing = singularForm(qn);
        if (sing !== qn) {
          const sforms = searchForms(sing);
          const styped = sing.split(' ').filter(Boolean);
          const hits = [];
          for (const p of pool) {
            const rel = relevanceOf(p._n, sforms, styped);
            if (rel !== null) hits.push({ p, rel });
          }
          hits.sort((a, b) => (b.rel - a.rel) || unitCmp(a, b) || byCheap(a.p, b.p));
          if (hits.length) {
            total = hits.length;
            list = hits.slice(0, SHOW_LIMIT).map((x) => x.p);
            msg = '<div class="filterline">مفيش نتايج لكلمة «' + esc(qn) + '». دي نتايج «' + esc(sing) + '»:</div>';
          }
        }
      }
      if (!total) {
        // Still nothing: show what the strongest single word finds, so the answer is
        // "we do not have it", not a dead end.
        const toks = qn.split(' ').filter(Boolean).sort((a, b) => b.length - a.length);
        const near = pool.filter((p) => matchForm(p._n, searchForms(toks[0]))).sort(byCheap).slice(0, 12);
        if (near.length) {
          list = near;
          msg = '<div class="filterline">مفيش نتايج للجملة كلها. دي نتايج فيها «' + esc(toks[0]) + '»:</div>';
        } else if (!total) msg = 'مفيش نتايج للكلمة دي';
      }
    } else {
      list = pool.slice().sort(byCheap).slice(0, 30);
    }
    // A shopper does not stop at thirty. The rest of the list is already in memory, so
    // "show more" is rendering cost only — never another download.
    // "More" only ever reveals rows that are already downloaded: the index fetches the
    // top 200 matches, so the button must stop there instead of promising more.
    const loaded = Math.min(SHOW_LIMIT, (typeof collapsed !== 'undefined' && collapsed ? collapsed.length : total));
    const moreBtn = loaded > list.length ? ' <button data-more="1">اعرض ' + Math.min(SHOW_STEP, loaded - list.length) + ' كمان</button>' : '';
    $('count').innerHTML = (FILTER ? '<div class="filterline">' + esc((HOME_SHELVES.find((h) => h.id === FILTER) || {}).label || shelfLabel(FILTER)) + ' <button data-nofilter="1">شيل الفلتر</button></div>' : '') + msg + moreBtn;
    ul.innerHTML = list.map(productLi).join('');
  }
  if (VIEW === 'saved') {
    const ul = $('savedList');
    ul.innerHTML = saved.length
      ? saved.map((s) => '<li style="background:#fff;border-radius:12px;padding:10px 12px;margin-bottom:8px"><div class="pt">' + esc(s.t) + '</div><div class="sz">أرخص: ' + fmt(s.best) + ' ج عند ' + esc(storeAr(s.store || '')) + '</div><div class="row"><button data-unsave="' + esc(s.t) + '">شيلها</button></div></li>').join('')
      : '<div class="empty">لسه محفظتش حاجة. دوّر على منتج واضغط «احفظها».</div>';
  }
  if (VIEW === 'notes') {
    $('notesList').innerHTML = notes.length
      ? notes.slice().reverse().map((n) => '<div class="note"><div>' + esc(n.text) + '</div><small>' + new Date(n.ts).toLocaleString('ar-EG') + (n.product ? ' · ' + esc(n.product) : '') + '</small></div>').join('')
      : '<div class="empty">مفيش ملاحظات.</div>';
  }
}

document.addEventListener('click', (e) => {
  // The target of a tap is usually a child (the pill's number or its label, the button's
  // text). Read the data-* attribute from the nearest element that carries one, so a tap
  // anywhere on the control works: the shelf pills only responded on their padding
  // before, which read as "the categories do not open" (found 2026-12-22).
  const t = (e.target && e.target.closest
    ? e.target.closest('[data-shelf],[data-nofilter],[data-more],[data-v],[data-save],[data-unsave],[data-cmp]')
    : null) || e.target;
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
  // Opening search from the bottom bar leaves whatever shelf was open behind: a filter
  // the shopper cannot see is why a search came back almost empty, and why the app fell
  // back to the 39 MB catalogue instead of the index.
  if (t.dataset && t.dataset.v) { if (t.dataset.v === 'search') FILTER = null; go(t.dataset.v); }
  if (t.dataset && t.dataset.shelf) { FILTER = t.dataset.shelf; $('q').value = ''; go('search'); }
  if (t.dataset && t.dataset.nofilter) { FILTER = null; render(); }
  if (t.dataset && t.dataset.more) { SHOW_LIMIT += SHOW_STEP; render(); }
  if (t.id === 'homeSearch' || (t.parentElement && t.parentElement.id === 'homeSearch')) { FILTER = null; go('search'); setTimeout(() => $('q').focus(), 0); }
  if (t.dataset && t.dataset.cmp) {
    // Only this product's shard is fetched, not the catalogue.
    const parts = String(t.dataset.cmp).split(':');
    const shard = parts[0], pos = Number(parts[1]);
    const title = t.dataset.t;
    t.disabled = true; t.textContent = 'بنجيب المقارنة…';
    (async () => {
      try {
        let rows = IDX_SHARDS.get(shard);
        if (!rows) {
          const base = await idxBase();
          const r = await fetch(base + 'd' + shard + '.json');
          if (!r.ok) throw new Error('shard ' + r.status);
          rows = await r.json();
          IDX_SHARDS.set(shard, rows);
        }
        const full = rows[pos];
        if (!full) throw new Error('no row');
        full._n = norm(full.t);
        const at = POOL ? POOL.findIndex((x) => x.t === title) : -1;
        if (at >= 0) { POOL[at] = full; render(); return; }
        throw new Error('gone');
      } catch (err) {
        t.disabled = false; t.textContent = 'شوف كل المتاجر';
        toast('مقدرناش نجيب المقارنة، جرب تاني');
      }
    })();
  }
});

// One download at a time. The first keystroke used to start its own 35 MB fetch, and
// four keystrokes meant four downloads of the same file. Every caller now shares the
// request already in flight.
let FULL_REQUEST = null;
function ensureFull() {
  if (!PARTIAL) return Promise.resolve();
  if (FULL_REQUEST) return FULL_REQUEST;
  setState('بنجهّز البحث. أول مرة بس.', true, false);
  FULL_REQUEST = loadData(false, true)
    .catch(() => { toast('معرفناش نحمّل كل الأسعار، جرب تاني'); FULL_REQUEST = null; })
    .then(() => { setState(''); });
  return FULL_REQUEST;
}
// ---- small index path ----------------------------------------------------
// A search no longer needs the whole catalogue. The data run publishes a small index
// (normalized name + id + size, no prices, no offers) and the product details split by
// shard. We read the index, score the names, then fetch only the shards the matches
// come from. Any failure falls back to the old full download, so search never goes
// empty because the index is missing.
let ASSET_BASE = '', IDX_ALL = null, IDX_SHARDS = new Map(), POOL = null;

async function idxBase() {
 if (ASSET_BASE) return ASSET_BASE;
 const r = await fetch('data.json', {cache: 'no-store'});
 if (!r.ok) throw new Error('data.json ' + r.status);
 const m = await r.json();
 // The index files sit next to prices.json in the same data release, so the base is
 // whatever directory data.json already points at, with the file name cut off.
 const from = m.assetBase || (m.pricesUrl ? m.pricesUrl.replace(/[^/]*$/, '') : '');
 if (!from) throw new Error('no data base');
 ASSET_BASE = from;
 return ASSET_BASE;
}

async function idxAll() {
 if (IDX_ALL) return IDX_ALL;
 const base = await idxBase();
 const r = await fetch(base + 'all.json');
 if (!r.ok) throw new Error('index ' + r.status);
 IDX_ALL = await r.json();
 return IDX_ALL;
}

async function idxDetails(entries) {
 const base = await idxBase();
 const want = new Map();
 for (const e of entries) {
 if (!want.has(e[3])) want.set(e[3], new Set());
 want.get(e[3]).add(e[4]);
 }
 const out = [];
 for (const [num, poss] of want) {
 let rows = IDX_SHARDS.get(num);
 if (!rows) {
 const r = await fetch(base + 'd' + num + '.json');
 if (!r.ok) throw new Error('shard ' + r.status);
 rows = await r.json();
 IDX_SHARDS.set(num, rows);
 }
 for (const pos of poss) if (rows[pos]) out.push(rows[pos]);
 }
 return out;
}

// One index row is enough to draw a card: the cheapest offer travels inside all.json
// (price, store, freshness flag, date, display title), so the first screen never waits
// for a details shard. The shard is fetched only when the shopper asks for the full
// comparison of that product.
function rowToProduct(e) {
  const o = { st: e[6], p: e[5] };
  if (e[7]) o.f = e[7];
  if (e[8]) o.seen = e[8];
  const p = { t: e[9] || e[0], o: [o], _shard: e[3], _pos: e[4] };
  const m = /^([\d.]+)(g|ml)$/.exec(String(e[2] || ''));
  if (m) {
    const q = parseFloat(m[1]);
    if (q > 0) p.s = { qty: q, base: m[2] };
  }
  p._n = e[0];
  return p;
}

async function loadSearchPool(qn) {
 const entries = await idxAll();
 const forms = searchForms(qn);
 const typed = qn.split(' ').filter(Boolean);
 const scored = [];
 for (const e of entries) {
 const rel = relevanceOf(e[0], forms, typed);
 if (rel !== null) scored.push({ e, rel });
 }
 scored.sort((a, b) => b.rel - a.rel);
 POOL_TOTAL = scored.length;
 const top = scored.slice(0, 200).map((x) => x.e);
 // An older index (no price in the row) still works: those rows go through the shards.
 const inline = top.length > 0 && top.every((e) => e.length >= 10 && e[5] > 0);
 const products = inline ? top.map(rowToProduct) : await idxDetails(top);
 for (const p of products) {
 p._n = norm(p.t);
 let best = null;
 for (const o of p.o) {
 if (!o.up || !(o.up.value > 0)) continue;
 if (!best || o.up.value < best.value) best = { value: o.up.value, per: o.up.per };
 }
 p._u = best;
 }
 POOL = products;
}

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
// Come back to where the shopper left off: the same screen, the same query, the same
// scroll position. A price app is used in bursts at the shelf, and losing the search
// means retyping it every time.
function saveResume() {
  try { LS.set('resume', { v: VIEW, q: $('q').value, y: window.scrollY }); } catch {}
}
window.addEventListener('pagehide', saveResume);
window.addEventListener('beforeunload', saveResume);

(function resume() {
  const r = LS.get('resume', null);
  const startV = (initialV && ['home', 'search', 'saved', 'notes'].includes(initialV)) ? initialV : (r && r.v);
  if (startV && ['home', 'search', 'saved', 'notes'].includes(startV)) go(startV);
  if (r && r.q && startV === 'search') {
    $('q').value = r.q;
    render();
  }
  if (r && r.y > 0) setTimeout(() => window.scrollTo(0, r.y), 60);
})();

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
  setState(DATA ? '' : 'بنحمّل الأسعار. أول مرة بس، وبعدها بتتخزن على الموبايل.', true, false);
  try {
    await loadData(false);
    loadFlyers();
    loadTextSources();
    await loadStatus();
    paintStoreStatus();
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
