// Farm Box (Mansoura) adapter via their public Telegram channel — verified readable 2026-11-25.
// Reads the free public channel preview (https://t.me/s/farmbox_mansoura), which shows the
// latest ~20 posts without an account. Their price lists arrive as TEXT posts like:
//   تفاح جرين فاخر 1كجم=150ج
// Their photo posts carry no prices, so only text posts are parsed.
// Each result carries its post's date in the note, because the user asked that no stale
// price ever shows undated — a post can be a few days old and its prices may have changed.
// Categories come from the post's theme line ("أسعار الفاكهة اليوم", "عروض المفروم"...),
// with a per-item keyword fallback.

const CHANNEL = 'farmbox_mansoura';
const PREVIEW = 'https://t.me/s/' + CHANNEL;
const CHANNEL_URL = 'https://t.me/' + CHANNEL;
const { normalize, fromFarmBoxTheme, classify } = require('../categories');

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

// Parse one price-list post into items.
function parsePost(text) {
  const items = [];
  for (const rawLine of text.split('\n')) {
    const line = normalize(rawLine).trim();
    if (!line) continue;
    // "تفاح جرين فاخر 1كجم=150ج" or "برتقال بلدي 1كجم = 25ج"
    const m = line.match(/^(.+?)\s*[=＝]\s*(\d+(?:\.\d+)?)\s*(?:ج\.م|جنيه|ج)?\s*$/);
    if (!m) continue;
    const price = parseFloat(m[2]);
    if (!(price > 0 && price < 100000)) continue;
    const normName = m[1].trim();
    // reject lines that are obviously not products (phone numbers, dates)
    if (/\d{7,}/.test(normName)) continue;
    items.push({ normName, price });
  }
  return items;
}

// Split the preview page into posts, each with its text and its publish date.
function extractPosts(html) {
  const posts = [];
  // Each message block carries its text and a <time datetime="..."> footer.
  const re = /tgme_widget_message_text js-message_text"[^>]*>([\s\S]*?)<\/div>[\s\S]{0,2000}?<time datetime="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) {
    const text = decodeEntities(m[1].replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '')).trim();
    if (!text) continue;
    posts.push({ text, datetime: m[2] });
  }
  return posts;
}

function formatDate(iso) {
  try {
    return new Date(iso).toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' });
  } catch { return ''; }
}

async function search(query) {
  const res = await fetch(PREVIEW, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error('Farm Box Telegram HTTP ' + res.status);
  const html = await res.text();

  const posts = extractPosts(html);
  const q = normalize(query);
  const out = [];
  for (const post of posts) {
    const themeCat = fromFarmBoxTheme(post.text);
    const date = formatDate(post.datetime);
    for (const it of parsePost(post.text)) {
      if (q && !it.normName.includes(q)) continue;
      out.push({
        store: 'Farm Box (المنصورة)',
        title: it.normName,
        price: it.price,
        currency: 'EGP',
        url: CHANNEL_URL,
        image: null,
        note: 'بوست تليجرام نُشر ' + (date ? date : 'مؤخرًا') + ' — ده تاريخ نشر مش تاريخ صلاحية، راجعه',
        category: themeCat || classify(it.normName),
      });
    }
  }
  return out;
}

module.exports = { name: 'Farm Box', search };
