// status.js — pipeline health ledger. Every scheduled run records itself here;
// /api/health reads it so the app can say "prices verified X ago" honestly and
// shout when a run silently failed (the zero-involvement killer).
//
// status.json shape:
// {
//   runs: { snapshot: {at, ok, errors, detail}, catalog: {...}, warm: {...}, canonical: {...} },
//   sources: { <storeKey>: {count, at} }   // from the catalog's per-store files
// }

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'status.json');

function read() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { runs: {}, sources: {} }; }
}

function write(s) {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 1));
  fs.renameSync(tmp, FILE);
}

// record('snapshot', { ok: true, errors: [...], detail: '...' })
function record(run, info) {
  const s = read();
  s.runs = s.runs || {};
  s.runs[run] = Object.assign({ at: new Date().toISOString(), ok: true }, info);
  write(s);
}

// recordSource('spinneys', 9994) — catalog refreshes call this per store
function recordSource(storeKey, count) {
  const s = read();
  s.sources = s.sources || {};
  s.sources[storeKey] = { count, at: new Date().toISOString() };
  write(s);
}

module.exports = { read, record, recordSource };
