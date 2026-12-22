// Keeps every product the app already had. The crawl's own entries win, and any
// product the crawl did not reach this run is carried over from the previous
// prices.json, so a short crawl never shrinks the catalog.
//
// Freshness rule (2026-12-05): a carried product keeps the date it was last
// checked. The merge never writes a date onto an offer, so nothing inherits the
// date of the run it merely survived. Catalog sync time (syncedAt) is a separate
// fact from price freshness (per-offer seen / snap).
const fs = require('fs');
// A carried product comes from an older bundle and may predate the shelf field. Its shelf
// is still knowable from the stores that sell it, so it is filled here rather than left
// unreachable from every shelf until the crawl happens to reach it again.
const { shelfForOffers } = require('../shelves');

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
  // Shelf counts are recomputed over the merged set: a product carried over from the
  // previous file may not know its shelf yet, and a count that ignores that would lie.
  const shelfList = fresh.shelfList || [];
  const shelves = {};
  for (const sh of shelfList) shelves[sh.id] = 0;
  let shelved = 0;
  let backfilled = 0;
  for (const p of products) {
    if (!p.c) {
      p.c = shelfForOffers((p.o || []).map((o) => ({ store: o.st })));
      if (p.c) backfilled++;
    }
    if (!p.c) continue;
    shelves[p.c] = (shelves[p.c] || 0) + 1;
    shelved++;
  }
  const out = {
    schema: fresh.schema || 1,
    built: fresh.built,
    verified: fresh.verified,
    syncedAt,
    count: products.length,
    freshness: summarize(products, today),
    shelves,
    shelfList,
    products,
  };
  return { out, carried, crawled: (fresh.products || []).length, shelved, backfilled };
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
  const { out, carried, crawled, shelved, backfilled } = mergeData(fresh, old);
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
      shelves: out.shelves,
      shelfList: out.shelfList,
    })
  );
  console.log('merged: crawl=' + crawled + ' carried=' + carried + ' total=' + out.count + ' shelved=' + shelved + ' (backfilled ' + backfilled + ')');
  console.log('shelves: ' + JSON.stringify(out.shelves));
  console.log('freshness: ' + JSON.stringify(out.freshness));
}

if (require.main === module) main();
module.exports = { mergeData, summarize };
