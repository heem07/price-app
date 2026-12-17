// Snapflyer flyer reader (added 2026-12-16, owner-approved source).
//
// Public pages, plain HTTP, no login and no paid API. Every flyer page embeds a JSON
// block (sf-deal-data) that already holds what we need per product: title, brand, unit,
// price, old price, unit price text, page number and store name. Validity is printed on
// the page as "صالحة من YYYY-MM-DD حتى YYYY-MM-DD".
//
// This is a CHAIN flyer price, not a branch price. Everything it produces carries
// source:'flyer' plus validFrom/validUntil so the app can say exactly that, and an
// expired flyer is dropped instead of shown.
//
// It writes its own file and never touches the catalog pipeline: if snapflyer is down
// or changes shape, the rest of the data run is unaffected.
const fs = require('fs');
const path = require('path');

const BASE = 'https://snapflyer.io';
const CITY = process.env.SF_CITY || 'mansoura';
const UA = 'Mozilla/5.0 (compatible; price-app/1.0)';
const POLITE_MS = 800;
const OUT = path.join(__dirname, '..', 'flyer-deals.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The owner's do-not-probe list is about not crawling those stores. Snapflyer is a
// third-party page, but their offers are not ours to publish either, so they are skipped.
const EXCLUDE_SLUGS = new Set(['raneen', 'jumia', 'fattuta', '2b', 'sharafdg', 'dubai-phone', 'elshawwa', 'noon',
  // Saudi chains that snapflyer lists under /eg/ with EGP prices. Not Egyptian chains,
  // so they are not ours to show (owner, 2026-12-16).
  'panda-eg', 'othaim-eg',
  // Not grocery: an electronics chain and a furniture store (owner, 2026-12-16).
  'hyper-techno', 'ikea']);

const today = () => new Date().toISOString().slice(0, 10);

// A single 429 used to kill the whole step (2026-12-17: the workflow showed the flyer
// step green while the file stayed a day old, because the step swallows the exit code).
// Snapflyer throttles by IP, so back off and try again instead of giving up on the first
// refusal. 404 is a real answer and is not retried.
const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
async function get(url, timeout = 30000) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    let res = null;
    try {
      res = await fetch(url, { headers: { UA, 'user-agent': UA }, signal: AbortSignal.timeout(timeout) });
    } catch (e) {
      lastErr = e;
      if (attempt === 4) throw e;
      await sleep(attempt * 4000);
      continue;
    }
    if (res.ok) return res.text();
    lastErr = new Error(url + ' HTTP ' + res.status);
    if (!RETRY_STATUS.has(res.status) || attempt === 4) throw lastErr;
    const wait = attempt * 5000;
    console.log('snapflyer ' + res.status + ' on ' + url + ' — retry ' + attempt + '/3 in ' + wait + 'ms');
    await sleep(wait);
  }
  throw lastErr || new Error('unreachable');
}

// Every flyer on the city page: store slug, flyer id and the page URL.
function flyerLinks(html) {
  const out = new Map();
  for (const m of html.matchAll(/href="\/eg\/([a-z-]+)\/offers\/([a-z0-9-]+)\/(\d+)"/g)) {
    const [, city, store, id] = m;
    if (city !== CITY) continue;
    out.set(store + '/' + id, { store, id, url: BASE + '/eg/' + city + '/offers/' + store + '/' + id });
  }
  return [...out.values()];
}

function parseFlyer(html, link) {
  const block = html.match(/<script type="application\/json" id="sf-deal-data">([\s\S]*?)<\/script>/);
  if (!block) throw new Error('no sf-deal-data on ' + link.url);
  const data = JSON.parse(block[1]);
  const v = html.match(/صالحة من\s*(\d{4}-\d{2}-\d{2})\s*حتى\s*(\d{4}-\d{2}-\d{2})/);
  const validFrom = v ? v[1] : null;
  const validUntil = v ? v[2] : null;
  const rows = [];
  for (const k of Object.keys(data)) {
    const d = data[k];
    const price = parseFloat(d.discount_price);
    if (!(price > 0)) continue;
    rows.push({
      currency: d.currency || null,
      store: d.store_name || link.store,
      storeSlug: link.store,
      flyerId: Number(link.id),
      title: String(d.title || '').trim(),
      brand: d.brand || null,
      unit: d.unit || null,
      price,
      oldPrice: d.original_price ? parseFloat(d.original_price) : null,
      discountPct: d.discount_pct != null ? Number(d.discount_pct) : null,
      unitPriceText: d.unit_price_text || null,
      page: d.page_number || null,
      image: d.snippet_image_url ? BASE + d.snippet_image_url : null,
      url: link.url,
      validFrom,
      validUntil,
      source: 'flyer',
    });
  }
  return { validFrom, validUntil, rows };
}

(async () => {
  const started = Date.now();
  const budgetMs = parseInt(process.env.SF_BUDGET_MS || '90000', 10);
  const maxFlyers = parseInt(process.env.SF_MAX_FLYERS || '60', 10);
  const report = { city: CITY, at: new Date().toISOString(), flyers: [], dropped: [], errors: [] };
  let offers = [];
  try {
    const listHtml = await get(BASE + '/eg/' + CITY + '/offers');
    const links = flyerLinks(listHtml).slice(0, maxFlyers);
    // Hard check: every flyer must come from the Egypt section. Anything else is dropped.
    const nonEg = links.filter((l) => !l.url.includes('/eg/'));
    if (nonEg.length) report.errors.push('non-EG flyers skipped: ' + nonEg.length);
    report.nonEg = nonEg.length;
    report.discovered = links.length;
    for (const link of links) {
      if (EXCLUDE_SLUGS.has(link.store)) { report.skipped = (report.skipped || 0) + 1; continue; }
      if (Date.now() - started > budgetMs) { report.stoppedEarly = true; break; }
      try {
        const html = await get(link.url);
        const f = parseFlyer(html, link);
        const expired = f.validUntil && f.validUntil < today();
        if (expired) { report.dropped.push({ store: link.store, flyerId: Number(link.id), validUntil: f.validUntil }); }
        else {
          offers = offers.concat(f.rows);
          report.flyers.push({ store: link.store, flyerId: Number(link.id), items: f.rows.length, validFrom: f.validFrom, validUntil: f.validUntil });
        }
      } catch (e) {
        report.errors.push(link.store + '/' + link.id + ': ' + e.message);
        // A 429 is the site asking us to slow down: wait longer instead of pushing on.
        if (/429/.test(e.message)) await sleep(5000);
      }
      await sleep(POLITE_MS);
    }
  } catch (e) {
    report.errors.push('discovery: ' + e.message);
  }
  const stores = [...new Set(offers.map((o) => o.store))];
  const out = { built: new Date().toISOString(), city: CITY, stores, count: offers.length, offers, report };
  fs.writeFileSync(OUT, JSON.stringify(out));
  // The phone does not need 5,000 flyer rows to show a flyer block: the best discounts,
  // compact field names, validity and store kept. This is the file the app fetches.
  const todayStr = today();
  // The app is a grocery and household app, not a flyer dump: an offer that the
  // classifier cannot place in a grocery/household category is not shown.
  const { classify } = require('../categories');
  const seen = new Set();
  const min = offers
    .filter((o) => !o.validUntil || o.validUntil >= todayStr)
    .filter((o) => classify(o.title) !== null)
    .filter((o) => {
      // The same row can appear on two flyer pages; keep it once.
      const key = o.title + '|' + o.store + '|' + o.price;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => (b.discountPct || 0) - (a.discountPct || 0))
    .slice(0, 400)
    .map((o) => ({ t: o.title, u: o.unit, p: o.price, o: o.oldPrice, st: o.store, vu: o.validUntil, img: o.image, url: o.url }));
  fs.writeFileSync(path.join(__dirname, '..', 'flyer-deals-min.json'), JSON.stringify({ built: out.built, count: offers.length, stores, offers: min }));
  console.log(JSON.stringify({ offers: offers.length, stores: stores.length, flyers: report.flyers.length, dropped: report.dropped.length, errors: report.errors.length, ms: Date.now() - started }));
  if (report.errors.length) console.log('errors: ' + report.errors.slice(0, 3).join(' | '));
})();
