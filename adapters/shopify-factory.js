// Generic Shopify public-catalog adapter factory — verified 2026-11-26.
// Egyptian phones/electronics/appliances chain on Shopify. Shopify exposes a
// public, structured catalog at /products.json (no login, no wall): we paginate
// it, cache 12h, and filter locally. Prices are live store data (EGP).
// compare_at_price = the crossed-out "was" price, kept as oldPrice.

const fs = require('fs');
const path = require('path');
const { classify } = require('../categories');

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function norm(s) {
  return (s || '').toLowerCase()
    .replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c))
    .replace(/[ً-ْٰ]/g, '').replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function make({ base: BASE, key, name }) {
const CACHE_FILE = path.join(__dirname, '..', key + '-cache.json');
async function loadCatalog() {
  try {
    const c = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    if (Date.now() - c.at < CACHE_TTL_MS && c.items) return c.items;
  } catch {}
  const items = [];
  for (let page = 1; page <= 40; page++) {
    const res = await fetch(`${BASE}/products.json?limit=250&page=${page}`, { headers: UA, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(name + ' HTTP ' + res.status);
    const data = await res.json();
    const list = data.products || [];
    if (!list.length) break;
    for (const p of list) {
      for (const v of p.variants || []) {
        const price = parseFloat(v.price);
        // A sold-out variant is still information: the shop has the product, you just
        // cannot buy it today. Keep it, marked, instead of hiding it. The app shows it
        // as «خلص» and never ranks it above a price you can actually pay.
        if (!(price > 0)) continue;
        const soldOut = v.available === false;
        const title = (p.title + (v.title && v.title !== 'Default Title' ? ' ' + v.title : '')).trim();
        items.push({
          store: name,
          title,
          price,
          oldPrice: v.compare_at_price ? parseFloat(v.compare_at_price) : null,
          currency: 'EGP',
          url: BASE + '/products/' + p.handle,
          image: (p.images && p.images[0] && p.images[0].src) || null,
          category: classify(title + ' ' + (p.product_type || '')),
          stock: soldOut ? 'out' : null,
          _n: norm(title + ' ' + (p.vendor || '') + ' ' + (p.product_type || '')),
        });
      }
    }
    if (list.length < 250) break;
    await sleep(450); // polite pacing
  }
  fs.writeFileSync(CACHE_FILE, JSON.stringify({ at: Date.now(), items }));
  return items;
}

async function search(query) {
  const items = await loadCatalog();
  const toks = norm(query).split(' ').filter((t) => t.length > 1);
  const out = [];
  for (const it of items) {
    if (toks.length && !toks.every((t) => it._n.includes(t))) continue;
    out.push(it);
    if (out.length >= 20) break;
  }
  return out.map(({ _n, ...r }) => r);
}

return { name, search, loadCatalog };
}

module.exports = { make };
