// Daily price snapshot — the seed for price history, yesterday-arrows and
// "good price?" verdicts (Fattuta-style features need weeks of stored data).
// Run once a day:  node snapshot.js   (or snapshot.bat / Windows Task Scheduler)
// Writes history/YYYY-MM-DD.json — same-day reruns overwrite, so it is safe
// to schedule loosely. No network beyond the same public sources the app uses.

const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const HISTORY_DIR = path.join(ROOT, 'history');
const CACHE_FILE = path.join(ROOT, 'flyers-cache.json');
const WATCHLIST = require('./watchlist.json');

// Live grocery adapters (regular prices). B.TECH is appliances — excluded from
// the staples watchlist; Raneen is rate-limited and stays off by design.
// Amazon.eg is back in the pipeline per user request 2026-11-26 08:45: he wants
// it included even if flaky. Failures are already isolated: each store/item
// search runs in its own try/catch below, so Amazon can fail alone without
// stopping the rest of the snapshot.
const LIVE = [
  { key: 'spinneys',  mod: './adapters/spinneys' },
  { key: 'amazon',    mod: './adapters/amazon' },
  { key: 'seoudi',    mod: './adapters/seoudi' },
  { key: 'gourmet',   mod: './adapters/gourmet' },
  { key: 'awadserag', mod: './adapters/awadserag' },
  { key: 'elghazawy', mod: './adapters/elghazawy' },
];

const TOP_N = 3; // keep the 3 best matches per store per item, so later matching stays flexible

// Stores that answer automated traffic with a refusal page. One probe a day tells us
// whether it reopened; asking ten times is noise for us and load for them.
const PROBE_ONCE = new Set(['amazon']);

function dateKey(d) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function trim(item) {
  return {
    title: item.title || item.name || null,
    price: item.price != null ? item.price : (item.offer_price != null ? item.offer_price : null),
    oldPrice: item.old_price != null ? item.old_price : null,
    url: item.url || null,
  };
}

async function snapshotLive(errors) {
  const live = {};
  for (const { key, mod } of LIVE) {
    let adapter;
    try { adapter = require(mod); } catch (e) { errors.push(`${key}: load failed: ${e.message}`); continue; }
    const perStore = {};
    let refused = false;
    for (const w of WATCHLIST) {
      if (refused) break;
      let items = [];
      try {
        items = await adapter.search(w.ar);
        if ((!items || items.length === 0) && w.en) items = await adapter.search(w.en);
      } catch (e) {
        errors.push(`${key}/${w.id}: ${e.message}`);
        // One refusal is the answer for the whole store today: stop probing the rest.
        if (PROBE_ONCE.has(key)) {
          refused = true;
          errors.push(`${key}: stopped after the first refusal, rest of the watchlist skipped`);
        }
        continue;
      }
      if (items && items.length) perStore[w.id] = items.slice(0, TOP_N).map(trim);
    }
    live[adapter.name || key] = perStore;
  }
  return live;
}

function snapshotFlyers() {
  // Archive whatever the flyer cache currently holds (it refreshes every 12h
  // through the app); each entry keeps its own confirmed validity dates.
  try {
    const cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    const out = {};
    for (const [k, v] of Object.entries(cache)) {
      if (!v || !Array.isArray(v.items) || v.items.length === 0) continue;
      out[k] = { validFrom: v.validFrom || null, validUntil: v.validUntil || null, items: v.items };
    }
    return out;
  } catch {
    return {};
  }
}

(async () => {
  const now = new Date();
  const day = dateKey(now);
  const errors = [];
  const live = await snapshotLive(errors);
  const flyers = snapshotFlyers();

  fs.mkdirSync(HISTORY_DIR, { recursive: true });
  const file = path.join(HISTORY_DIR, `${day}.json`);
  const payload = {
    date: day,
    capturedAt: now.toISOString(),
    live,
    flyers,
    errors,
  };
  fs.writeFileSync(file, JSON.stringify(payload));

  const liveStores = Object.keys(live).length;
  const livePrices = Object.values(live).reduce((n, s) => n + Object.keys(s).length, 0);
  console.log(`snapshot ${day}: ${liveStores} live stores, ${livePrices} watchlist prices, ${Object.keys(flyers).length} flyer sets, ${errors.length} errors -> ${file}`);
  if (errors.length) console.log('errors: ' + errors.join(' | '));
  // Health ledger: /api/health reads this to show "verified X ago" and to flag
  // a silently-broken pipeline instead of letting stale prices look fresh.
  require('./status').record('snapshot', {
    ok: errors.length === 0,
    errors,
    detail: `${liveStores} live stores, ${livePrices} watchlist prices, ${Object.keys(flyers).length} flyer sets`,
  });
})();
