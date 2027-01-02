// scripts/match-gap.js — measures cross-store matching and lists near-miss pairs.
// Usage: node scripts/match-gap.js [minJ] [maxJ] [limit]
// Reads products-db/*.json + canonical-db.json (run canonical.js first).
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { normalize, parseSize } = require(path.join(ROOT, 'units'));
const { bridge } = require(path.join(ROOT, 'brand-aliases'));

const minJ = parseFloat(process.argv[2] || '0.35');
const maxJ = parseFloat(process.argv[3] || '0.55');
const limit = parseInt(process.argv[4] || '40', 10);

function trigrams(s) {
  const t = '  ' + s + '  ';
  const set = new Set();
  for (let i = 0; i < t.length - 2; i++) set.add(t.slice(i, i + 3));
  return set;
}
function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

const canon = JSON.parse(fs.readFileSync(path.join(ROOT, 'canonical-db.json'), 'utf8'));
const cidOf = new Map();
for (const p of canon.products) for (const o of p.offers) cidOf.set(o.store + '|' + o.id, p.cid);

const rows = [];
for (const f of fs.readdirSync(path.join(ROOT, 'products-db'))) {
  if (!f.endsWith('.json') || f.startsWith('_')) continue;
  const store = f.replace(/\.json$/, '');
  let db;
  try { db = JSON.parse(fs.readFileSync(path.join(ROOT, 'products-db', f), 'utf8')); } catch { continue; }
  for (const [id, p] of Object.entries(db.products || {})) {
    const norm = bridge(normalize(p.t || ''));
    if (!norm) continue;
    const size = parseSize(p.t || '');
    rows.push({ store, id, title: p.t, norm, base: size ? size.base : null, grams: size ? size.qty : null });
  }
}

// baseline
const groups = new Map();
for (const r of rows) {
  const cid = cidOf.get(r.store + '|' + r.id);
  if (!cid) continue;
  if (!groups.has(cid)) groups.set(cid, new Set());
  groups.get(cid).add(r.store);
}
let multi = 0, inMulti = 0;
for (const [cid, stores] of groups) if (stores.size > 1) { multi++; inMulti += 0; }
const listingsPerCid = new Map();
for (const p of canon.products) listingsPerCid.set(p.cid, p.offers.length);
let inMultiListings = 0;
for (const [cid, stores] of groups) if (stores.size > 1) inMultiListings += listingsPerCid.get(cid) || 0;

console.log('listings total:      ' + rows.length);
console.log('canonical products:  ' + canon.products.length);
console.log('multi-store groups:  ' + multi);
console.log('listings in multi:   ' + inMultiListings + ' (' + ((inMultiListings / rows.length) * 100).toFixed(2) + '%)');

// near-miss pairs inside the same size block, different stores, not already merged
const buckets = new Map();
for (const r of rows) {
  if (!r.base) continue;
  const k = r.base + ':' + r.grams;
  if (!buckets.has(k)) buckets.set(k, []);
  buckets.get(k).push(r);
}
const pairs = [];
for (const [k, list] of buckets) {
  if (list.length < 2 || list.length > 120) continue;
  const withTri = list.map((r) => ({ ...r, tri: trigrams(r.norm) }));
  for (let i = 0; i < withTri.length; i++) {
    for (let j = i + 1; j < withTri.length; j++) {
      const a = withTri[i], b = withTri[j];
      if (a.store === b.store) continue;
      const ca = cidOf.get(a.store + '|' + a.id), cb = cidOf.get(b.store + '|' + b.id);
      if (ca && cb && ca === cb) continue;
      const jj = jaccard(a.tri, b.tri);
      if (jj >= minJ && jj < maxJ) pairs.push({ j: jj, a, b });
    }
  }
}
pairs.sort((x, y) => y.j - x.j);
console.log('\nnear-miss pairs (' + minJ + '..' + maxJ + '): ' + pairs.length);
for (const p of pairs.slice(0, limit)) {
  console.log('\n' + p.j.toFixed(3) + '  [' + p.a.base + ' ' + p.a.grams + ']');
  console.log('   ' + p.a.store + ': ' + (p.a.title || '').slice(0, 90));
  console.log('   ' + p.b.store + ': ' + (p.b.title || '').slice(0, 90));
}
