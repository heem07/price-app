// Acceptance check for price freshness. Synthetic, no network.
//
//   node scripts/accept-freshness.js
//
// The three things that must hold:
//   1. a carried product keeps its own checked date through a new catalog publish
//   2. a product that came back from the store gets the new date
//   3. a failed or empty response never promotes a saved price to "live"
const fs = require('fs');
const os = require('os');
const path = require('path');
const { mergeData } = require('./merge-data');
const { upsert } = require('../db-upsert');

let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log('PASS  ' + name);
  } else {
    failures++;
    console.log('FAIL  ' + name + (detail ? '  -> ' + detail : ''));
  }
}

function offer(store, price, seen, snap) {
  const o = { st: store, p: price, u: 'https://example.test/' + store };
  if (seen) o.seen = seen;
  if (snap) o.snap = snap;
  return o;
}

// ---- 3. the crawler: an empty (failed) response must not touch anything
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-'));
const found = [{ id: 'a1', title: 'زيت ١ لتر', price: 100, url: 'u1' }];
upsert(dir, 'store-x', found, '2026-12-01');
let db = JSON.parse(fs.readFileSync(path.join(dir, 'store-x.json'), 'utf8'));
check('checked product gets the date of the successful fetch', db.products.a1.last === '2026-12-01', db.products.a1.last);

upsert(dir, 'store-x', [], '2026-12-05');
db = JSON.parse(fs.readFileSync(path.join(dir, 'store-x.json'), 'utf8'));
check('failed/empty response leaves the checked date alone', db.products.a1.last === '2026-12-01', db.products.a1.last);
check('failed/empty response leaves the price alone', db.products.a1.price === 100, String(db.products.a1.price));

upsert(dir, 'store-x', [{ id: 'a1', title: 'زيت ١ لتر', price: 95, url: 'u1' }], '2026-12-05');
db = JSON.parse(fs.readFileSync(path.join(dir, 'store-x.json'), 'utf8'));
check('a later successful fetch moves the date and the price', db.products.a1.last === '2026-12-05' && db.products.a1.price === 95, db.products.a1.last + '/' + db.products.a1.price);

// ---- 1 + 2. the merge: carried keeps its date, checked takes the new one
const oldFile = {
  schema: 1,
  built: '2026-12-01T00:00:00.000Z',
  verified: '2026-12-01T00:00:00.000Z',
  count: 3,
  products: [
    { t: 'زيت ١ لتر', s: null, o: [offer('store-x', 100, '2026-12-01', '2026-12-01T06:00:00.000Z')] },
    { t: 'أرز ٥ كيلو', s: null, o: [offer('store-y', 250, '2026-12-01', '2026-12-01T06:00:00.000Z')] },
    { t: 'سكر ١ كيلو', s: null, o: [{ st: 'store-z', p: 40, u: 'https://example.test/z' }] },
  ],
};
const freshFile = {
  schema: 1,
  built: '2026-12-05T09:00:00.000Z',
  verified: '2026-12-05T09:00:00.000Z',
  count: 1,
  products: [{ t: 'زيت ١ لتر', s: null, o: [offer('store-x', 95, '2026-12-05', '2026-12-05T09:00:00.000Z')] }],
};

const { out, carried, crawled } = mergeData(freshFile, oldFile, { syncedAt: '2026-12-05T09:05:00.000Z' });
const byTitle = new Map(out.products.map((p) => [p.t, p]));

check('crawl reached one product', crawled === 1, String(crawled));
check('two products carried over', carried === 2, String(carried));
check('checked product takes the new date', byTitle.get('زيت ١ لتر').o[0].seen === '2026-12-05', byTitle.get('زيت ١ لتر').o[0].seen);
check('checked product takes the new price', byTitle.get('زيت ١ لتر').o[0].p === 95, String(byTitle.get('زيت ١ لتر').o[0].p));
check('carried product keeps its old date', byTitle.get('أرز ٥ كيلو').o[0].seen === '2026-12-01', byTitle.get('أرز ٥ كيلو').o[0].seen);
check('carried product keeps its old snapshot', byTitle.get('أرز ٥ كيلو').o[0].snap === '2026-12-01T06:00:00.000Z', byTitle.get('أرز ٥ كيلو').o[0].snap);
check('an offer that never had a date does not get one', !('seen' in byTitle.get('سكر ١ كيلو').o[0]), JSON.stringify(byTitle.get('سكر ١ كيلو').o[0]));
check('catalog sync time is the publish time, not the crawl time', out.syncedAt === '2026-12-05T09:05:00.000Z', out.syncedAt);
check('freshness summary counts the dates it found', out.freshness.newestSeen === '2026-12-05' && out.freshness.oldestSeen === '2026-12-01' && out.freshness.offersWithoutDate === 1, JSON.stringify(out.freshness));

// ---- carried through a second publish keeps the same date
const second = mergeData(
  { schema: 1, built: '2026-12-06T09:00:00.000Z', verified: '2026-12-06T09:00:00.000Z', count: 0, products: [] },
  out,
  { syncedAt: '2026-12-06T09:05:00.000Z' }
);
const secondByTitle = new Map(second.out.products.map((p) => [p.t, p]));
check('a product carried twice still shows its own date', secondByTitle.get('أرز ٥ كيلو').o[0].seen === '2026-12-01', secondByTitle.get('أرز ٥ كيلو').o[0].seen);
check('nothing is lost when the crawl reaches nothing', second.out.count === 3, String(second.out.count));

console.log(failures ? '\n' + failures + ' FAILED' : '\nall freshness checks passed');
process.exit(failures ? 1 : 0);
