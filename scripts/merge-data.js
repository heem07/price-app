// Keeps every product the app already had. The crawl's own entries win, and any
// product the crawl did not reach this run is carried over from the previous
// prices.json, so a short crawl never shrinks the catalog.
const fs = require('fs');

const NEW = 'dist/prices.json';
const OLD = 'prices.json';

const fresh = JSON.parse(fs.readFileSync(NEW, 'utf8'));
let old = { products: [] };
try {
  old = JSON.parse(fs.readFileSync(OLD, 'utf8'));
} catch (e) {
  console.log('no previous prices.json, publishing the crawl as it is');
}

const byKey = new Map();
for (const p of fresh.products || []) byKey.set(p.t, p);
let carried = 0;
for (const p of old.products || []) {
  if (!byKey.has(p.t)) {
    byKey.set(p.t, p);
    carried++;
  }
}

const products = [...byKey.values()];
const out = {
  schema: fresh.schema || 1,
  built: fresh.built,
  verified: fresh.verified,
  count: products.length,
  products,
};
fs.writeFileSync(NEW, JSON.stringify(out));
fs.writeFileSync(
  'dist/version.json',
  JSON.stringify({ schema: out.schema, built: out.built, verified: out.verified, count: out.count })
);
console.log('merged: crawl=' + (fresh.products || []).length + ' carried=' + carried + ' total=' + out.count);
