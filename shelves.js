// shelves.js — one place that decides which home-screen shelf a listing belongs to.
// The store decides first (a store's catalog is mostly one shelf); the store's own
// category names then refine it. Nothing here guesses from a product title.
//
// Shelf ids are the app's own; the Arabic labels are what the home screen shows.
const SHELVES = [
  { id: 'sm', ar: 'سوبر ماركت' },
  { id: 'el', ar: 'إلكترونيات' },
  // Hidden by the app while it has nothing in it. When it fills, the label says what
  // it actually holds (the Gardenia pilot's hair care and baby lines), never "medicines".
  { id: 'ph', ar: 'صيدلية · شعر وطفل' },
  { id: 'pc', ar: 'عناية شخصية' },
  { id: 'fv', ar: 'فاكهة وخضار' },
  { id: 'cl', ar: 'منظفات' },
];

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
  // A pharmacy shelf holds exactly what the pilot covers and is never split into the
  // other shelves: its hair-care lines stay here rather than moving to personal care.
  if (base === 'ph') return 'ph';
  const list = Array.isArray(cats) ? cats : (cats ? [cats] : []);
  for (const [id, re] of RULES) {
    for (const c of list) if (re.test(String(c || ''))) return id;
  }
  return base;
}

// How long a price in this shelf stays trustworthy. Electronics and pharmacy move
// slower than groceries; a grocery price older than two days is a "check it".
const TTL_DAYS = { el: 3, ph: 7 };
function ttlForShelf(shelf) { return TTL_DAYS[shelf] || 2; }

module.exports = { SHELVES, STORE_SHELF, shelfFor, ttlForShelf, TTL_DAYS };
