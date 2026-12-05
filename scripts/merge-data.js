// Keeps every product the app already had. The crawl's own entries win, and any
// product the crawl did not reach this run is carried over from the previous
// prices.json, so a short crawl never shrinks the catalog.
//
// Freshness rule (2026-12-05): a carried product keeps the date it was last
// checked. The merge never writes a date onto an offer, so nothing inherits the
// date of the run it merely survived. Catalog sync time (syncedAt) is a separate
// fact from price freshness (per-offer seen / snap).
const fs = require('fs');

function summarize(products, today) {
  let newest = null, oldest = null, withDate = 0, withoutDate = 0, todayCount = 0;
  for (const p of products) {
    for (const o of p.o || []) {
      const d = o.seen || null;
      if (!d) { withoutDate++; continue; }
      withDate++;
      if (!newest || d > newest) newest = d;
      if (!oldest || d < oldest) oldest = d;
      if (today && d === today) todayCount++;
    }
  }
  return { newestSeen: newest, oldestSeen: oldest, offersWithDate: withDate, offersWithoutDate: withoutDate, checkedToday: todayCount };
}

function mergeData(fresh, old, opts) {
  opts = opts || {};
  const syncedAt = opts.syncedAt || new Date().toISOString();
  const byKey = new Map();
  for (const p of fresh.products || []) byKey.set(p.t, p);
  let carried = 0;
  for (const p of (old && old.products) || []) {
    if (!byKey.has(p.t)) {
      byKey.set(p.t, p);
      carried++;
    }
  }
  const products = [...byKey.values()];
  const today = syncedAt.slice(0, 10);
  const out = {
    schema: fresh.schema || 1,
    built: fresh.built,
    verified: fresh.verified,
    syncedAt,
    count: products.length,
    freshness: summarize(products, today),
    products,
  };
  return { out, carried, crawled: (fresh.products || []).length };
}

function main() {
  const NEW = 'dist/prices.json';
  const OLD = 'prices.json';
  const fresh = JSON.parse(fs.readFileSync(NEW, 'utf8'));
  let old = { products: [] };
  try {
    old = JSON.parse(fs.readFileSync(OLD, 'utf8'));
  } catch (e) {
    console.log('no previous prices.json, publishing the crawl as it is');
  }
  const { out, carried, crawled } = mergeData(fresh, old);
  fs.writeFileSync(NEW, JSON.stringify(out));
  fs.writeFileSync(
    'dist/version.json',
    JSON.stringify({
      schema: out.schema,
      built: out.built,
      verified: out.verified,
      syncedAt: out.syncedAt,
      count: out.count,
      freshness: out.freshness,
    })
  );
  console.log('merged: crawl=' + crawled + ' carried=' + carried + ' total=' + out.count);
  console.log('freshness: ' + JSON.stringify(out.freshness));
}

if (require.main === module) main();
module.exports = { mergeData, summarize };
