// Gourmet Egypt (جورميه) adapter — verified readable 2026-12-17.
// The storefront is Magento, and its own public GraphQL endpoint answers search
// without a key or a login: 268 hits for "rice" on 2026-12-17, real EGP prices.
// The HTML search page also works (12 cards a page) but GraphQL is cleaner and
// gives the regular price, so we can say "خصم من" honestly when there is one.
//
// Blocked-store history: this store sat on the probe list as "search-broken"
// until 2026-12-17, when the probe started answering 200 with prices again.
const ENDPOINT = 'https://gourmetegypt.com/graphql';
const SITE = 'https://gourmetegypt.com/';
const { classify } = require('../categories');

const QUERY = `query Search($q: String!) {
  products(search: $q, pageSize: 20) {
    total_count
    items {
      name
      sku
      url_key
      image { url }
      price_range { minimum_price { final_price { value currency } regular_price { value } } }
    }
  }
}`;

async function search(query) {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Store': 'default',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0',
    },
    body: JSON.stringify({ query: QUERY, variables: { q: query } }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error('Gourmet HTTP ' + res.status);
  const data = await res.json();
  const items = data && data.data && data.data.products ? data.data.products.items : [];
  return items
    .map((p) => {
      const mp = p.price_range && p.price_range.minimum_price;
      const fp = mp && mp.final_price;
      const reg = mp && mp.regular_price;
      return {
        store: 'جورميه',
        title: p.name,
        gtin: p.sku || null,
        price: fp ? fp.value : null,
        currency: (fp && fp.currency) || 'EGP',
        url: p.url_key ? SITE + p.url_key : SITE + 'catalogsearch/result/?q=' + encodeURIComponent(query),
        image: p.image ? p.image.url : null,
        note: reg && fp && reg.value > fp.value ? 'خصم من ' + reg.value : null,
        category: classify(p.name),
      };
    })
    .filter((p) => p.title && p.price != null);
}

module.exports = { name: 'Gourmet', search };
