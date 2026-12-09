// units.js — text normalization + pack-size parsing + price-per-unit.
// The honest-comparison layer: supermarkets obfuscate value with pack sizes
// (750g vs 800g), so we normalize to EGP per kg / per liter / per 100g / per piece.
//
// Handles Arabic and English titles, Arabic-Indic digits, Magento's truncated
// units ("700M" = 700 ml), multipacks ("4*1l", "x6", "2+1", "عبوة × 6").

const AR_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9', '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };

function normDigits(s) {
  return String(s || '').replace(/[٠-٩۰-۹]/g, (c) => AR_DIGITS[c] || c);
}

// Full text normalization: extends compare.js normTitle with digit conversion
// and ى→ي (needed so size/unit tokens compare across sources).
function normalize(t) {
  return normDigits(t)
    .toLowerCase()
    .replace(/[ً-ْٰ]/g, '')          // Arabic diacritics
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[×x✕]/gi, ' x ')
    .replace(/[^\p{L}\p{N}.*+]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Size patterns. Order matters: multipacks first, then single sizes.
// All return total quantity in the unit's BASE measure: g, ml, or pcs.
const SIZE_PATTERNS = [
  // multipacks: "4*1l", "4 x 1 l", "6x330ml", "12 * 500 مل"
  { re: /(\d+(?:\.\d+)?)\s*(?:x|\*)\s*(\d+(?:\.\d+)?)\s*(كجم|كيلو|kg|ك|l|لتر|جم|ج|جرام|gm|g|مل|ml)\b/g, multi: true },
  // "عبوة 6" / "6 عبوة" / "x6" / "6 قطع" — piece multipacks without inner size
  { re: /(?:عبوه|قطع|حبه|حبات|اكياس|اكياس|pack|pcs|pieces?)\s*(\d{1,3})\b/g, pcsSuffix: true },
  { re: /\b(\d{1,3})\s*(?:عبوه|قطع|حبه|اكياس|pcs|pieces?)\b/g, pcsPrefix: true },
  // plain sizes: "1 kg", "2.2 لتر", "700M" (Magento-truncated ml), "380G", "500 مل"
  { re: /(\d+(?:\.\d+)?)\s*(كجم|كيلو|كغ|kg|جم|ج|جرام|غم|gm|g|لتر|l|مل|ml|m)\b/g, plain: true },
];

const UNIT_TO_BASE = {
  'كجم': ['g', 1000], 'كيلو': ['g', 1000], 'كغ': ['g', 1000], 'kg': ['g', 1000],
  'جم': ['g', 1], 'ج': ['g', 1], 'جرام': ['g', 1], 'غم': ['g', 1], 'gm': ['g', 1], 'g': ['g', 1],
  'لتر': ['ml', 1000], 'l': ['ml', 1000],
  'مل': ['ml', 1], 'ml': ['ml', 1], 'm': ['ml', 1], // bare "M" after digits in store titles = ml (700M oil)
};

// JS \b treats Arabic letters as non-word chars, so all boundaries below are
// explicit lookarounds that treat every letter (Arabic or Latin) as a word char.
const L = '\\p{L}\\p{N}';
const PRE = '(^|[^' + L + '.])';   // before a number (dot allowed: decimals)
const POST = '(?=$|[^' + L + '])'; // after a unit token

function parseSize(title) {
  const t = ' ' + normalize(title) + ' ';
  let m;
  let best = null;
  // multipacks with inner size: "4*1l", "4 x 1 لتر" — count first
  const multi = new RegExp('(?:^|[^' + L + '])(\\d{1,2})\\s*(?:x|\\*)\\s*(\\d+(?:\\.\\d+)?)\\s*(كجم|كيلو|كغ|kg|جم|جرام|gm|g|لتر|l|مل|ml)' + POST, 'gu');
  while ((m = multi.exec(t))) {
    const count = parseFloat(m[1]);
    const each = parseFloat(m[2]);
    const u = UNIT_TO_BASE[m[3]];
    if (!u || count < 2 || count > 60) continue;
    const qty = count * each * u[1];
    if (!best || qty > best.qty) best = { qty, base: u[0] };
  }
  // "75g x5" / "400 جم × 10" — size first, count after
  const multi2 = new RegExp('(?:^|[^' + L + '])(\\d+(?:\\.\\d+)?)\\s*(كجم|كيلو|كغ|kg|جم|جرام|gm|g|لتر|l|مل|ml)\\s*(?:x|\\*)\\s*(\\d{1,2})' + POST, 'gu');
  while ((m = multi2.exec(t))) {
    const each = parseFloat(m[1]);
    const count = parseFloat(m[3]);
    const u = UNIT_TO_BASE[m[2]];
    if (!u || count < 2 || count > 60) continue;
    const qty = count * each * u[1];
    if (!best || qty > best.qty) best = { qty, base: u[0] };
  }
  if (best) return best;
  // plain sizes: take the LARGEST plausible (titles often list net and serving sizes)
  const plain = new RegExp(PRE + '(\\d+(?:\\.\\d+)?)\\s*(كجم|كيلو|كغ|kg|جم|ج|جرام|غم|gm|g|لتر|l|مل|ml|m)' + POST, 'gu');
  while ((m = plain.exec(t))) {
    const num = parseFloat(m[2]);
    const unitTok = m[3];
    const u = UNIT_TO_BASE[unitTok];
    if (!u) continue;
    let qty = num * u[1];
    const base = u[0];
    // sanity: reject absurd values (model numbers, years)
    if (base === 'g' && (qty < 5 || qty > 25000)) continue;
    if (base === 'ml' && (qty < 10 || qty > 20000)) continue;
    // bare "m" only counts when the number is in a plausible ml range
    if (unitTok === 'm' && (num < 50 || num > 5000)) continue;
    // ... and only when it is not the tail of a model number: "DIR-812M", "SM-A546M"
    if (unitTok === 'm' && m.index > 0 && t[m.index - 1] === '-') continue;
    if (!best || qty > best.qty) best = { qty, base };
  }
  if (best) return best;
  // piece counts: "100 كيس", "6 قطع", "عبوة 12", "x6"
  let pm = new RegExp('(?:^|[^' + L + '])(\\d{1,3})\\s*(عبوه|قطع|قطعه|حبه|حبات|كيس|اكياس|رول|pcs|pack)' + POST, 'u').exec(t)
        || new RegExp('(عبوه|قطع|حبه|كيس|اكياس|رول)\\s*(?:x\\s*)?(\\d{1,3})' + POST, 'u').exec(t)
        || new RegExp('(?:^|[^' + L + '])(?:x|\\*)\\s*(\\d{1,2})' + POST, 'u').exec(t);
  if (pm) {
    const n = parseInt(pm[2] && /^\d+$/.test(pm[2]) ? pm[2] : pm[1], 10);
    if (n >= 2 && n <= 200) return { qty: n, base: 'pcs' };
  }
  return null;
}

// Price per canonical unit. Returns { value, per } e.g. { value: 62.5, per: 'كجم' }.
// We price per kg / per liter / per piece (and provide per-100 for small packs in the UI layer).
function unitPrice(price, size) {
  if (!price || !size || !size.qty) return null;
  if (size.base === 'g') return { value: +(price / (size.qty / 1000)).toFixed(2), per: 'كجم' };
  if (size.base === 'ml') return { value: +(price / (size.qty / 1000)).toFixed(2), per: 'لتر' };
  if (size.base === 'pcs') return { value: +(price / size.qty).toFixed(2), per: 'قطعة' };
  return null;
}

// Attach size/unit info to a result row in place. Returns the row.
function enrich(row) {
  const size = parseSize(row.title || '');
  if (size) {
    row.size = size;
    const up = unitPrice(row.price, size);
    if (up) row.unitPrice = up;
  }
  return row;
}

module.exports = { normalize, normDigits, parseSize, unitPrice, enrich };
