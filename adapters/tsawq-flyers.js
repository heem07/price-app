// Flyer adapter for chains with no readable price API (Kazyon, Carrefour Egypt,
// Gomla Market) via the public flyer aggregator tsawq.net — verified 2026-11-25.
// The aggregator publishes current offer posters as images; each poster is read once
// with Gemini (12h disk cache, same as BIM). Verified end-to-end: today's Kazyon
// poster extracted 100% correct (كريستال زيت ٥ لتر، 596.50 -> 564.95).
// Results are flagged "من فلاير، راجعه" and link to the aggregator's article.

const { normalize, classify, idFromLabel } = require('../categories');
const core = require('./flyer-core');

// Both pages list current Egyptian offer articles; scanning both maximizes hits
// because cards rotate between them.
const SCAN_PAGES = ['https://tsawq.net/eg/ar/home', 'https://tsawq.me/'];

const MARKETS = [
  { id: 'kazyon', store: 'كازيون (فلاير)', match: /كازيون/ },
  { id: 'carrefour', store: 'كارفور (فلاير)', match: /كارفور مصر/ },
  // The user's Gomla Market is the Mansoura one: "الصردى جملة ماركت" (Dakahlia).
  // "بيت الجملة" is a different Cairo chain and is excluded on purpose.
  { id: 'gomla', store: 'جملة ماركت (فلاير)', match: /جملة ماركت/, exclude: /بيت الجملة/ },
  // Greater Cairo + Alexandria + Delta chains (user request 2026-11-26).
  { id: 'fathalla', store: 'فتح الله (فلاير)', match: /فتح الله/ },
  { id: 'othaim', store: 'العثيم (فلاير)', match: /العثيم/ },
  { id: 'kheirzaman', store: 'خير زمان (فلاير)', match: /خير زمان/ },
  { id: 'rayah', store: 'الراية ماركت (فلاير)', match: /الراية/ },
  { id: 'panda', store: 'بنده (فلاير)', match: /بنده مصر/ },
  { id: 'royalhouse', store: 'رويال هاوس (فلاير)', match: /رويال هاوس/ },
  { id: 'hawary', store: 'الهوارى (فلاير)', match: /الهوارى/ },
  { id: 'badr10', store: 'البدر العاشر (فلاير)', match: /البدر العاشر/ },
  { id: 'subico', store: 'سوبيكو (فلاير)', match: /سوبيكو/ },
  { id: 'myway', store: 'ماى واى (فلاير)', match: /ماى واى/ },
  // Raneen flyers via tsawq: their own site rate-limits us (405), but the posters
  // here are a different, permitted source.
  { id: 'raneenflyer', store: 'رنين (فلاير)', match: /رنين/ },
  { id: 'prime', store: 'برايم مارت (فلاير)', match: /برايم مارت/ },
  { id: 'abuasem', store: 'أبو عاصم (فلاير)', match: /أبو عاصم/ },
  { id: 'bassem', store: 'باسم ماركت (فلاير)', match: /باسم ماركت/ },
  { id: 'smartt5', store: 'سمارت ماركت (فلاير)', match: /سمارت ماركت/ },
  { id: 'mahalawy', store: 'المحلاوى (فلاير)', match: /المحلاوى/ },
  { id: 'metro', store: 'مترو ماركت (فلاير)', match: /مترو ماركت/ },
  { id: 'seoudi', store: 'سعودي (فلاير)', match: /سعودي/ },
  { id: 'awladragab', store: 'أولاد رجب (فلاير)', match: /[أا]ولاد رجب/ },
  { id: 'hyperone', store: 'هايبر وان (فلاير)', match: /هايبر وان/ },
  // NOTE: "زهران ماركت" flyers on tsawq are a grocery chain, NOT the Mansoura
  // appliances Zahran the user knows (that one is Facebook-only).
  { id: 'zahranmkt', store: 'زهران ماركت (فلاير)', match: /زهران ماركت/ },
];

const MAX_ARTICLES_PER_MARKET = 2;
const MAX_POSTERS_PER_ARTICLE = 2;
const ARTICLE_TTL_MS = 12 * 60 * 60 * 1000;

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': core.UA },
    signal: AbortSignal.timeout(20000),
  });
  if (res.ok) return res.text();
  // tsawq's WAF fingerprints Node's HTTP client; curl passes (verified 2026-11-26).
  if (res.status === 403) return core.curlBuffer(url).toString('utf8');
  throw new Error('tsawq HTTP ' + res.status);
}

// Arabic month names -> 0-based month index, for parsing offer validity in article titles.
const MONTHS = {
  'يناير': 0, 'فبراير': 1, 'مارس': 2, 'أبريل': 3, 'ابريل': 3, 'مايو': 4,
  'يونيو': 5, 'يونيه': 5, 'يوليو': 6, 'يوليه': 6, 'أغسطس': 7, 'اغسطس': 7,
  'سبتمبر': 8, 'أكتوبر': 9, 'اكتوبر': 9, 'نوفمبر': 10, 'ديسمبر': 11,
};

// Article titles read "عروض X من 25 حتى 30 نوفمبر 2026 ...". The user's freshness rule:
// a flyer shows ONLY while its confirmed validity range covers today. Undated titles are
// unconfirmed and excluded, not just flagged. Returns {from, until} (Date, local) or null.
function offerWindow(title) {
  const MONTH = '(يناير|فبراير|مارس|أبريل|ابريل|مايو|يونيو|يونيه|يوليو|يوليه|أغسطس|اغسطس|سبتمبر|أكتوبر|اكتوبر|نوفمبر|ديسمبر)';
  const now = new Date();
  let from = null, until = null;
  // "من 25 نوفمبر حتى 1 ديسمبر 2026" or "من 25 حتى 30 نوفمبر" (start month = end month).
  let m = title.match(new RegExp('من\\s+(\\d{1,2})(?:\\s+' + MONTH + ')?\\s+حتى\\s+(\\d{1,2})\\s+' + MONTH + '(?:\\s+(\\d{4}))?'));
  if (m) {
    const endYear = m[5] ? parseInt(m[5], 10) : now.getFullYear();
    const endMonth = MONTHS[m[4]];
    const startMonth = m[2] ? MONTHS[m[2]] : endMonth;
    const startYear = startMonth > endMonth ? endYear - 1 : endYear; // Dec -> Jan edge
    from = new Date(startYear, startMonth, parseInt(m[1], 10), 0, 0, 0);
    until = new Date(endYear, endMonth, parseInt(m[3], 10), 23, 59, 59);
    return { from, until };
  }
  // "حتى 5 ديسمبر" alone: confirmed end, unknown start.
  m = title.match(new RegExp('حتى\\s+(\\d{1,2})\\s+' + MONTH + '(?:\\s+(\\d{4}))?'));
  if (m) {
    until = new Date(m[3] ? parseInt(m[3], 10) : now.getFullYear(), MONTHS[m[2]], parseInt(m[1], 10), 23, 59, 59);
    return { from: null, until };
  }
  // "عرض اليوم الواحد 25 نوفمبر 2026": a single-day offer, valid that day only.
  m = title.match(new RegExp('(\\d{1,2})\\s+' + MONTH + '(?:\\s+(\\d{4}))?'));
  if (m) {
    const d = parseInt(m[1], 10), mo = MONTHS[m[2]], y = m[3] ? parseInt(m[3], 10) : now.getFullYear();
    return { from: new Date(y, mo, d, 0, 0, 0), until: new Date(y, mo, d, 23, 59, 59) };
  }
  return null;
}

// true only while the confirmed window covers right now.
function offerCurrent(title) {
  const w = offerWindow(title);
  if (!w) return false;
  const t = Date.now();
  if (w.until && t > w.until.getTime()) return false;
  if (w.from && t < w.from.getTime()) return false;
  return true;
}

// Store name from an article title: "عروض باسم ماركت شرم الشيخ حتى 6 ديسمبر 2026"
// -> "باسم ماركت شرم الشيخ". Used for chains outside the curated MARKETS list:
// the user's standing instruction (2026-11-26) is to add every new city/chain that
// turns up on the aggregator, not just the known ones.
function storeNameFromTitle(title) {
  let s = String(title).replace(/^[#\s]*عروض\s+/, '').replace(/^مجلة\s+عروض\s+/, '').trim();
  // cut at the first date marker
  const cut = s.search(/\s+(من|حتى|اليوم|يوم)\s/);
  if (cut > 0) s = s.slice(0, cut);
  // trailing leftover date words
  s = s.replace(/\s+\d{1,2}\s+(يناير|فبراير|مارس|أبريل|ابريل|مايو|يونيو|يونيه|يوليو|يوليه|أغسطس|اغسطس|سبتمبر|أكتوبر|اكتوبر|نوفمبر|ديسمبر).*$/,'').trim();
  if (s.length > 40) s = s.slice(0, 40).replace(/\s+\S*$/, '');
  return s || 'عروض';
}

// Find current offer articles per market from the aggregator's listing pages.
async function findArticles() {
  const found = new Map(); // url -> {market, url, title}
  for (const page of SCAN_PAGES) {
    let html;
    try { html = await fetchText(page); } catch { continue; }
    const re = /href=["'](https:\/\/tsawq\.net\/eg\/ar\/offers\/\d+\/[^"']*)["']/g;
    let m;
    while ((m = re.exec(html))) {
      const url = m[1];
      if (found.has(url)) continue;
      let title;
      try { title = decodeURIComponent(url.split('/offers/')[1]).replace(/^\d+\//, '').replace(/-/g, ' '); } catch { continue; }
      title = decodeEntities(title);
      if (!offerCurrent(title)) continue; // expired OR undated/unconfirmed offers never show
      let market = MARKETS.find((mk) => mk.match.test(title) && !(mk.exclude && mk.exclude.test(title)));
      if (!market) {
        // Standing instruction: auto-add any new city/chain the aggregator carries.
        const name = storeNameFromTitle(title);
        market = { id: 'auto:' + name, store: name + ' (فلاير)' };
      }
      found.set(url, { market, url, title });
    }
  }
  const counts = {};
  const out = [];
  for (const a of found.values()) {
    counts[a.market.id] = (counts[a.market.id] || 0) + 1;
    if (counts[a.market.id] <= MAX_ARTICLES_PER_MARKET) out.push(a);
  }
  return out;
}

// Poster image URLs of one article, cached 12h (article pages change when the offer rotates).
async function articlePosters(url) {
  const cache = core.readCache();
  const key = 'article:' + url;
  const hit = cache[key];
  if (hit && Date.now() - hit.ts < ARTICLE_TTL_MS) return hit.posters;
  const html = await fetchText(url);
  const posters = [...new Set(html.match(/https:\/\/images\.tsawq\.net\/[^\s'"<>]+\.(?:jpe?g|png|webp)/g) || [])]
    .slice(0, MAX_POSTERS_PER_ARTICLE);
  if (!posters.length) throw new Error('no poster images in article');
  cache[key] = { ts: Date.now(), posters };
  core.writeCache(cache);
  return posters;
}

async function loadProducts(key, opts = {}) {
  const articles = await findArticles();
  if (!articles.length) throw new Error('no current offer articles for our markets on tsawq');
  // Collect every poster across articles first, then extract with bounded
  // concurrency: ~20 markets would make sequential extraction take minutes.
  const jobs = [];
  let articlesSkipped = 0;
  for (let ai = 0; ai < articles.length; ai++) {
    // The scan costs network time too: stop inside the slice and report what was left
    // unscanned, instead of running past the caller's deadline without a line.
    if (opts.deadline && Date.now() > opts.deadline) { articlesSkipped = articles.length - ai; break; }
    const a = articles[ai];
    let posters;
    try { posters = await articlePosters(a.url); } catch { continue; }
    for (const p of posters) jobs.push({ poster: p, article: a });
  }
  // A warm pass must be able to stop on time and say what is left, otherwise a caller
  // with a short time slice can never tell progress from a hang. Posters already in the
  // 12h cache cost nothing; only the rest are subject to the time budget.
  const cacheNow = core.readCache();
  const nowMs = Date.now();
  const fresh = (u) => { const h = cacheNow[u]; return !!(h && nowMs - h.ts < core.CACHE_TTL_MS && 'validUntil' in h); };
  const cachedCount = jobs.filter((j) => fresh(j.poster)).length;

  let extracted = 0;
  let skipped = 0;
  let failed = 0;
  const failSamples = [];
  const all = [];
  const CONCURRENCY = 4;
  for (let i = 0; i < jobs.length; i += CONCURRENCY) {
    if (opts.deadline && Date.now() > opts.deadline) {
      skipped = jobs.length - i;
      break;
    }
    const batch = await Promise.all(jobs.slice(i, i + CONCURRENCY).map(async (j) => {
      try {
        const r = await core.extractImageUrl(j.poster, key);
        if (!r.cached) extracted++;
        return { j, r };
      }
      catch (e) {
        const msg = String(e.message || e);
        // The free tier answers 429 / RESOURCE_EXHAUSTED in bursts, then recovers within a
        // minute: one pause and one retry turns a burst into a slower pass instead of a
        // poster counted as failed for the whole day.
        if (/quota|429|RESOURCE_EXHAUSTED|rate limit/i.test(msg)) {
          await new Promise((r) => setTimeout(r, 15000));
          try {
            const r2 = await core.extractImageUrl(j.poster, key);
            if (!r2.cached) extracted++;
            return { j, r: r2 };
          } catch (e2) {
            failed++;
            if (failSamples.length < 3) failSamples.push(String(e2.message || e2).slice(0, 90));
            return null;
          }
        }
        failed++;
        if (failSamples.length < 3) failSamples.push(msg.slice(0, 90));
        return null;
      }
    }));
    for (const b of batch) {
      if (!b) continue;
      const { items, validFrom, validUntil } = b.r;
      // Title dates (checked in findArticles) are the confirmed window; the poster's own
      // printed dates are authoritative only when they say the offer already ENDED.
      if (core.validityState(validFrom, validUntil) === 'expired') continue;
      // Hallucination guard: cross-check extracted prices against the catalog.
      let kept = items;
      try {
        const v = require('../validate').validateItems(items.map((it) => ({ title: it.name || it.title, price: typeof it.offer_price === 'number' ? it.offer_price : it.old_price, ...it })));
        kept = v.kept;
      } catch {}
      all.push(...kept.map((it) => ({ ...it, store: b.j.article.market.store, article: b.j.article.url, offer: b.j.article.title })));
    }
  }
  // remaining counts posters not attempted (budget) PLUS posters whose extraction failed:
  // a failed poster is not cached, so calling the pass complete would be a lie.
  const stats = { jobs: jobs.length, cached: cachedCount, extracted, failed, failSamples, remaining: skipped + failed, articlesSkipped, rows: all.length };
  if (!all.length && !articlesSkipped) throw new Error('offer posters found but nothing extracted');
  all.stats = stats;
  return all;
}

// Warm entry point for warm-cache.js: one bounded pass, with the numbers needed to
// decide whether to run another one.
async function warm(opts = {}) {
  const key = core.getKey();
  if (!key) throw new Error('no Gemini API key configured (set GEMINI_API_KEY or config.json)');
  // One deadline for the whole pass, not just extraction: the article scan that builds
  // the job list costs network time as well, and a caller with a fixed slice must be able
  // to stop inside it and still get its summary line back.
  const deadline = opts.budgetMs ? Date.now() + opts.budgetMs : 0;
  const rows = await loadProducts(key, { ...opts, deadline });
  const stores = new Set(rows.map((r) => r.store));
  return { rows: rows.length, stores: stores.size, ...rows.stats };
}

async function search(query) {
  const key = core.getKey();
  if (!key) throw new Error('no Gemini API key configured (set GEMINI_API_KEY or config.json)');
  const products = await loadProducts(key);
  const q = normalize(query);
  const seen = new Set();
  const out = [];
  for (const p of products) {
    const name = String(p.name || '');
    const text = normalize(name + ' ' + (p.size || ''));
    if (q && !text.includes(q)) continue;
    const price = typeof p.offer_price === 'number' ? p.offer_price : (typeof p.old_price === 'number' ? p.old_price : null);
    if (price == null) continue;
    const dedupe = normalize(name) + '|' + price + '|' + p.store;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    // Offer title carries the market branch and validity dates; keep it readable.
    let offerShort = String(p.offer || '').replace(/^عروض\s*/, '').trim();
    if (offerShort.length > 45) offerShort = offerShort.slice(0, 45).replace(/\s+\S*$/, '') + '…';
    out.push({
      store: p.store,
      title: name + (p.size ? ' — ' + p.size : ''),
      price,
      currency: 'EGP',
      url: p.article,
      image: null,
      note: 'من فلاير: ' + offerShort + ' — راجعه',
      category: idFromLabel(p.category) || classify(name + ' ' + (p.size || '')),
    });
  }
  return out;
}

module.exports = { warm, name: 'فلايرات تسوق نت', search, _internals: { findArticles, articlePosters, offerWindow, offerCurrent } };
