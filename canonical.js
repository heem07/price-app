// canonical.js — builds the canonical product layer across all stores.
// One product, many store listings: this groups products-db/*.json rows into
// canonical products so prices (and unit prices) compare across stores.
//
// Tiered zero-budget matching (per the AI consultations):
//   Tier 1: exact GTIN/barcode when a source provides one (rare in Egypt).
//   Tier 2: blocking by (unit base, size ±2%) — never compare across sizes.
//   Tier 3: character-trigram Jaccard on normalized titles within a block.
//           >= 0.55 merge (same product), else separate.
//   No-size rows: grouped only by exact normalized-title key (never fuzzy).
// LLM adjudication for the ambiguous middle is a future layer; every decision
// here is deterministic and stored, so it can be reviewed and reused forever.
//
// Also computes per-offer 30-day medians from accumulated price history (ph),
// which powers the fake-discount detector and price-drop deals.
//
// Run after catalog.js:  node canonical.js
// Output: canonical-db.json

const fs = require('fs');
const path = require('path');
const { normalize, parseSize, unitPrice } = require('./units');
const { bridge, BRANDS } = require('./brand-aliases');

const ROOT = __dirname;
const DB_DIR = path.join(ROOT, 'products-db');
const OUT = path.join(ROOT, 'canonical-db.json');

const MERGE_THRESHOLD = 0.55;
const SIZE_TOL = 0.02;


// Trigram comparison runs on the product's core title: size tokens, pure numbers,
// unit words, bracketed store notes ("(ضمان راية)") and pure noise words are removed,
// because blocking has already fixed the size and those tokens only add distance.
const UNIT_WORDS = new Set(['g', 'kg', 'ml', 'l', 'جم', 'جرام', 'كجم', 'مل', 'لتر', 'pcs', 'pc',
  'قطعه', 'قطعة', 'قرص', 'كيس', 'اكياس', 'عبوه', 'عبوة', 'علبه', 'علبة', 'شريط', 'x']);
const NOISE_WORDS = new Set(['ضمان', 'ضمانه', 'عرض', 'خصم', 'جديد', 'توفير', 'offer', 'pack', 'promo',
  'price', 'save', 'free', 'value', 'bundle', 'imported', 'by', 'at', 'the', 'and', 'with', 'of', 'in', 'for']);
const BRAND_JOINS = [['kit kat', 'kitkat'], ['l oreal', 'loreal'], ['coca cola', 'cocacola'],
  ['red bull', 'redbull'], ['m and m', 'mms'], ['n escafe', 'nescafe']];

function coreTitle(norm) {
  let t = norm.replace(/\([^)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' ');
  for (const [from, to] of BRAND_JOINS) t = t.split(from).join(to);
  const out = [];
  for (const tok of t.split(' ')) {
    if (!tok) continue;
    if (/^\d+(?:[.,]\d+)?$/.test(tok)) continue;
    if (UNIT_WORDS.has(tok)) continue;
    if (/^\d+(?:[.,]\d+)?[a-z\u0600-\u06FF]+$/.test(tok)) continue;
    if (NOISE_WORDS.has(tok)) continue;
    out.push(tok);
  }
  return out.join(' ').trim() || norm;
}

function trigrams(s) {
  const t = '  ' + s + '  ';
  const set = new Set();
  for (let i = 0; i < t.length - 2; i++) set.add(t.slice(i, i + 3));
  return set;
}

// Tokens that carry digits (7up, 5522, 512gb, 2gel) distinguish products in ways
// words cannot: if the two titles carry different digit tokens, they are different products.
function digitTokens(core) {
  const out = new Set();
  for (const t of (core || '').split(' ')) if (/\d/.test(t)) out.add(t);
  return out;
}
function sameDigits(a, b) {
  const x = digitTokens(a), y = digitTokens(b);
  if (x.size !== y.size) return false;
  for (const t of x) if (!y.has(t)) return false;
  return true;
}

function containment(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / Math.min(a.size, b.size);
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

// 30-day median EXCLUDING the most recent day (today's price is what we judge,
// not part of the referee), and only once at least 3 days of history exist.
// With 1-2 days every crossed-out price would look fake, which is noise.
function median30(ph) {
  if (!ph) return null;
  const days = Object.keys(ph).sort().slice(0, -1).slice(-30);
  const vals = days.map((d) => ph[d]).filter((v) => typeof v === 'number' && v > 0).sort((a, b) => a - b);
  if (vals.length < 3) return null;
  const mid = vals.length >> 1;
  return vals.length % 2 ? vals[mid] : +((vals[mid - 1] + vals[mid]) / 2).toFixed(2);
}

// Appliance/electronics model numbers (CH-400, NGS-11600, LM42X2EG): when both
// titles carry one, they must be identical to merge — 350W and 400W cousins
// share almost every trigram but are different products.
function modelTokens(norm) {
  const out = new Set();
  for (const tok of norm.split(' ')) {
    if (/^(?=.*\d)(?=.*\p{L})[\p{L}\d-]{3,}$/u.test(tok) && /\d/.test(tok)) out.add(tok);
  }
  return out;
}

// Spec-like tokens that look like model numbers but are measurements or marketing words.
const SPEC_TOKEN = /^\d+(?:\.\d+)?(?:mhz|hz|cm|mm|gb|tb|mb|mah|mp|dpi|ghz|inch|in|w|v|a|k|m|l|ml|kg|g|x\d+\w*|cmx\d+\w*|-?inch)$|^\d+x\d+/i;

// CPU / RAM / storage tokens look like model numbers but are shared by different laptops.
const CPU_TOKEN = /^(i[3579]-?\d{3,5}[a-z]{0,2}|\d{4,5}h[sx]?|\d{4,5}u|r[3579]-?\d{4}[a-z]*|rtx\d+|gtx\d+|rx\d+|ddr\d|\d+gb\w*|\d+tb\w*)$/i;

// Variant guard for sized (grocery) rows: tokens one title has and the other lacks
// (flavor, brand, type) mean a different product. Only filler words are ignored.
const FILLER = new Set(['with','and','the','of','in','for','flavor','flavour','flavored','pack','price','offer','new','pcs','pc','kg','ml','box','bag','bottle','can','tin','jar','pouch','sachet','at','by','a','an','special','original','fresh','premium','plus','piece','pieces','dh']);
function wordSet(norm) {
  const out = new Set();
  for (const t of norm.split(' ')) {
    if (t.length < 3 || /\d/.test(t) || FILLER.has(t)) continue;
    out.add(t.replace(/s$/, ''));
  }
  return out;
}
const VARIANT = new Set(['apple','pineapple','peach','berry','berries','mixed','strawberry','vanilla','chocolate','caramel','toffee','coffee','cola','lemon','orange','mango','cheddar','olive','roumy','hazelnut','coconut','oud','dark','milk','white','black','mint','ginger','clove','saffron','cardamom','small','medium','large','spicy','hot','regular','italian','mexican','mediterranean','greek','indian','pistachio','cream','honey','wild','acacia','pomegranate','grape','banana','cherry','blueberry','raspberry','melon','watermelon','kiwi','lime','almond','peanut','cocoa','salt','vinegar','ranch','caesar','french','conditioner','shampoo','tuf','rog','strix','zero','diet','light','sugar','bubble','gum','brush','rumi','pastrami','matcha','fiber','roasted','plain','diamond','arabian','truffle','alfredo','sriracha','pesto','parmesan','barbeque','bbq','smoky','gold','silver','double','triple','zero','free','light','diet']);
function brandKeys(norm) {
  const t = norm.split(' ').filter((x) => /^[a-z]/.test(x));
  if (!t.length || norm.split(' ')[0] !== t[0]) return null; // Arabic-first title: no brand gate
  const k = new Set([t[0]]);
  if (t[1]) k.add(t[0] + t[1]);
  return k;
}
// Multi-pack markers: "2x", "x2", "2*", "عرض 2", "عدد 2", "2 حبه", "توين باك". A single
// bottle and a 2-pack are different products with different prices, and the size block
// cannot see the difference when both titles carry the same litre size.
function packCount(norm) {
  const s = ' ' + norm + ' ';
  let n = 1;
  const take = (m) => { const v = parseInt(m, 10); if (v >= 2 && v <= 24) n = Math.max(n, v); };
  for (const m of s.matchAll(/(\d+)\s*[x×*]/g)) take(m[1]);
  for (const m of s.matchAll(/[x×*]\s*(\d+)/g)) take(m[1]);
  for (const m of s.matchAll(/(?:عرض|عدد|باكيت|باكت|علبه|علبة)\s*(\d+)/g)) take(m[1]);
  for (const m of s.matchAll(/(\d+)\s*(?:حبه|حبة|قطعه|قطعة|عبوه|عبوة)/g)) take(m[1]);
  if (/\b(?:توين|دوبل)\s*باك|\b(?:twin|double)\s*pack/.test(s)) take(2);
  if (/\b(?:تريبل|تربل)\s*باك|\btriple\s*pack/.test(s)) take(3);
  return n;
}

function variantConflict(a, b) {
  const ka = a.bk !== undefined ? a.bk : (a.bk = brandKeys(a.norm));
  const kb = b.bk !== undefined ? b.bk : (b.bk = brandKeys(b.norm));
  if (ka && kb) {
    let ok = false;
    for (const k of ka) if (kb.has(k)) ok = true;
    if (!ok) return true; // different brand
  }
  const pa = a.pack !== undefined ? a.pack : (a.pack = packCount(a.norm));
  const pb = b.pack !== undefined ? b.pack : (b.pack = packCount(b.norm));
  if (pa !== pb) return true; // one is a multi-pack, the other is not
  const wa = a.words || (a.words = wordSet(a.norm));
  const wb = b.words || (b.words = wordSet(b.norm));
  let inter = 0;
  for (const t of wa) if (wb.has(t)) inter++;
  const uni = wa.size + wb.size - inter;
  if (uni && inter / uni < 0.5) return true;
  for (const t of wa) if (!wb.has(t) && VARIANT.has(t)) return true;
  for (const t of wb) if (!wa.has(t) && VARIANT.has(t)) return true;
  return false;
}

function loadAll() {
  const rows = [];
  for (const f of fs.readdirSync(DB_DIR)) {
    if (!f.endsWith('.json') || f.startsWith('_')) continue;
    const store = f.replace(/\.json$/, '');
    let db;
    try { db = JSON.parse(fs.readFileSync(path.join(DB_DIR, f), 'utf8')); } catch { continue; }
    for (const [id, p] of Object.entries(db.products || {})) {
      const norm = bridge(normalize(p.t || ''));
      if (!norm) continue;
      const size = parseSize(p.t || '');
      // Percentages (2% fat, 5% fat) survive punctuation stripping nowhere else, so keep them
      // as explicit core tokens: they are exactly the kind of variant that must not merge.
      const pct = ((p.t || '').match(/\d+(?:[.,]\d+)?\s*%/g) || []).map((x) => x.replace(/\s+/g, ''));
      const core = coreTitle(norm) + (pct.length ? ' ' + pct.join(' ') : '');
      rows.push({
        store, id,
        title: p.t, price: p.price, old: p.old || null, url: p.url, img: p.img || null,
        last: p.last || null,
        snap: db.updated || null,
        wz: p.wz || null,
        norm, core, size,
        grams: size ? size.qty : null,
        base: size ? size.base : null,
        unit: size ? unitPrice(p.price, size) : null,
        median: median30(p.ph),
        tri: null, // lazily filled for sized rows
      });
    }
  }
  return rows;
}

function build() {
  const rows = loadAll();
  // Union-Find
  const parent = rows.map((_, i) => i);
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
  // One store lists each variant (flavor, size, config) as its own row, so a fuzzy merge
  // must never put two different rows of the same store in one product.
  const storeSets = new Map();
  const storesOf = (root) => storeSets.get(root) || new Set([rows[root].store]);
  const fuzzyUnion = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra === rb) return;
    if (process.env.NO_STORE_GUARD !== '1') {
      const sa = storesOf(ra), sb = storesOf(rb);
      for (const x of sb) if (sa.has(x)) return;
      const merged = new Set([...sa, ...sb]);
      parent[rb] = ra; storeSets.set(ra, merged); return;
    }
    parent[rb] = ra;
  };

  // Pass 1: exact normalized-title key (covers identical titles and no-size rows)
  {
    const byKey = new Map();
    rows.forEach((r, i) => {
      const k = r.base ? r.base + ':' + r.grams + ':' + r.norm : 'nosize:' + r.norm;
      const prev = byKey.get(k);
      if (prev != null) union(prev, i); else byKey.set(k, i);
    });
  }

  rows.forEach((r, i) => { const root = find(i); if (!storeSets.has(root)) storeSets.set(root, new Set()); storeSets.get(root).add(r.store); });

  // Pass 1b: no-size rows (electronics): same brand + same model number = same product.
  // Model token = letters+digits, >=4 chars (SM-A546B, 15S, X8). Brand must be known.
  {
    const byModel = new Map();
    rows.forEach((r, i) => {
      if (r.base) return;
      const toks = r.norm.split(' ');
      const brand = toks.find((t) => BRANDS.has(t));
      if (!brand) return;
      for (const m of modelTokens(r.norm)) {
        if (m.length < 5 || SPEC_TOKEN.test(m) || CPU_TOKEN.test(m) || (m.match(/\d/g) || []).length < 2) continue; // skip spec words (100hz, 30cmx80cm, 4k)
        const k = brand + ':' + m;
        const prev = byModel.get(k);
        if (prev != null) fuzzyUnion(prev, i); else byModel.set(k, i);
      }
    });
  }

  // Pass 2: fuzzy merge within (base, size ±2%) blocks, sized rows only
  const sized = rows.map((r, i) => ({ r, i })).filter((x) => x.r.base && x.r.grams);
  for (const base of ['g', 'ml', 'pcs']) {
    const bucket = sized.filter((x) => x.r.base === base).sort((a, b) => a.r.grams - b.r.grams);
    // sweep: compare only rows whose sizes are within tolerance
    for (let a = 0; a < bucket.length; a++) {
      const ra = bucket[a].r;
      if (!ra.tri) ra.tri = trigrams(ra.norm);
      for (let b = a + 1; b < bucket.length; b++) {
        const rb = bucket[b].r;
        if (rb.grams > ra.grams * (1 + SIZE_TOL)) break;
        if (!rb.tri) rb.tri = trigrams(rb.norm);
        // Two ways to be the same product: near-identical characters, or the same
        // word set with a few extra descriptors ("Heinz Tomato Ketchup" vs "Heinz Ketchup").
        let same = jaccard(ra.tri, rb.tri) >= MERGE_THRESHOLD;
        if (!same) {
          const wa = ra.words || (ra.words = wordSet(ra.norm));
          const wb = rb.words || (rb.words = wordSet(rb.norm));
          same = containment(wa, wb) >= 0.8 && jaccard(wa, wb) >= 0.7;
        }
        if (!same) continue;
        // Different digit tokens (storage, model, pack size) = different product.
        if (!sameDigits(ra.core, rb.core)) continue;
        if (process.env.NO_VARIANT_GUARD !== '1' && variantConflict(ra, rb)) continue;
        const ma = ra.models || (ra.models = modelTokens(ra.norm));
        const mb = rb.models || (rb.models = modelTokens(rb.norm));
        if (ma.size && mb.size) {
          let shared = 0;
          for (const t of ma) if (mb.has(t)) shared++;
          if (shared === 0) continue; // both have model numbers, none shared
        }
        fuzzyUnion(bucket[a].i, bucket[b].i);
      }
    }
  }

  // Collect groups
  const groups = new Map();
  rows.forEach((r, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(r);
  });

  const products = [];
  let cid = 0;
  for (const members of groups.values()) {
    cid++;
    const stores = new Set(members.map((m) => m.store));
    // Representative title: the shortest member title reads cleanest
    const rep = members.slice().sort((a, b) => a.title.length - b.title.length)[0];
    const offers = members
      .map((m) => {
        const o = {
          store: m.store, id: m.id, title: m.title, price: m.price, old: m.old,
          url: m.url, img: m.img, last: m.last, snap: m.snap, wz: m.wz || null,
          size: m.size, unitPrice: m.unit, median30: m.median,
        };
        // Fake-sale / real-drop flags vs the product's own 30-day median.
        // Egyptian retail inflates "was" prices; our own history is the referee.
        if (m.median && m.price) {
          if (m.old && m.price >= m.median * 0.97) o.fakeSale = true;
          else if (m.price <= m.median * 0.9) o.priceDrop = true;
        }
        return o;
      })
      .sort((a, b) => (a.unitPrice && b.unitPrice ? a.unitPrice.value - b.unitPrice.value : a.price - b.price));
    products.push({
      cid: 'c' + cid,
      title: rep.title,
      stores: stores.size,
      size: rep.size,
      bestUnitPrice: offers.find((o) => o.unitPrice)?.unitPrice || null,
      bestPrice: offers[0]?.price ?? null,
      offers,
    });
  }

  const multi = products.filter((p) => p.stores > 1).length;
  const payload = {
    built: new Date().toISOString(),
    storeFiles: fs.readdirSync(DB_DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_')).length,
    listings: rows.length,
    canonical: products.length,
    multiStore: multi,
    products,
  };
  fs.writeFileSync(OUT, JSON.stringify(payload));
  console.log(`canonical: ${rows.length} listings -> ${products.length} canonical products (${multi} in 2+ stores) -> ${OUT}`);
}

build();
