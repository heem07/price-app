// One rule, in one place: a price may only say "checked today" when the check that
// produced it succeeded. The catalog run records failures per shelf
// ("ghazawy rice: HTTP 500"), so a row whose own shelf failed in that run cannot
// carry a today tag even if a date was stamped on it.
function failedPairs(status) {
  const out = new Set();
  const runs = (status && status.runs) || {};
  for (const r of Object.values(runs)) {
    for (const e of (r && r.errors) || []) {
      const m = String(e).match(/^([a-z0-9_-]+)[\/ ]([a-z0-9_-]+):/i);
      if (!m) continue;
      const store = m[1] === 'ghazawy' ? 'elghazawy' : m[1];
      out.add(store + '|' + m[2]);
    }
  }
  return out;
}

// Returns the state the offer is allowed to show.
function demoteFailedShelf(state, offer, failed) {
  if (state !== 'n') return state;
  if (!offer || !offer.cat) return state;
  return failed.has(offer.store + '|' + offer.cat) ? 'o' : state;
}

module.exports = { failedPairs, demoteFailedShelf };
