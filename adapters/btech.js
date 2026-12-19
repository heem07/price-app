// B.TECH (بي تك) adapter — verified readable 2026-11-26.
// National appliances/electronics/phones chain. btech.com is Next.js; the search page
// /ar/s?q=<q> embeds the first 20 products as escaped JSON in the RSC flight payload
// (name, brand, slug, price.final_price). Live prices = always current.

const BASE = 'https://btech.com';
const { classify } = require('../categories');

async function search(query) {
  const res = await fetch(BASE + '/ar/s?q=' + encodeURIComponent(query), {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0', 'Accept-Language': 'ar-EG,ar;q=0.9' },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error('B.TECH HTTP ' + res.status);
  const html = await res.text();

  // The flight payload embeds product objects with \"-escaped quotes; unescape first.
  const flat = html.replace(/\\"/g, '"').replace(/\\\//g, '/');
  const out = [];
  const seen = new Set();
  const re = /"product_id":"[^"]+","offer_id":"[^"]*","sku":"[^"]*","name":"([^"]+)","brand":"([^"]*)","thumbnail_url":"([^"]*)","price":\{"final_price":(\d+(?:\.\d+)?)[\s\S]{0,400}?"slug":"([^"]+)"/g;
  for (const m of flat.matchAll(re)) {
    if (out.length >= 20) break;
    const [, name, brand, thumb, priceStr, slug] = m;
    const price = parseFloat(priceStr);
    if (!(price > 0)) continue;
    const key = name + '|' + price;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      store: 'بي تك',
      title: name,
      price,
      currency: 'EGP',
      url: BASE + '/ar/p/' + slug,
      image: thumb ? 'https://media.btech.com/catalogs/' + thumb : null,
      category: classify(name + ' ' + brand),
    });
  }
  return out;
}

module.exports = { name: 'B.TECH', search };
