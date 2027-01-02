// Raneen adapter — endpoint reverse-engineered and verified 2026-11-25.
// Their storefront's own search widget calls this JSON endpoint:
// GET https://www.raneen.com/ar/vertex/search/query/?q=<query>
// Category filtering: the endpoint accepts Vertex-style filters, verified live:
// &filter=categories: ANY("المطبخ") works with both root names and full paths.
// Their catalog is appliances/household/family products (no groceries), so for
// categories outside their catalog we return nothing rather than noise.

const ENDPOINT = 'https://www.raneen.com/ar/vertex/search/query/';
const { CATEGORIES, classify } = require('../categories');

async function search(query, opts = {}) {
  const catId = opts.category || null;
  const cat = catId ? CATEGORIES.find((c) => c.id === catId) : null;
  // No Raneen roots mapped for this category: their store doesn't sell it.
  if (cat && !cat.raneenRoots) return [];

  let url = ENDPOINT + '?q=' + encodeURIComponent(query) + '&pageSize=24';
  if (cat) {
    const filter = 'categories: ANY(' + cat.raneenRoots.map((r) => '"' + r + '"').join(',') + ')';
    url += '&filter=' + encodeURIComponent(filter);
  }

  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0',
      'X-Requested-With': 'XMLHttpRequest',
    },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error('Raneen HTTP ' + res.status);
  const data = await res.json();
  const items = data && Array.isArray(data.products) ? data.products : [];
  return items
    .map((p) => {
      let category;
      if (cat) {
        // Trust their category filter; let the keyword classifier veto only clear mismatches.
        const guessed = classify(p.title);
        if (guessed && guessed !== cat.id) return null;
        category = cat.id;
      } else {
        category = classify(p.title);
      }
      return {
        store: 'Raneen',
        title: p.title,
        price: typeof p.price === 'number' ? p.price : null,
        currency: p.currencyCode || 'EGP',
        url: p.url,
        image: p.imageUrl || null,
        category,
      };
    })
    .filter((p) => p && p.title && p.price != null && p.url);
}

module.exports = { name: 'Raneen', search };
