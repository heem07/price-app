// Spinneys Egypt adapter — verified readable 2026-11-25.
// Uses the same public GraphQL endpoint their own website uses.
// POST https://mcprod.spinneys-egypt.com/graphql  (Magento products search)
// Categories come from their own catalog (verified live: "Fruits", "Fruits & Vegetables").

const ENDPOINT = 'https://mcprod.spinneys-egypt.com/graphql';
const SITE = 'https://spinneys-egypt.com/en/';
const { fromSpinneys, classify } = require('../categories');

const QUERY = `query Search($q: String!) {
  products(search: $q, pageSize: 20) {
    total_count
    items {
      name
      sku
      url_key
      image { url }
      categories { name }
      price_range { minimum_price { final_price { value currency } } }
    }
  }
}`;

async function search(query) {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Store': 'default',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0',
    },
    body: JSON.stringify({ query: QUERY, variables: { q: query } }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error('Spinneys HTTP ' + res.status);
  const data = await res.json();
  const items = data && data.data && data.data.products ? data.data.products.items : [];
  return items
    .map((p) => {
      const fp = p.price_range && p.price_range.minimum_price && p.price_range.minimum_price.final_price;
      return {
        store: 'Spinneys',
        title: p.name,
        gtin: p.sku || null,
        price: fp ? fp.value : null,
        currency: fp ? fp.currency || 'EGP' : 'EGP',
        url: SITE + p.url_key,
        image: p.image ? p.image.url : null,
        category: fromSpinneys((p.categories || []).map((c) => c.name)) || classify(p.name),
      };
    })
    .filter((p) => p.title && p.price != null);
}

module.exports = { name: 'Spinneys', search };
