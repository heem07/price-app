// Awad Sirag (عوض سراج, Mansoura appliances) adapter — verified readable 2026-11-25.
// Their shop is Odoo; /shop?search=<q> returns server-rendered product cards with
// live prices (itemprop="name" + oe_currency_value). Live prices = always current.

const BASE = 'https://www.awadserag.com';
const { classify } = require('../categories');

async function search(query) {
  const res = await fetch(BASE + '/shop?search=' + encodeURIComponent(query), {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0', 'Accept-Language': 'ar-EG,ar;q=0.9' },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error('Awad Sirag HTTP ' + res.status);
  const html = await res.text();

  const cards = html.split('oe_product oe_image_full').slice(1);
  const out = [];
  for (const card of cards) {
    if (out.length >= 20) break;
    const nm = card.match(/itemprop="name" title="([^"]+)" href="([^"]+)"/);
    if (!nm) continue;
    const pr = card.match(/product_price[\s\S]*?oe_currency_value[^>]*>([\d,.]+)/);
    if (!pr) continue;
    const price = parseFloat(pr[1].replace(/,/g, ''));
    if (!(price > 0)) continue;
    const im = card.match(/<img src="([^"]+)"/);
    out.push({
      store: 'عوض سراج (المنصورة)',
      title: nm[1],
      price,
      currency: 'EGP',
      url: BASE + nm[2].split('?')[0],
      image: im ? (im[1].startsWith('http') ? im[1] : BASE + im[1]) : null,
      category: classify(nm[1]),
    });
  }
  return out;
}

module.exports = { name: 'عوض سراج', search };
