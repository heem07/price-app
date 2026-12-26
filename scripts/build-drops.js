// Builds dist/drops.json: the offers whose price went DOWN since the previous
// published measurement.
//
// "نزل السعر" is not "أرخص سعر" (owner, 2026-12-17): an item can drop and still
// not be the cheapest anywhere, and this section must never mix the two. So it
// compares the same product at the same store, this run against the last
// published bundle, and reports the difference in pounds.
//
// Rules the section depends on:
//   - a price with no confirmation date does not belong here at all;
//   - a re-read of the same snapshot is not a drop, so the new date must be
//     later than the old one;
//   - the section is built from the whole catalogue here, because the phone
//     only downloads home.json and must never pull the full prices.json.
const fs = require('fs');
const path = require('path');

function loadOld(distDir) {
  const candidates = [path.join(distDir, 'old-prices.json'), 'prices.json'];
  for (const f of candidates) {
    try {
      const d = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (d && Array.isArray(d.products)) return { data: d, from: f };
    } catch (e) { /* try the next candidate */ }
  }
  return null;
}

function buildDrops(fresh, old, opts) {
  opts = opts || {};
  const cap = opts.cap || 300;
  const oldByTitle = new Map();
  for (const p of (old && old.products) || []) oldByTitle.set(p.t, p);
  const items = [];
  let compared = 0, skippedNoDate = 0, skippedStale = 0, skippedImplausible = 0;
  for (const p of (fresh && fresh.products) || []) {
    const op = oldByTitle.get(p.t);
    if (!op) continue;
    const oldByStore = new Map();
    for (const o of op.o || []) oldByStore.set(o.st, o);
    for (const o of p.o || []) {
      const prev = oldByStore.get(o.st);
      if (!prev) continue;
      compared++;
      const now = Number(o.p), before = Number(prev.p);
      if (!(now > 0) || !(before > 0) || !(before > now)) continue;
      if (!o.seen) { skippedNoDate++; continue; }
      if (prev.seen && String(o.seen) <= String(prev.seen)) { skippedStale++; continue; }
      // A price that "fell" by more than half is a data error, not a sale: on
      // 2026-12-17 one store's old bundle carried prices scaled by 1000 (a PC case
      // "dropped" 1,066,601 EGP). Showing that to a shopper is worse than showing
      // nothing, so an implausible step is dropped, not displayed.
      if (before > now * 2.2) { skippedImplausible++; continue; }
      const d = Math.round((before - now) * 100) / 100;
      if (!(d > 0)) continue;
      items.push({ t: p.t, st: o.st, p: now, pp: before, d, seen: o.seen, c: p.c || '', u: o.u || '' });
    }
  }
  items.sort((a, b) => b.d - a.d || (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  return { count: items.length, items: items.slice(0, cap), compared, skippedNoDate, skippedStale, skippedImplausible };
}

function main() {
  const DIST = 'dist';
  const fresh = JSON.parse(fs.readFileSync(path.join(DIST, 'prices.json'), 'utf8'));
  const old = loadOld(DIST);
  if (!old) {
    console.log('::warning::no previous prices to compare against; drops.json not written');
    return;
  }
  const r = buildDrops(fresh, old.data);
  const out = {
    schema: 1,
    built: new Date().toISOString(),
    comparedWith: old.from,
    // The date of the bundle the comparison is against. The section says "مقارنة
    // بآخر قياس" and names this date, because a first run compares against an old
    // bundle and that is not "today's offers" (owner, 2026-12-17).
    baseline: (old.data && old.data.built) || null,
    count: r.count,
    items: r.items,
  };
  fs.writeFileSync(path.join(DIST, 'drops.json'), JSON.stringify(out));
  console.log('drops: ' + r.count + ' offers dropped (' + r.items.length + ' kept, cap 300) from ' +
    old.from + '; compared ' + r.compared + ' offers, skipped ' + r.skippedNoDate +
    ' without a confirmation date, ' + r.skippedStale + ' not newer than the old measurement, ' +
    r.skippedImplausible + ' implausible (more than 55% off, treated as a data error)');
}

if (require.main === module) main();
module.exports = { buildDrops, loadOld };
