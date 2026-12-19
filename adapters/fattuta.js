// Fattuta (فطوطة) adapter — user-approved as ONE source among ours (2026-11-26).
// Their public JSON API (fattuta.com/api/v1) needs no login. Each offer keeps
// Fattuta's own observedAt date — these rows are aggregator data, NOT
// live-checked by us, and are never stamped as such.
// Politeness: 1 search + at most 6 detail calls per user query, 200ms apart.
// Cloudflare intermittently challenges datacenter clients (seen 2026-11-26):
// when challenged we throw and the store shows unavailable — we do not
// route around bot walls.

const API = 'https://fattuta.com/api/v1';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Fallback chain names (verified from /api/v1/stores 2026-11-26); refreshed live when reachable.
let storeMap = null;
const FALLBACK_STORES = {
  carrefour_eg: 'كارفور', hyperone_zayed: 'هايبر وان', metro_markets_eg: 'مترو', spinneys_eg: 'Spinneys',
  seoudi_eg: 'سعودي', kazyon_eg: 'كازيون', kheirzaman_eg: 'خير زمان', talabat_mart_eg: 'طلبات مارت',
  fathalla_eg: 'فتح الله', mahmoud_elfar_eg: 'محمود الفار', zahran_eg: 'زهران', gomla_eg: 'جملة ماركت',
  panda_eg: 'بنده', elfergany_eg: 'الفرجاني', almorshedy_eg: 'المرشدي', breadfast_eg: 'بريدفاست',
  rabbit_eg: 'رابيت', amazon_now_eg: 'أمازون ناو',
};

async function getJSON(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept': 'application/json', 'Referer': 'https://fattuta.com/' },
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error('Fattuta HTTP ' + res.status);
  if (text.startsWith('<')) throw new Error('Fattuta challenged (bot wall) — unavailable this pass');
  return JSON.parse(text);
}

async function storeName(id) {
  if (!storeMap) {
    storeMap = { ...FALLBACK_STORES };
    try {
      const stores = await getJSON(API + '/stores');
      for (const s of stores) storeMap[s.id] = s.nameAr || storeMap[s.id] || s.id;
    } catch { /* fallback map covers the chains */ }
  }
  return storeMap[id] || id;
}

async function search(query) {
  const products = await getJSON(`${API}/products?search=${encodeURIComponent(query)}&limit=6`);
  if (!Array.isArray(products)) return [];
  const out = [];
  for (const p of products.slice(0, 6)) {
    const slug = p.product && p.product.slug;
    if (!slug) continue;
    await sleep(200);
    let detail;
    try { detail = await getJSON(`${API}/products/${slug}`); } catch { continue; }
    const offers = detail.offers || [];
    const gtin = (detail.product && detail.product.gtin14) || (p.product && p.product.gtin14) || null;
    const title = (detail.product && (detail.product.nameAr || detail.product.nameEn)) || (p.product && (p.product.nameAr || p.product.nameEn));
    for (const o of offers) {
      if (!o || !(o.price > 0) || o.inStock === false) continue;
      out.push({
        store: await storeName(o.storeId),
        source: 'fattuta',
        title,
        price: o.price,
        oldPrice: o.regularPrice && o.regularPrice > o.price ? o.regularPrice : null,
        currency: 'EGP',
        url: 'https://fattuta.com/eg/ar/search?q=' + encodeURIComponent(query),
        image: null,
        gtin,
        seen: o.observedAt || null, // Fattuta's own observation date — shown, never confused with a live check
        note: 'عبر فطوطة' + (o.observedAt ? ' (آخر رصد ' + o.observedAt + ')' : ''),
        category: null,
      });
    }
  }
  return out;
}

module.exports = { name: 'فطوطة', search };
