// Two text sources added 2026-12-16 (owner-approved), both isolated from the catalog:
//
// 1) Official Dakahlia vegetable max prices, published by the supply directorate and
//    carried by the press. These are GUIDANCE CEILINGS ("أعلى سعر"), not shop prices,
//    and they are not published every day — the article's own date travels with them.
// 2) Farmbox Mansoura's public Telegram channel (t.me/s, no account): post text with
//    prices, each row carrying its post date.
//
// Nothing here is a store price. The app labels both sources with their name and date.
const fs = require('fs');
const path = require('path');

const UA = 'Mozilla/5.0 (compatible; price-app/1.0)';
const OUT = path.join(__dirname, '..', 'text-sources.json');
const AR_DIGITS = { '٠': 0, '١': 1, '٢': 2, '٣': 3, '٤': 4, '٥': 5, '٦': 6, '٧': 7, '٨': 8, '٩': 9 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toEn = (s) => String(s).replace(/[٠-٩]/g, (d) => String(AR_DIGITS[d]));

async function get(url, timeout = 30000) {
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(url + ' HTTP ' + res.status);
  return res.text();
}

function strip(html) {
  return html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<[^>]+>/g, '\n').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .split('\n').map((l) => l.trim()).filter(Boolean);
}

// ---- 1) official Dakahlia ceilings --------------------------------------
async function vegmax() {
  const rss = await get('https://www.youm7.com/rss/SectionRss?SectionID=358');
  const items = rss.match(/<item>[\s\S]*?<\/item>/g) || [];
  const dak = items.filter((it) => /الدقهلية|بالدقهلية/.test(it));
  if (!dak.length) return { found: 0, note: 'no Dakahlia item in the feed' };
  const pick = dak[0];
  const link = (pick.match(/<link><!\[CDATA\[(.*?)\]\]><\/link>/) || [])[1];
  const title = (pick.match(/<title><!\[CDATA\[(.*?)\]\]><\/title>/) || [])[1] || '';
  if (!link) return { found: 0, note: 'no link on the Dakahlia item' };
  const html = await get(link);
  const published = (html.match(/"datePublished"\s*:\s*"(\d{4}-\d{2}-\d{2})/) || [])[1] || null;
  const lines = strip(html);
  const rows = [];
  for (const line of lines) {
    const m = line.match(/^([^:：]{2,40})[:：]\s*([\d.]+)(?:\s*[-–]\s*([\d.]+))?\s*جنيه/);
    if (!m) continue;
    const name = m[1].replace(/^[-•\s]+/, '').trim();
    const a = parseFloat(toEn(m[2]));
    const b = m[3] ? parseFloat(toEn(m[3])) : a;
    if (!(a > 0)) continue;
    rows.push({ name, min: Math.min(a, b), max: Math.max(a, b), unit: 'كجم' });
  }
  return { title, url: link, date: published, items: rows, found: rows.length };
}

// ---- 2) Farmbox Mansoura Telegram ---------------------------------------
async function farmbox() {
  const html = await get('https://t.me/s/farmbox_mansoura');
  const posts = html.split('tgme_widget_message_wrap').slice(1);
  const out = [];
  for (const p of posts) {
    const t = p.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/);
    if (!t) continue;
    const date = (p.match(/<time[^>]*datetime="(\d{4}-\d{2}-\d{2})/) || [])[1] || null;
    const post = (p.match(/data-post="([^"]+)"/) || [])[1] || null;
    const text = t[1].replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&');
    for (const raw of text.split('\n')) {
      const line = toEn(raw).replace(/\s+/g, ' ').trim();
      // "جنيا زبيب احمر صغير 1كجم=160ج" and similar: name, optional size, =price
      const m = line.match(/^(.{3,60}?)\s*[=:]\s*(\d+(?:\.\d+)?)\s*ج/);
      if (!m) continue;
      // The size is its own field so a search for «تمر سيوة» can match the name and a
      // price-per-kilo can be computed later. The name stays exactly as the post wrote it.
      const nameRaw = m[1].replace(/\s+/g, ' ').trim();
      const withQty = nameRaw.match(/(\d+(?:\.\d+)?)\s*(كجم|كيلو|كغ|جم|جرام|لتر|مل)/);
      const unitOnly = nameRaw.match(/(كجم|كيلو|كغ|جم|جرام|لتر|مل)(?![\u0621-\u064A])/);
      const sizeQty = withQty ? parseFloat(withQty[1]) : null;
      const sizeUnit = withQty ? withQty[2] : (unitOnly ? unitOnly[1] : null);
      out.push({
        name: nameRaw,
        price: parseFloat(m[2]),
        size: sizeUnit ? (sizeQty ? sizeQty + ' ' + sizeUnit : sizeUnit) : null,
        sizeQty,
        sizeUnit,
        date,
        url: post ? 'https://t.me/' + post : null,
      });
    }
  }
  return { found: out.length, items: out, latest: out.map((x) => x.date).filter(Boolean).sort().pop() || null };
}

(async () => {
  const out = { built: new Date().toISOString(), sources: {} };
  try { out.sources.vegmax = await vegmax(); } catch (e) { out.sources.vegmax = { error: e.message }; }
  await sleep(500);
  try { out.sources.farmbox = await farmbox(); } catch (e) { out.sources.farmbox = { error: e.message }; }
  fs.writeFileSync(OUT, JSON.stringify(out));
  const v = out.sources.vegmax, f = out.sources.farmbox;
  console.log(JSON.stringify({
    vegmaxItems: v.items ? v.items.length : 0, vegmaxDate: v.date || null,
    farmboxItems: f.items ? f.items.length : 0, farmboxLatest: f.latest || null,
    errors: [v.error, f.error].filter(Boolean),
  }));
})();
