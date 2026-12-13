// Amazon.eg adapter — verified readable 2026-11-25.
// Fetches the public search page the same way a browser does and parses it.
// Amazon fights automation; if they start serving a captcha page this adapter
// returns an error instead of wrong data, and the app shows the store as unavailable.
// Categories: Amazon.eg search pages expose no reliable per-item category (verified
// 2026-11-25), so items are classified from their titles with the keyword fallback.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const { classify } = require('../categories');

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

function parsePrice(text) {
  // Arabic UI example: "\u200f182.50 جنيه" — keep digits, dot, comma.
  const cleaned = text.replace(/[‏‎ ]/g, '');
  const m = cleaned.match(/[\d][\d,]*\.?\d*/);
  if (!m) return null;
  return parseFloat(m[0].replace(/,/g, ''));
}

// Node's fetch (undici) gets a 503 error page from amazon.eg while the same request over
// the plain https client returns the normal search page (checked 2026-12-07: fetch 503,
// https 200, 1.0 MB, 48 results). Amazon is rejecting the client, not the request, so use
// https.get with browser headers. No key, no login, public pages only.
const https = require('https');

function getHtml(url, hops) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': UA,
        'Accept-Language': 'ar-EG,ar;q=0.9,en;q=0.8',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    }, (res) => {
      const code = res.statusCode || 0;
      if (code >= 300 && code < 400 && res.headers.location && (hops || 0) < 3) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        return getHtml(next, (hops || 0) + 1).then(resolve, reject);
      }
      if (code !== 200) { res.resume(); return reject(new Error('Amazon HTTP ' + code)); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let buf = Buffer.concat(chunks);
        const enc = String(res.headers['content-encoding'] || '').toLowerCase();
        try {
          if (enc === 'gzip') buf = require('zlib').gunzipSync(buf);
          else if (enc === 'deflate') buf = require('zlib').inflateSync(buf);
          else if (enc === 'br') buf = require('zlib').brotliDecompressSync(buf);
        } catch (e) { return reject(new Error('Amazon body decode failed: ' + e.message)); }
        resolve(buf.toString('utf8'));
      });
      res.on('error', reject);
    });
    req.setTimeout(20000, () => req.destroy(new Error('Amazon timeout')));
    req.on('error', reject);
  });
}

async function fetchPage(query, attempt) {
  const url = 'https://www.amazon.eg/s?k=' + encodeURIComponent(query) + '&_r=' + attempt;
  const html = await getHtml(url, 0);
  if (/captcha|Enter the characters/i.test(html)) {
    throw new Error('Amazon showed a captcha page (bot protection)');
  }
  return html;
}

async function search(query) {
  // Amazon intermittently serves a layout variant nothing parses from;
  // retry once, then report the store unavailable rather than show nothing silently.
  let html = await fetchPage(query, 1);
  let results = parseResults(html);
  if (results.length === 0) {
    html = await fetchPage(query, 2);
    results = parseResults(html);
  }
  if (results.length === 0) {
    throw new Error('Amazon page had no parsable results (layout change or soft block)');
  }
  return results;
}

function parseResults(html) {

  const results = [];
  // Each result block carries data-asin="XXXXXXXXXX".
  const blocks = html.split(/data-asin="([A-Z0-9]{10})"/);
  // blocks: [pre, asin1, rest1, asin2, rest2, ...]
  const seen = new Set();
  for (let i = 1; i + 1 < blocks.length && results.length < 20; i += 2) {
    const asin = blocks[i];
    const block = blocks[i + 1].slice(0, 20000);
    if (!asin || seen.has(asin)) continue;
    seen.add(asin);

    // Layouts vary: some ship the title in an h2 span, others only as the image alt.
    const tm = block.match(/<h2[^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/);
    let title = tm ? decodeEntities(tm[1]).trim() : null;
    if (!title) {
      const am = block.match(/<img[^>]*?alt="([^"]{3,300})"/);
      if (am) title = decodeEntities(am[1]).trim();
    }
    if (!title || title.length < 3) continue;

    const pm = block.match(/class="a-offscreen">([^<]+)</);
    const price = pm ? parsePrice(pm[1]) : null;
    if (price == null) continue;

    const im = block.match(/<img[^>]+class="s-image"[^>]+src="([^"]+)"/) || block.match(/<img[^>]*?src="(https:\/\/m\.media-amazon\.com[^"]+)"/);
    const link = 'https://www.amazon.eg/dp/' + asin;

    results.push({ store: 'Amazon.eg', title, price, currency: 'EGP', url: link, image: im ? im[1] : null, category: classify(title) });
  }
  return results.slice(0, 20);
}

module.exports = { name: 'Amazon.eg', search };
