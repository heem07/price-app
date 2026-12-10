// Manual flyer adapter — for shops with NO readable source at all (e.g. Taj Mahal /
// El Naqeeti in Mansoura). The user photographs the paper flyer in the app, the server
// reads it with Gemini, and the products join search results under the shop's name.
// Freshness rule (user's requirement, 2026-11-25): products show ONLY while the validity
// dates printed on the flyer (extracted by Gemini) cover today. Flyers without confirmed
// dates never enter the current ranking; expired ones are dropped. Entries are hard-deleted
// 7 days after upload whatever the dates say (offers go stale).

const fs = require('fs');
const path = require('path');
const { normalize, classify, idFromLabel } = require('../categories');

const FILE = path.join(__dirname, '..', 'manual-flyers.json');
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function readAll() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return []; }
}

function add(entry) {
  const all = readAll();
  all.push(entry);
  fs.writeFileSync(FILE, JSON.stringify(all, null, 1));
}

const { validityState } = require('./flyer-core');

async function search(query) {
  const q = normalize(query);
  const now = Date.now();
  const out = [];
  for (const f of readAll()) {
    if (now - f.ts > MAX_AGE_MS) continue; // hard cleanup: 7 days after upload
    // Only confirmed-current offers show; 'expired' and 'unconfirmed' stay out.
    if (validityState(f.validFrom, f.validUntil) !== 'current') continue;
    const until = new Date(f.validUntil + 'T00:00:00').toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' });
    for (const it of f.items || []) {
      const name = String(it.name || '');
      const text = normalize(name + ' ' + (it.size || ''));
      if (q && !text.includes(q)) continue;
      const price = typeof it.offer_price === 'number' ? it.offer_price : (typeof it.old_price === 'number' ? it.old_price : null);
      if (price == null) continue;
      out.push({
        store: f.store,
        title: name + (it.size ? ' — ' + it.size : ''),
        price,
        currency: 'EGP',
        url: null,
        image: null,
        note: 'فلاير مرفوع يدويًا، العرض ساري حتى ' + until + ' — راجعه',
        category: idFromLabel(it.category) || classify(name + ' ' + (it.size || '')),
      });
    }
  }
  return out;
}

module.exports = { name: 'الفلايرات اليدوية', search, add, readAll, FILE };
