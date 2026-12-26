// Public Telegram channel previews (t.me/s/<channel>), read-only, no login/joining. Wholesale prices.
// Channels: siamesdal (Raafat Siam 3M isdal, Mansoura). Every row is tagged wholesale + "راجعه".
const { normalize, classify, idFromLabel } = require('../categories');
const CHANNELS = [{ id: 'siamesdal', store: 'رأفت صيام 3M (تليجرام، جملة)', pages: 3 }];
let memo = {};
const TTL = 30 * 60 * 1000;

function dec(s) { return s.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&lt;/g, '<').replace(/&gt;/g, '>'); }

function parse(html, ch) {
  const out = [];
  for (const p of html.split('tgme_widget_message_wrap').slice(1)) {
    const t = p.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/);
    if (!t) continue;
    const text = dec(t[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const pr = text.match(/سعر القطعة\s*:?\s*([\d,]+)/);
    if (!pr) continue;
    const dz = text.match(/سعر الدستة\s*:?\s*([\d,]+)/);
    const post = (p.match(/data-post="([^"]+)"/) || [])[1];
    const img = (p.match(/background-image:url\('([^']+)'\)/) || [])[1] || null;
    const d = (p.match(/<time[^>]*datetime="([^"]+)"/) || [])[1];
    const fac = (text.match(/المصنع\s*:\s*(\S+)/) || [])[1] || '';
    const code = (text.match(/الكود\s*:\s*(\S+)/) || [])[1] || '';
    const mat = (text.match(/الخامة?\s*:\s*(\S+(?: \S+)?)(?= التلبيس| سعر)/) || [])[1] || '';
    const desc = (text.match(/الباركود\s*:\s*\S+\s+(.*?)\s+التلبيس/) || [])[1] || '';
    out.push({ post, img, date: d, price: +pr[1].replace(/,/g, ''), dozen: dz ? +dz[1].replace(/,/g, '') : null,
      title: ('اسدال ' + (/قطيف/.test(text) ? 'قطيفه ' : '') + (mat || desc) + ' مصنع ' + fac + ' كود ' + code).replace(/\s+/g, ' '), raw: text, store: ch.store, ch: ch.id });
  }
  return out;
}

async function load(ch) {
  if (memo[ch.id] && Date.now() - memo[ch.id].ts < TTL) return memo[ch.id].items;
  let items = [], before = '';
  for (let i = 0; i < ch.pages; i++) {
    const r = await fetch('https://t.me/s/' + ch.id + before, { headers: { 'user-agent': 'Mozilla/5.0 Chrome/120' } });
    if (!r.ok) break; // blocked or gone: stop, no workaround
    const html = await r.text();
    items = items.concat(parse(html, ch));
    const ids = [...html.matchAll(/data-post="[^"/]+\/(\d+)"/g)].map((m) => +m[1]);
    if (!ids.length) break;
    before = '?before=' + Math.min(...ids);
    await new Promise((s) => setTimeout(s, 700));
  }
  memo[ch.id] = { ts: Date.now(), items };
  return items;
}

async function search(query) {
  const q = normalize(query), out = [], seen = new Set();
  for (const ch of CHANNELS) {
    let items = [];
    try { items = await load(ch); } catch { continue; }
    for (const p of items) {
      if (q && !normalize(p.raw + ' ' + p.title).includes(q)) continue;
      if (seen.has(p.post)) continue; seen.add(p.post);
      out.push({ store: p.store, title: p.title, price: p.price, currency: 'EGP', url: 'https://t.me/' + p.post, image: p.img,
        note: 'جملة (الدستة ' + (p.dozen || '؟') + ') — منشور تليجرام ' + String(p.date || '').slice(0, 10) + ' — راجعه',
        category: idFromLabel('ملابس') || classify(p.title) });
    }
  }
  return out;
}
module.exports = { name: 'تليجرام رأفت صيام (جملة)', search, _internals: { parse, load } };
