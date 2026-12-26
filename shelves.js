// shelves.js — one place that decides which home-screen shelf a listing belongs to.
// The store decides first (a store's catalog is mostly one shelf); the store's own
// category names then refine it. Nothing here guesses a shelf from a product title.
//
// Shelf ids are the app's own; the Arabic labels are what the home screen shows.
const SHELVES = [
  { id: 'sm', ar: 'سوبر ماركت' },
  { id: 'el', ar: 'إلكترونيات' },
  // Amazon is a marketplace: it sells from every shelf at once, so it gets a shelf of its
  // own instead of being poured into سوبر ماركت and إلكترونيات. Owner's decision
  // 2026-12-22: an Amazon item is classified by its title, because Amazon search pages
  // carry no category we can trust. The title decides what the item is, not where it sits.
  { id: 'am', ar: 'أمازون' },
  // Hidden by the app while it has nothing in it. When it fills, the label says what
  // it actually holds (the Gardenia pilot's hair care and baby lines), never "medicines".
  { id: 'ph', ar: 'صيدلية · شعر وطفل' },
  { id: 'pc', ar: 'عناية شخصية' },
  { id: 'fv', ar: 'فاكهة وخضار' },
  { id: 'cl', ar: 'منظفات' },
];

// A store that is a marketplace rather than a shop. It never decides a product's shelf
// on its own: something Amazon and Spinneys both sell is a سوبر ماركت product that
// happens to have an Amazon price, not an Amazon product.
const MARKETPLACE = new Set(['amazon']);

const STORE_SHELF = {
  // grocery and supermarkets
  spinneys: 'sm', seoudi: 'sm', hyperone: 'sm', siam: 'sm',
  // electronics and appliances
  dream2000: 'el', darelcomputer: 'el', kimostore: 'el', smartkoshk: 'el',
  compumarts: 'el', prifix: 'el', zoka: 'el', tradelinestores: 'el',
  // عوض سراج is an appliance shop (fans, ovens, fryers), not a grocery one.
  awadserag: 'el',
  // department store: electronics-led, refined by its own sub-category slugs
  elghazawy: 'el',
  // pharmacies
  gardenia: 'ph', elsaeed: 'ph',
  // marketplace: its own shelf
  amazon: 'am',
};

// Most specific first: a listing the store files under fruit, cleaning or personal
// care belongs there even when the store also files it under a generic "deals" branch.
const RULES = [
  ['fv', /fruit|vegetable|produce|فاكه|خضار|خضرو/i],
  ['cl', /clean|laundry|detergent|منظف|غسيل|tissues|air-freshener|pest-control|shoe-polish/i],
  ['pc', /beauty|personal-?care|hair|skin|makeup|perfume|fragrance|bath|body-?(care|splash|spray)|deodorant|\bface\b|lips|nails|eyes|shampoo|styling|shav|oral|cosmetic|sun-care|feminine|men-care|health-beauty|cleanser|عناية|تجميل|شعر|بشرة/i],
  ['el', /electronic|appliance|mobile|smart-?phone|laptop|computer|television|\btv\b|camera|audio|headphone|speaker|gaming|playstation|tablet|printer|router|network|power-?bank|charger|cable|batter|إلكترون/i],
];

function shelfFor(store, cats) {
  const base = STORE_SHELF[store] || 'sm';
  // A shelf that holds one kind of shop is never split by that shop's own category
  // names: the pharmacy pilot's hair-care lines stay in the pharmacy shelf, and Amazon
  // stays Amazon whatever the item is.
  if (base === 'ph' || MARKETPLACE.has(store)) return base;
  const list = Array.isArray(cats) ? cats : (cats ? [cats] : []);
  for (const [id, re] of RULES) {
    for (const c of list) if (re.test(String(c || ''))) return id;
  }
  return base;
}

// A product can be sold by several stores and the bundle only knows the product. The
// first store that has a shelf of its own decides it; a product only a marketplace
// carries falls back to the marketplace's own shelf.
function shelfForOffers(offers) {
  const list = Array.isArray(offers) ? offers : [];
  for (const o of list) {
    const store = o && o.store;
    if (!store || MARKETPLACE.has(store)) continue;
    return shelfFor(store, o.cat);
  }
  for (const o of list) {
    const store = o && o.store;
    if (store && MARKETPLACE.has(store)) return STORE_SHELF[store];
  }
  return 'sm';
}

// How long a price in this shelf stays trustworthy. Electronics and pharmacy move
// slower than groceries; a grocery price older than two days is a "check it".
const TTL_DAYS = { el: 3, ph: 7 };
function ttlForShelf(shelf) { return TTL_DAYS[shelf] || 2; }

module.exports = { SHELVES, STORE_SHELF, MARKETPLACE, shelfFor, shelfForOffers, ttlForShelf, TTL_DAYS };
