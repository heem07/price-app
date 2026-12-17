// Build the phone's search index from the MERGED catalogue.
//
// Why this is a separate step: publish.js builds the index from the crawl only, and
// scripts/merge-data.js runs after it and adds back every product the crawl did not
// reach. An index built before the merge would be missing those products, so a search
// would silently return nothing for a product the app already shows on the home screen.
// This script reads dist/prices.json after the merge and writes:
//   dist/idx/iXX.json      index shard  [name, id, size]
//   dist/idx/all.json      one combined index [name, id, size, shard, pos]
//   dist/idx/manifest.json shard letter -> number
//   dist/dat/dXX.json      product details for the same shard, in the same order
// No prices are invented here: every row is a slice of dist/prices.json.
const fs = require('fs');
const path = require('path');

const DIST = process.env.DIST_DIR || 'dist';
const PRICES = path.join(DIST, 'prices.json');

const NORMIDX = (s) => (s || '').toLowerCase()
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/[\u064B-\u0652]/g, '').replace(/\s+/g, ' ').trim();
const shardOf = (n) => {
  const c = (n || '#').charAt(0);
  return /[a-z0-9\u0621-\u064A]/.test(c) ? c : '_';
};
const sizeKey = (p) => {
  if (!p.s || !(p.s.qty > 0)) return '';
  const base = p.s.base === 'g' ? 'g' : (p.s.base === 'ml' ? 'ml' : String(p.s.base || ''));
  return String(Math.round(p.s.qty * 1000) / 1000) + base;
};

function main() {
  const data = JSON.parse(fs.readFileSync(PRICES, 'utf8'));
  const products = data.products || [];
  if (!products.length) {
    console.log('::error::no products in ' + PRICES);
    process.exit(1);
  }

  const shards = new Map();
  products.forEach((p, i) => {
    const nm = NORMIDX(p.t);
    const k = shardOf(nm);
    if (!shards.has(k)) shards.set(k, []);
    shards.get(k).push([nm, i, sizeKey(p)]);
  });

  const idxDir = path.join(DIST, 'idx');
  const datDir = path.join(DIST, 'dat');
  fs.rmSync(idxDir, { recursive: true, force: true });
  fs.rmSync(datDir, { recursive: true, force: true });
  fs.mkdirSync(idxDir, { recursive: true });
  fs.mkdirSync(datDir, { recursive: true });

  const manifest = {};
  const allIdx = [];
  let idxBytes = 0, datBytes = 0, n = 0;
  for (const [k, arr] of shards) {
    const num = String(++n).padStart(2, '0');
    manifest[k] = num;
    // One letter shard has to be enough to draw cards on its own: the cheapest offer and
    // the display title travel in it. Row order is the same as the details shard, so the
    // position in this array is the position in dNN.json.
    const rich = arr.map((row, pos) => {
      const prod = products[row[1]];
      let best = null;
      for (const o of (prod && prod.o) || []) {
        if (!(typeof o.p === 'number' && o.p > 0)) continue;
        if (!best || o.p < best.p) best = o;
      }
      return [row[0], row[1], row[2],
        best ? best.p : 0, best ? best.st : '', best ? (best.f || '') : '', best ? (best.seen || '') : '',
        (prod && prod.t) || row[0]];
    });
    const ibody = JSON.stringify(rich);
    const dbody = JSON.stringify(arr.map(([, id]) => products[id]));
    fs.writeFileSync(path.join(idxDir, 'i' + num + '.json'), ibody);
    fs.writeFileSync(path.join(datDir, 'd' + num + '.json'), dbody);
    idxBytes += Buffer.byteLength(ibody);
    datBytes += Buffer.byteLength(dbody);
    arr.forEach((row, pos) => {
      // The first screen has to draw without touching a shard, so the cheapest offer
      // travels inside the index: price, store, freshness flag and the date it was seen.
      // A price is only ever the one the card would show - never a computed one.
      const prod = products[row[1]];
      let best = null;
      for (const o of (prod && prod.o) || []) {
        if (!(typeof o.p === 'number' && o.p > 0)) continue;
        if (!best || o.p < best.p) best = o;
      }
      // The display title travels too: the index name is normalised (lower case, no
      // diacritics) and a card has to show the name the store published.
      allIdx.push([row[0], row[1], row[2], num, pos,
        best ? best.p : 0, best ? best.st : '', best ? (best.f || '') : '', best ? (best.seen || '') : '',
        (prod && prod.t) || row[0]]);
    });
  }
  fs.writeFileSync(path.join(idxDir, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(idxDir, 'all.json'), JSON.stringify(allIdx));

  console.log('index: ' + products.length + ' products, ' + shards.size + ' shards, idx '
    + Math.round(idxBytes / 1024) + ' KB + dat ' + Math.round(datBytes / 1024) + ' KB, all.json '
    + Math.round(fs.statSync(path.join(idxDir, 'all.json')).size / 1024) + ' KB, from '
    + (data.built || 'unknown build'));
}

if (require.main === module) main();
module.exports = { NORMIDX, shardOf, sizeKey };
