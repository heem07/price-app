const $ = (id) => document.getElementById(id);
const norm = (s) => (s || '').toLowerCase()
  .replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c))
  .replace(/[ً-ْٰ]/g, '').replace(/[أإآٱ]/g, 'ا')
  .replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();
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

let DATA = null, VIEW = 'home', FILTER = null, PARTIAL = false;
let saved = LS.get('saved', []);      // [{t, best, store}]
let notes = LS.get('notes', []);      // [{ts, text, product}]

// Stores the app compares, with Arabic labels. A store that has no price checked today
// is shown as غير متاح rather than quietly disappearing: a missing price must never read
// as "cheaper elsewhere". 'amazon' is tracked but the catalog has no prices from it.
const STORE_AR = {amazon:'أمازون', elghazawy:'الغزاوي', spinneys:'سبينس', seoudi:'سعودي', hyperone:'هايبر وان',
  kimostore:'كيمو ستور', dream2000:'دريم 2000', compumarts:'كمبيو مارتس', gardenia:'جاردينيا',
  awadserag:'عوض سراج', tradeline:'ترايدلاين', darelcomputer:'دار الكمبيوتر', smartkoshk:'سمارت كوشك',
  zoka:'ذكاء', siam:'سيام', prifix:'بريفيكس'};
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
  const temp = Object.keys(TEMP_OFF)
    .filter((st) => TEMP_OFF[st] && TEMP_OFF[st].length)
    .map((st) => storeAr(st) + ': ' + TEMP_OFF[st].slice(0, 6).join('، ') + (TEMP_OFF[st].length > 6 ? ' وغيرها' : ''));
  if (temp.length) parts.push('غير متاح مؤقتاً (المحل رد خطأ): ' + temp.join(' · '));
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
  const offers = p.o.map((o) =>
    '<div class="offer"><span class="st">' + esc(storeAr(o.st)) + (o.u ? ' <a href="' + esc(o.u) + '" target="_blank" rel="noopener">فتح</a>' : '') + '</span>' +
    '<span><span class="price">' + fmt(o.p) + ' ج</span>' +
    (o.up ? ' <span class="unit">' + o.up.value + ' ج/' + esc(o.up.per) + '</span>' : '') +
    (o.wz ? ' <span class="wz">الدستة ' + fmt(o.wz) + ' ج</span>' : '') +
    (o.out ? ' <span class="ft ft-x">خلص</span>' : '') +
    freshTag(o) +
    (o.fake ? ' <span class="fake">خصم وهمي؟</span>' : '') +
    (o.drop ? ' <span class="drop">نزل</span>' : '') +
    '</span></div>').join('');
  const best = p.o[0];
  const unitLine = p._u ? (sizeTxt(p.s) ? ' · ' : '') + 'الأوفر ' + p._u.value + ' ج/' + p._u.per : '';
  return '<li><div class="pt">' + esc(p.t) + '</div>' +
    (sizeTxt(p.s) || unitLine ? '<div class="sz">' + sizeTxt(p.s) + unitLine + '</div>' : '') +
    (bestFresh ? '' : '<div class="warnline">أرخص سعر هنا لسه متأكدش — راجعه قبل ما تعتمد عليه</div>') +
    offers +
    '<div class="row tight"><button data-save="' + esc(p.t) + '" data-best="' + best.p + '" data-store="' + esc(best.st) + '">' +
    (isSaved ? 'محفوظ ✓' : 'احفظها') + '</button></div></li>';
}


// The six shelves. Labels come from the data (shelves.js -> bundle), so a label change
// happens in one place; the fallback only covers an older bundle.
const SHELF_FALLBACK = [{id:'sm',ar:'سوبر ماركت'},{id:'el',ar:'إلكترونيات'},{id:'ph',ar:'صيدلية · شعر وطفل'},
  {id:'pc',ar:'عناية شخصية'},{id:'fv',ar:'فاكهة وخضار'},{id:'cl',ar:'منظفات'}];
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
    const lo = Math.round(best.p), high = Math.round(hi.p);
    const pounds = high - lo;                       // what the shopper actually keeps
    if (pounds < 1) continue;                       // a rounding difference is not a saving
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
    '<div class="heroStore"><span class="tag">الأرخص</span>' + esc(x.best.st) + ' ' + freshTag(x.best) + '</div>' +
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
];

function shelfCounts() {
  const counts = DATA.shelves || {};
  return HOME_SHELVES.map((sh) => ({
    id: sh.id, label: sh.label,
    n: sh.ids.reduce((a, id) => a + (counts[id] || 0), 0),
  })).filter((x) => x.n > 0);
}

function renderHome() {
  if (!DATA) return;
  const s = priceStats();
  $('freshChips').innerHTML =
    '<div class="chip"><b>' + fmt(s.n) + '</b><span>سعر اتأكد النهاردة</span></div>' +
    '<div class="chip"><b>' + fmt(s.r) + '</b><span>اتأكد قبل كده</span></div>' +
    '<div class="chip"><b>' + fmt(s.old) + '</b><span>محتاج مراجعة</span></div>';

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

function render() {
  if (!DATA) return;
  paintStoreStatus();
  if (VIEW === 'home') { renderHome(); return; }
  if (VIEW === 'search') {
    const qn = norm($('q').value);
    const ul = $('results');
    // Searching or opening a shelf needs the whole catalogue, not the home pool.
    // The download happens once, then PARTIAL is false and this guard stops firing.
    if (PARTIAL && (qn.length >= 2 || FILTER)) {
      ul.innerHTML = '';
      $('count').textContent = 'بنحمّل كل الأسعار عشان البحث…';
      ensureFull().then(render);
      return;
    }
    if (qn.length < 2 && !FILTER) { ul.innerHTML = ''; $('count').textContent = ''; return; }
    const FILTER_IDS = { sm: ['sm', 'cl', 'pc'] };   // merged shelves filter as one
    const ids = FILTER ? (FILTER_IDS[FILTER] || [FILTER]) : null;
    const pool = ids ? DATA.products.filter((p) => ids.includes(p.c)) : DATA.products;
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
      total = all.length;
      list = all.slice(0, 30).map((x) => x.p);
      if (total) msg = total > list.length ? 'لقينا ' + total + ' منتج، بنعرض أول ' + list.length : 'لقينا ' + total + ' منتج';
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
            list = hits.slice(0, 30).map((x) => x.p);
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
    $('count').innerHTML = (FILTER ? '<div class="filterline">' + esc((HOME_SHELVES.find((h) => h.id === FILTER) || {}).label || shelfLabel(FILTER)) + ' <button data-nofilter="1">شيل الفلتر</button></div>' : '') + msg;
    ul.innerHTML = list.map(productLi).join('');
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
  if (t.dataset && t.dataset.v) go(t.dataset.v);
  if (t.dataset && t.dataset.shelf) { FILTER = t.dataset.shelf; $('q').value = ''; go('search'); }
  if (t.dataset && t.dataset.nofilter) { FILTER = null; render(); }
  if (t.id === 'homeSearch' || (t.parentElement && t.parentElement.id === 'homeSearch')) { FILTER = null; go('search'); setTimeout(() => $('q').focus(), 0); }
});

async function ensureFull() {
  if (!PARTIAL) return;
  setState('بنحمّل كل الأسعار عشان البحث. أول مرة بس.', true, false);
const norm = (s) => (s || '').toLowerCase()
  .replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c))
  .replace(/[ً-ْٰ]/g, '').replace(/[أإآٱ]/g, 'ا')
  .replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();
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

let DATA = null, VIEW = 'home', FILTER = null, PARTIAL = false;
let saved = LS.get('saved', []);      // [{t, best, store}]
let notes = LS.get('notes', []);      // [{ts, text, product}]

// Stores the app compares, with Arabic labels. A store that has no price checked today
// is shown as غير متاح rather than quietly disappearing: a missing price must never read
// as "cheaper elsewhere". 'amazon' is tracked but the catalog has no prices from it.
const STORE_AR = {amazon:'أمازون', elghazawy:'الغزاوي', spinneys:'سبينس', seoudi:'سعودي', hyperone:'هايبر وان',
  kimostore:'كيمو ستور', dream2000:'دريم 2000', compumarts:'كمبيو مارتس', gardenia:'جاردينيا',
  awadserag:'عوض سراج', tradeline:'ترايدلاين', darelcomputer:'دار الكمبيوتر', smartkoshk:'سمارت كوشك',
  zoka:'ذكاء', siam:'سيام', prifix:'بريفيكس'};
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
  const temp = Object.keys(TEMP_OFF)
    .filter((st) => TEMP_OFF[st] && TEMP_OFF[st].length)
    .map((st) => storeAr(st) + ': ' + TEMP_OFF[st].slice(0, 6).join('، ') + (TEMP_OFF[st].length > 6 ? ' وغيرها' : ''));
  if (temp.length) parts.push('غير متاح مؤقتاً (المحل رد خطأ): ' + temp.join(' · '));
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
  const offers = p.o.map((o) =>
    '<div class="offer"><span class="st">' + esc(storeAr(o.st)) + (o.u ? ' <a href="' + esc(o.u) + '" target="_blank" rel="noopener">فتح</a>' : '') + '</span>' +
    '<span><span class="price">' + fmt(o.p) + ' ج</span>' +
    (o.up ? ' <span class="unit">' + o.up.value + ' ج/' + esc(o.up.per) + '</span>' : '') +
    (o.wz ? ' <span class="wz">الدستة ' + fmt(o.wz) + ' ج</span>' : '') +
    (o.out ? ' <span class="ft ft-x">خلص</span>' : '') +
    freshTag(o) +
    (o.fake ? ' <span class="fake">خصم وهمي؟</span>' : '') +
    (o.drop ? ' <span class="drop">نزل</span>' : '') +
    '</span></div>').join('');
  const best = p.o[0];
  const unitLine = p._u ? (sizeTxt(p.s) ? ' · ' : '') + 'الأوفر ' + p._u.value + ' ج/' + p._u.per : '';
  return '<li><div class="pt">' + esc(p.t) + '</div>' +
    (sizeTxt(p.s) || unitLine ? '<div class="sz">' + sizeTxt(p.s) + unitLine + '</div>' : '') +
    (bestFresh ? '' : '<div class="warnline">أرخص سعر هنا لسه متأكدش — راجعه قبل ما تعتمد عليه</div>') +
    offers +
    '<div class="row tight"><button data-save="' + esc(p.t) + '" data-best="' + best.p + '" data-store="' + esc(best.st) + '">' +
    (isSaved ? 'محفوظ ✓' : 'احفظها') + '</button></div></li>';
}


// The six shelves. Labels come from the data (shelves.js -> bundle), so a label change
// happens in one place; the fallback only covers an older bundle.
const SHELF_FALLBACK = [{id:'sm',ar:'سوبر ماركت'},{id:'el',ar:'إلكترونيات'},{id:'ph',ar:'صيدلية · شعر وطفل'},
  {id:'pc',ar:'عناية شخصية'},{id:'fv',ar:'فاكهة وخضار'},{id:'cl',ar:'منظفات'}];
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
    const lo = Math.round(best.p), high = Math.round(hi.p);
    const pounds = high - lo;                       // what the shopper actually keeps
    if (pounds < 1) continue;                       // a rounding difference is not a saving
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
    '<div class="heroStore"><span class="tag">الأرخص</span>' + esc(x.best.st) + ' ' + freshTag(x.best) + '</div>' +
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
];

function shelfCounts() {
  const counts = DATA.shelves || {};
  return HOME_SHELVES.map((sh) => ({
    id: sh.id, label: sh.label,
    n: sh.ids.reduce((a, id) => a + (counts[id] || 0), 0),
  })).filter((x) => x.n > 0);
}

function renderHome() {
  if (!DATA) return;
  const s = priceStats();
  $('freshChips').innerHTML =
    '<div class="chip"><b>' + fmt(s.n) + '</b><span>سعر اتأكد النهاردة</span></div>' +
    '<div class="chip"><b>' + fmt(s.r) + '</b><span>اتأكد قبل كده</span></div>' +
    '<div class="chip"><b>' + fmt(s.old) + '</b><span>محتاج مراجعة</span></div>';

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

function render() {
  if (!DATA) return;
  paintStoreStatus();
  if (VIEW === 'home') { renderHome(); return; }
  if (VIEW === 'search') {
    const qn = norm($('q').value);
    const ul = $('results');
    // Searching or opening a shelf needs the whole catalogue, not the home pool.
    // The download happens once, then PARTIAL is false and this guard stops firing.
    if (PARTIAL && (qn.length >= 2 || FILTER)) {
      ul.innerHTML = '';
      $('count').textContent = 'بنحمّل كل الأسعار عشان البحث…';
      ensureFull().then(render);
      return;
    }
    if (qn.length < 2 && !FILTER) { ul.innerHTML = ''; $('count').textContent = ''; return; }
    const FILTER_IDS = { sm: ['sm', 'cl', 'pc'] };   // merged shelves filter as one
    const ids = FILTER ? (FILTER_IDS[FILTER] || [FILTER]) : null;
    const pool = ids ? DATA.products.filter((p) => ids.includes(p.c)) : DATA.products;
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
      total = all.length;
      list = all.slice(0, 30).map((x) => x.p);
      if (total) msg = total > list.length ? 'لقينا ' + total + ' منتج، بنعرض أول ' + list.length : 'لقينا ' + total + ' منتج';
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
            list = hits.slice(0, 30).map((x) => x.p);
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
    $('count').innerHTML = (FILTER ? '<div class="filterline">' + esc((HOME_SHELVES.find((h) => h.id === FILTER) || {}).label || shelfLabel(FILTER)) + ' <button data-nofilter="1">شيل الفلتر</button></div>' : '') + msg;
    ul.innerHTML = list.map(productLi).join('');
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
  if (t.dataset && t.dataset.v) go(t.dataset.v);
  if (t.dataset && t.dataset.shelf) { FILTER = t.dataset.shelf; $('q').value = ''; go('search'); }
  if (t.dataset && t.dataset.nofilter) { FILTER = null; render(); }
  if (t.id === 'homeSearch' || (t.parentElement && t.parentElement.id === 'homeSearch')) { FILTER = null; go('search'); setTimeout(() => $('q').focus(), 0); }
});

// One download at a time. The first keystroke used to start its own 35 MB fetch, and
// four keystrokes meant four downloads of the same file. Every caller now shares the
// request already in flight.
let FULL_REQUEST = null;
function ensureFull() {
  if (!PARTIAL) return Promise.resolve();
  if (FULL_REQUEST) return FULL_REQUEST;
  setState('بنحمّل كل الأسعار عشان البحث. أول مرة بس.', true, false);
  FULL_REQUEST = loadData(false, true)
    .catch(() => { toast('معرفناش نحمّل كل الأسعار، جرب تاني'); FULL_REQUEST = null; })
    .then(() => { setState(''); });
  return FULL_REQUEST;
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
if (initialV && ['home', 'search', 'saved', 'notes'].includes(initialV)) go(initialV);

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
