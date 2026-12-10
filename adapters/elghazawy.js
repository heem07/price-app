// El Ghazawy (الغزاوي, Zagazig appliances/electronics/phones) adapter — verified readable 2026-11-26.
// elghazawy.com is a custom server-rendered shop; /search?search=<q> returns product
// cards with live prices (<p>name</p> + <h4>price جنيه</h4> inside a product anchor).
// Live prices = always current.

const BASE = 'https://elghazawy.com';
const { classify } = require('../categories');

async function search(query) {
  const res = await fetch(BASE + '/search?search=' + encodeURIComponent(query), {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0', 'Accept-Language': 'ar-EG,ar;q=0.9' },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error('El Ghazawy HTTP ' + res.status);
  const html = await res.text();

  const out = [];
  const cardRe = /<a[^>]*href="(https:\/\/elghazawy\.com\/ar\/product\/[^"]+)"[\s\S]*?<\/a>/g;
  for (const card of html.matchAll(cardRe)) {
    if (out.length >= 20) break;
    const block = card[0];
    const link = card[1];
    const nm = block.match(/<p>([^<]{3,120})<\/p>/);
    const pr = block.match(/<h4[^>]*>([\d,]+)\s*جنيه<\/h4>/);
    if (!nm || !pr) continue;
    const price = parseFloat(pr[1].replace(/,/g, ''));
    if (!(price > 0)) continue;
    const im = block.match(/data-src="(https:\/\/elghazawy\.b-cdn\.net\/[^"]+)"/);
    out.push({
      store: 'الغزاوي (الزقازيق)',
      title: nm[1].trim(),
      price,
      currency: 'EGP',
      url: link,
      image: im ? im[1] : null,
      category: classify(nm[1]),
    });
  }
  return out;
}

module.exports = { name: 'الغزاوي', search };
