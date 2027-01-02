// brand-aliases.js — Arabic -> English brand bridge for canonical matching.
// Spinneys/Seoudi/most electronics titles are English; local shops and Dream2000
// are Arabic. Matching works on normalized text, so Arabic brand spellings are
// rewritten to one English token before comparison. Keys are written in already
// normalized form (أ/إ/آ->ا, ى->ي, ة->ه). Extend as new brands show up in data.
const RAW = {
  samsung: ['سامسونج', 'سامسونغ'], lg: ['ال جي', 'الجي'], xiaomi: ['شاومي', 'شياومي'], apple: ['ابل', 'آبل'],
  hp: ['اتش بي', 'اتشبي'], dell: ['ديل'], lenovo: ['لينوفو'], huawei: ['هواوي'], oppo: ['اوبو'], realme: ['ريلمي'],
  infinix: ['انفنكس', 'انفينكس'], tecno: ['تكنو'], sony: ['سوني'], philips: ['فيليبس'], panasonic: ['باناسونيك'],
  toshiba: ['توشيبا'], sharp: ['شارب'], tornado: ['تورنادو'], fresh: ['فريش'], unionaire: ['يونيون اير', 'يونيونير'],
  zanussi: ['زانوسي'], bosch: ['بوش'], beko: ['بيكو'], anker: ['انكر'], baseus: ['باسيوس'], logitech: ['لوجيتك'],
  asus: ['اسوس', 'ايسوس'], acer: ['ايسر'], canon: ['كانون'], jbl: ['جي بي ال'], haier: ['هاير'], hisense: ['هايسنس'],
  kenwood: ['كينوود'], moulinex: ['مولينكس'], tefal: ['تيفال'], braun: ['براون'], remington: ['ريمنجتون'],
  nestle: ['نستله'], lipton: ['ليبتون'], nescafe: ['نسكافيه'], pepsi: ['بيبسي'], cocacola: ['كوكاكولا', 'كوكا كولا'],
  juhayna: ['جهينه'], almarai: ['المراعي'], domty: ['دومتي'], cadbury: ['كادبوري'], lays: ['ليز'], chipsy: ['شيبسي'],
  indomie: ['اندومي'], heinz: ['هاينز'], dove: ['دوف'], nivea: ['نيفيا'], pantene: ['بانتين'], clear: ['كلير'],
  garnier: ['جارنييه', 'غارنييه'], loreal: ['لوريال'], maybelline: ['ميبيلين'], olay: ['اولاي'], gillette: ['جيليت'],
  pampers: ['بامبرز'], dettol: ['ديتول'], persil: ['برسيل'], ariel: ['اريال'], omo: ['اومو'], tide: ['تايد'],
  fairy: ['فيري'], lux: ['لوكس'], always: ['اولويز'], sunsilk: ['صانسيلك'], vaseline: ['فازلين'], johnson: ['جونسون'],
  casio: ['كاسيو'], fossil: ['فوسيل'], citizen: ['سيتزن'], adidas: ['اديداس'], nike: ['نايك'], oneplus: ['ون بلس'],
  honor: ['هونر'], nokia: ['نوكيا'], motorola: ['موتورولا'], poco: ['بوكو'], redmi: ['ريدمي'], galaxy: ['جالاكسي'],
  iphone: ['ايفون'], airpods: ['ايربودز'], mouse: ['ماوس'], keyboard: ['كيبورد'], laptop: ['لابتوب'],
  cable: ['كابل'], charger: ['شاحن'], headphone: ['سماعه'], powerbank: ['باور بانك', 'بانك'],
};

// Product nouns: Arabic grocery titles from local shops vs English supermarket titles.
// These are translations, not brands, so their English keys are added to GENERIC
// below and can never be used to gate model-number matching.
const PRODUCT_WORDS = {
  oil: ['زيت'], rice: ['ارز'], sugar: ['سكر'], tea: ['شاي'], pasta: ['مكرونه'], flour: ['دقيق'],
  milk: ['لبن', 'حليب'], cheese: ['جبن', 'جبنه'], butter: ['زبده'], ghee: ['سمنه', 'سمن'],
  honey: ['عسل'], jam: ['مربى'], salt: ['ملح'], pepper: ['فلفل'], coffee: ['قهوه'],
  chocolate: ['شوكولاته', 'شيكولاته'], biscuit: ['بسكويت'], wafer: ['ويفر'], chips: ['شيبس'],
  juice: ['عصير'], water: ['مياه', 'ماء'], sauce: ['صلصه'], ketchup: ['كاتشب'], tuna: ['تونه'],
  soap: ['صابون'], shampoo: ['شامبو'], toothpaste: ['معجون'], detergent: ['مسحوق'],
  tissue: ['مناديل'], diaper: ['حفاضات'], towel: ['فوطه', 'منشفه'], napkin: ['منديل'],
  egg: ['بيض'], chicken: ['فراخ', 'دجاج'], meat: ['لحمه'], fish: ['سمك'],
  bread: ['خبز', 'عيش'], yogurt: ['زبادي'], cream: ['كريمه'], ice: ['ايس'],
  powder: ['بودره'], spray: ['سبراي'], bag: ['شنطه'], battery: ['بطاريه'], bulb: ['لمبه'],
  plate: ['طبق'], cup: ['كوب'], glass: ['كاس'], fork: ['شوكه'], spoon: ['معلقه'],
};
const PRODUCT_GENERIC = Object.keys(PRODUCT_WORDS);

function norm(s) {
  return s.toLowerCase().replace(/[ً-ْٰ]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
}
const PAIRS = [];
for (const [en, list] of Object.entries(RAW)) for (const ar of list) PAIRS.push([norm(ar), en]);
for (const [en, list] of Object.entries(PRODUCT_WORDS)) for (const ar of list) PAIRS.push([norm(ar), en]);
PAIRS.sort((a, b) => b[0].length - a[0].length); // longest phrase first
// Arabic proclitic و/ب/ل/ال before a brand ("سامسونج" / "بسامسونج") is ignored: whole-token match only.
const TOKEN_MAP = new Map(PAIRS.filter(([a]) => !a.includes(' ')).map(([a, en]) => [a, en]));
const PHRASES = PAIRS.filter(([a]) => a.includes(' '));

// English spelling variants of the SAME word, so two chains that spell a product
// differently can still match. Kept deliberately tiny: only misspellings/variants of
// one word belong here. A different word is a different product, and a wrong merge
// is worse than a missed one (measured 2026-12-17: "Danone Greek Yogurt" vs
// "Danone Greek Yoghurt - 170g" sat at 0.579 similarity and never merged).
const SPELLING = {
  yoghurt: 'yogurt', yoghurts: 'yogurt', yogurts: 'yogurt',
  mayonaise: 'mayonnaise', mayonnase: 'mayonnaise', mayo: 'mayonnaise',
  catsup: 'ketchup', tomatos: 'tomato', potatos: 'potato',
  chickpeas: 'chickpea', chickpea: 'chickpea',
};

function bridge(normalized) {
  let t = ' ' + normalized + ' ';
  for (const [ar, en] of PHRASES) t = t.split(' ' + ar + ' ').join(' ' + en + ' ');
  return t.trim().split(' ').map((w) => SPELLING[TOKEN_MAP.get(w) || w] || TOKEN_MAP.get(w) || w).join(' ');
}
const GENERIC = new Set(['galaxy', 'iphone', 'airpods', 'mouse', 'keyboard', 'laptop', 'cable', 'charger', 'headphone', 'powerbank', 'poco', 'redmi', 'clear', 'fresh', 'always', 'lux', 'tide', 'fairy', ...PRODUCT_GENERIC]);
// BRANDS = real manufacturers only (generic product words are bridged but never used to gate model matching).
const BRANDS = new Set(Object.keys(RAW).filter((k) => !GENERIC.has(k)));
module.exports = { bridge, BRANDS };
