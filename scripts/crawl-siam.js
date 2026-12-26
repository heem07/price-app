// رأفت صيام (Raafat Siam 3M, Mansoura) — public Telegram preview, read-only.
//
// What the channel actually publishes (verified 2026-12-06 across 124 posts):
//   every post carries two labelled prices for one garment:
//     سعر القطعة  = price of one piece   -> the retail price we rank
//     سعر الدستة  = price of a dozen     -> wholesale, never ranked
//   The spelling "الدسته" also occurs; both are accepted. Anything that does not
//   carry both anchors is skipped rather than guessed at.
//
// Output: products-db/siam.json, same shape as every other store plus:
//   wz   the dozen price (wholesale), carried but never used for ranking
//   wh   { dozen, perPiece, dozenDate } as posted
// Identity: the post's barcode (i-prefixed), else factory code + size.
// Duplicates: the same item reposted on several days keeps one row, latest price.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DB_DIR = path.join(ROOT, 'products-db');
const FILE = path.join(DB_DIR, 'siam.json');
const CHANNEL = 'siamesdal';
const PAGES = Number(process.env.SIAM_PAGES || 6);
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0', 'Accept-Language': 'ar-EG,ar;q=0.9' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function dec(s) {
  return s.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Anchored patterns only. If either price is missing the row is skipped.
const PIECE = /سعر\s*القط(?:عة|عه)\s*:?\s*([\d,]+)/;
const DOZEN = /سعر\s*الدست(?:ة|ه)\s*:?\s*([\d,]+)/;

function field(text, name) {
  // "المصنع : ريماس الكود : مقاس 2 الباركود : i148574"
  const re = new RegExp(name + '\\s*:?\\s*([^:]+?)(?=\\s+(?:المصنع|الكود|الباركود|المقاس|الخامه|الخامة|التلبيس)\\s*:|\\s+سعر\\s|$)');
  const m = text.match(re);
  return m ? m[1].trim() : '';
}

// The description is whatever sits between the barcode value and the next label.
function description(text) {
  const bc = text.match(/الباركود\s*:?\s*(\S+)/);
  let start = bc ? text.indexOf(bc[1]) + bc[1].length : 0;
  let tail = text.slice(start);
  tail = tail.split(/التلبيس\s*:|المقاس\s*:|الخامه\s*:|الخامة\s*:|سعر\s*ال/)[0];
  return tail.replace(/\s+/g, ' ').trim().slice(0, 160);
}

function parse(html) {
  const rows = [];
  for (const block of html.split('tgme_widget_message_wrap').slice(1)) {
    const postId = (block.match(/data-post="siamesdal\/(\d+)"/) || [])[1];
    const textM = block.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/);
    if (!textM) continue;
    const text = dec(textM[1].replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const piece = text.match(PIECE);
    const dozen = text.match(DOZEN);
    if (!piece || !dozen) continue; // no guessing: both anchors or nothing
    const price = Number(piece[1].replace(/,/g, ''));
    const wz = Number(dozen[1].replace(/,/g, ''));
    if (!(price > 0) || !(wz > 0)) continue;
    const date = (block.match(/<time[^>]*datetime="([^"]+)"/) || [])[1] || null;
    const day = date ? date.slice(0, 10) : today();
    const barcode = (text.match(/الباركود\s*:?\s*(\S+)/) || [])[1] || '';
    const code = (text.match(/الكود\s*:?\s*([^\s]+(?:\s\d+)?)/) || [])[1] || '';
    const brand = field(text, 'المصنع');
    const size = field(text, 'المقاس');
    const fit = field(text, 'التلبيس');
    const desc = description(text);
    const id = barcode && /^i\d+/.test(barcode) ? barcode : (code ? `${code}${size ? '-' + size : ''}` : null);
    if (!id) continue;
    // Without a free-text description, the factory code is the only thing that tells
    // two garments from the same brand apart — so it goes into the title.
    const title = [brand, desc || (code ? 'كود ' + code : ''), size ? 'مقاس ' + size : '', fit ? 'تلبيس ' + fit : '']
      .filter(Boolean).join(' · ').replace(/\s+/g, ' ').trim();
    if (!title) continue;
    rows.push({
      id, title, price, wz, url: postId ? `https://t.me/${CHANNEL}/${postId}` : `https://t.me/${CHANNEL}`,
      img: (block.match(/background-image:url\('([^']+)'\)/) || [])[1] || null,
      day, brand, code, size, postId,
    });
  }
  return rows;
}

async function fetchPage(before) {
  const url = `https://t.me/s/${CHANNEL}` + (before ? `?before=${before}` : '');
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error('http ' + r.status);
  return r.text();
}

async function main() {
  if (process.env.SIAM !== '1') {
    console.log('siam: skipped (SIAM is not 1) — nothing crawled, nothing written');
    return;
  }
  const seenPosts = new Set();
  let all = [];
  let before = null;
  for (let i = 0; i < PAGES; i++) {
    let html;
    try { html = await fetchPage(before); } catch (e) { console.log('siam: page failed:', e.message); break; }
    const ids = [...html.matchAll(/data-post="siamesdal\/(\d+)"/g)].map((m) => m[1]);
    const fresh = ids.filter((id) => !seenPosts.has(id));
    if (!fresh.length) break;
    fresh.forEach((id) => seenPosts.add(id));
    all = all.concat(parse(html));
    before = Math.min(...ids.map(Number));
    await sleep(450);
  }

  // One row per item: the newest post wins, older ones only confirm the price history.
  const byId = new Map();
  let duplicates = 0;
  for (const r of all) {
    const cur = byId.get(r.id);
    if (!cur) { byId.set(r.id, r); continue; }
    duplicates++;
    if (r.day >= cur.day) byId.set(r.id, r);
  }

  let db = { updated: null, products: {} };
  try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
  const day = today();
  let added = 0;
  for (const r of byId.values()) {
    const cur = db.products[r.id];
    if (cur) {
      cur.t = r.title; cur.price = r.price; cur.wz = r.wz; cur.url = r.url; cur.img = r.img || cur.img || null;
      cur.last = r.day; cur.ph = cur.ph || {}; cur.ph[r.day] = r.price;
      cur.wh = { dozen: r.wz, perPiece: r.price, dozenDate: r.day };
    } else {
      db.products[r.id] = {
        t: r.title, price: r.price, wz: r.wz, url: r.url, img: r.img, first: r.day, last: r.day,
        ph: { [r.day]: r.price }, wh: { dozen: r.wz, perPiece: r.price, dozenDate: r.day },
      };
      added++;
    }
  }
  if (byId.size) {
    db.updated = new Date().toISOString();
    fs.mkdirSync(DB_DIR, { recursive: true });
    fs.writeFileSync(FILE + '.tmp', JSON.stringify(db));
    fs.renameSync(FILE + '.tmp', FILE);
  }
  const total = Object.keys(db.products).length;
  console.log(`siam: posts=${seenPosts.size} rows=${all.length} unique=${byId.size} duplicates=${duplicates} added=${added} total=${total}`);
  const sample = [...byId.values()].slice(0, 2);
  for (const s of sample) console.log(`  ${s.id} | ${s.title} | قطعة ${s.price} | دستة ${s.wz} | ${s.url}`);
}

main().catch((e) => { console.error('siam: failed:', e.message); process.exit(1); });
