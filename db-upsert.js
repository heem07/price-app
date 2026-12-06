// One rule, in one place: a stored price gets a new "checked" date only when the
// product came back in a successful response. A failed, empty or partial response
// leaves what we already have exactly as it was, date included.
const fs = require('fs');
const path = require('path');

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function upsert(dir, storeFile, found, day) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, storeFile + '.json');
  let db = { updated: null, products: {} };
  try { db = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const d = day || todayStr();
  let fresh = 0;
  for (const p of found || []) {
    const cur = db.products[p.id];
    if (cur) {
      cur.t = p.title; cur.price = p.price; cur.old = p.oldPrice; cur.url = p.url; cur.img = p.image || cur.img || null;
      cur.last = d;
      // A store's category can be learned later; an empty answer never erases it.
      if (p.cats && p.cats.length) cur.cats = p.cats;
      cur.ph = cur.ph || {};
      cur.ph[d] = p.price;
    } else {
      db.products[p.id] = { t: p.title, price: p.price, old: p.oldPrice, url: p.url, img: p.image || null, cats: (p.cats && p.cats.length) ? p.cats : null, first: d, last: d, ph: { [d]: p.price } };
      fresh++;
    }
  }
  // An empty list means the request told us nothing: keep the file as it was.
  if ((found || []).length) {
    db.updated = new Date().toISOString();
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, file);
  }
  return { total: Object.keys(db.products).length, fresh, wrote: (found || []).length > 0 };
}

module.exports = { upsert, todayStr };
