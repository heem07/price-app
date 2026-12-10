// BIM Egypt flyer adapter — reads offer flyers with a vision model.
// Route: bim.eg homepage publishes the current flyer images on its CDN
// (cdn3.bim.eg/uploads/eg/Files/*.jpg — verified 2026-11-25). Each image is read once
// with Gemini and cached on disk for 12 hours (flyer-core), so daily free-tier limits
// are not burned by every search.
// Accuracy measured 2026-11-25: 24/24 price fields correct on 2 real BIM flyers.
// Freshness rule (2026-11-26): a flyer's products show only while the validity dates
// printed on it cover today; undated or expired flyers stay out of the results.
// The API key comes from env GEMINI_API_KEY or config.json {"gemini_api_key": "..."}.

const { normalize, classify, idFromLabel } = require('../categories');
const core = require('./flyer-core');

const HOMEPAGE = 'https://www.bim.eg/';
const MAX_FLYERS = 3;

async function loadProducts(key) {
  const res = await fetch(HOMEPAGE, {
    headers: { 'User-Agent': core.UA },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error('BIM homepage HTTP ' + res.status);
  const html = await res.text();
  const flyerUrls = [...new Set(
    [...html.matchAll(/(?:https:\/\/cdn3\.bim\.eg)?\/uploads\/eg\/Files\/[^"']+?\.jpe?g/gi)]
      .map((m) => m[0].replace(/ /g, '%20'))
      .map((u) => u.startsWith('http') ? u : 'https://cdn3.bim.eg' + u)
  )].slice(0, MAX_FLYERS);
  if (!flyerUrls.length) throw new Error('no flyer images on BIM homepage');

  const all = [];
  for (const url of flyerUrls) {
    const { items, validFrom, validUntil } = await core.extractImageUrl(url, key);
    // Freshness gate: only confirmed-current flyers contribute products.
    if (core.validityState(validFrom, validUntil) !== 'current') continue;
    all.push(...items.map((it) => ({ ...it, flyer: url, validUntil })));
  }
  return { products: all };
}

async function search(query) {
  const key = core.getKey();
  if (!key) throw new Error('no Gemini API key configured (set GEMINI_API_KEY or config.json)');
  const { products } = await loadProducts(key);
  const q = normalize(query);
  const seen = new Set();
  const out = [];
  for (const p of products) {
    const name = String(p.name || '');
    const text = normalize(name + ' ' + (p.size || ''));
    if (q && !text.includes(q)) continue;
    const price = typeof p.offer_price === 'number' ? p.offer_price : (typeof p.old_price === 'number' ? p.old_price : null);
    if (price == null) continue;
    const dedupe = normalize(name) + '|' + price;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    const until = p.validUntil
      ? new Date(p.validUntil + 'T00:00:00').toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' })
      : '';
    out.push({
      store: 'BIM (فلاير)',
      title: name + (p.size ? ' — ' + p.size : ''),
      price,
      currency: 'EGP',
      url: p.flyer,
      image: null,
      note: 'من فلاير بيم' + (until ? '، ساري حتى ' + until : '') + ' — راجعه',
      category: idFromLabel(p.category) || classify(name + ' ' + (p.size || '')),
    });
  }
  return out;
}

module.exports = { name: 'BIM flyers', search };
