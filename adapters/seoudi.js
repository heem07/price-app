// Seoudi Supermarket (سعودي) adapter — verified readable 2026-11-26.
// Same shape as Spinneys: the public Magento GraphQL endpoint their own Nuxt
// storefront calls (window.__NUXT__ config apiURL on seoudisupermarket.com).
// Returns REGULAR live prices (final_price = current selling price), not just offers.

const ENDPOINT = 'https://mcprod.seoudisupermarket.com/graphql';
const SITE = 'https://seoudisupermarket.com/en/';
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
      'Store': 'default', // 'en'/'ar' 500 on this endpoint; 'default' serves both languages (verified 2026-11-26)
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0',
    },
    body: JSON.stringify({ query: QUERY, variables: { q: query } }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error('Seoudi HTTP ' + res.status);
  const data = await res.json();
  const items = data && data.data && data.data.products ? data.data.products.items : [];
  return items
    .map((p) => {
      const mp = p.price_range && p.price_range.minimum_price;
      const fp = mp && mp.final_price;
      const reg = mp && mp.regular_price;
      return {
        store: 'سعودي',
        title: p.name,
        gtin: p.sku || null,
        price: fp ? fp.value : null,
        currency: (fp && fp.currency) || 'EGP',
        url: p.url_key ? SITE + p.url_key : 'https://seoudisupermarket.com/en/catalogsearch/result/?q=' + encodeURIComponent(query),
        image: p.image ? p.image.url : null,
        note: reg && fp && reg.value > fp.value ? 'خصم من ' + reg.value : null,
        category: classify(p.name),
      };
    })
    .filter((p) => p.title && p.price != null);
}

module.exports = { name: 'Seoudi', search };
