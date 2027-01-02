// ClicFlyer Mansoura flyers (Kazyon, BIM, Fathalla Gomla/Market, Wekalet Elmansoura).
// Source: public flyer pages at clicflyer.com, read by the browser (plain HTTP gets 503), which
// writes clicflyer-manifest.json (validity printed on the page + page image URLs). The page images
// are public CDN files; each is read once with Gemini (12h disk cache, flyer-core) and tagged
// "من فلاير، راجعه". Freshness rule: shown only while the flyer's page-stated end date covers today.
const fs = require('fs');
const path = require('path');
const { normalize, classify, idFromLabel } = require('../categories');
const core = require('./flyer-core');

const MANIFEST = path.join(__dirname, '..', 'clicflyer-manifest.json');
const MAX_IMAGES_PER_FLYER = 16;
let memo = null;

function manifest() { try { return JSON.parse(fs.readFileSync(MANIFEST, 'utf8')); } catch { return []; } }

async function loadProducts(key) {
  if (memo && Date.now() - memo.ts < 10 * 60 * 1000) return memo.items;
  const jobs = [];
  const seenImg = new Set();
  for (const f of manifest()) {
    if (core.validityState(null, f.validUntil) !== 'current') continue;
    for (const img of (f.images || []).slice(0, MAX_IMAGES_PER_FLYER)) {
      if (seenImg.has(img)) continue; seenImg.add(img);
      jobs.push({ f, img });
    }
  }
  const items = [];
  for (let i = 0; i < jobs.length; i += 3) {
    const batch = await Promise.all(jobs.slice(i, i + 3).map(async (j) => {
      try { return { j, r: await core.extractImageUrl(j.img, key) }; } catch { return null; }
    }));
    for (const b of batch) {
      if (!b) continue;
      if (core.validityState(b.r.validFrom, b.r.validUntil) === 'expired') continue; // poster says it ended
      let kept = b.r.items;
      try {
        const v = require('../validate').validateItems(kept.map((it) => ({ title: it.name || it.title, price: typeof it.offer_price === 'number' ? it.offer_price : it.old_price, ...it })));
        kept = v.kept;
      } catch {}
      for (const it of kept) items.push({ ...it, store: b.j.f.store, article: b.j.f.url, until: b.j.f.validUntil });
    }
  }
  memo = { ts: Date.now(), items };
  return items;
}

async function search(query) {
  const key = core.getKey();
  if (!key) throw new Error('no Gemini API key configured (set GEMINI_API_KEY or config.json)');
  const q = normalize(query);
  const seen = new Set();
  const out = [];
  for (const p of await loadProducts(key)) {
    const name = String(p.name || '');
    if (q && !normalize(name + ' ' + (p.size || '')).includes(q)) continue;
    const price = typeof p.offer_price === 'number' ? p.offer_price : (typeof p.old_price === 'number' ? p.old_price : null);
    if (price == null) continue;
    const dk = normalize(name) + '|' + price + '|' + p.store;
    if (seen.has(dk)) continue; seen.add(dk);
    const until = new Date(p.until + 'T00:00:00').toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' });
    out.push({ store: p.store, title: name + (p.size ? ' — ' + p.size : ''), price, currency: 'EGP', url: p.article, image: null,
      note: 'من فلاير كليك فلاير، ساري حتى ' + until + ' — راجعه',
      category: idFromLabel(p.category) || classify(name + ' ' + (p.size || '')) });
  }
  return out;
}

module.exports = { name: 'فلايرات كليك فلاير المنصورة', search, _internals: { manifest, loadProducts } };
