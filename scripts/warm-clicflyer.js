// Warm the ClicFlyer image cache within a time budget (seconds, default 100); re-run until "remaining 0".
const core = require('../adapters/flyer-core');
const a = require('../adapters/clicflyer-flyers');
const { readBatch } = require('../adapters/flyer-batch');
const budget = (+process.argv[2] || 100) * 1000;
(async () => {
  const t0 = Date.now(), key = core.getKey(), cache = core.readCache();
  const jobs = []; const seen = new Set();
  for (const f of a._internals.manifest()) {
    if (core.validityState(null, f.validUntil) !== 'current') continue;
    for (const img of (f.images || []).slice(0, 16)) {
      if (seen.has(img)) continue; seen.add(img);
      const h = cache[img]; if (h && 'validUntil' in h && Date.now() - h.ts < core.CACHE_TTL_MS) continue;
      jobs.push(img);
    }
  }
  let done = 0, fail = 0, lastErr = '';
  const BATCH = 3;
  for (let i = 0; i < jobs.length && Date.now() - t0 < budget; i += BATCH * 2) {
    const chunks = [jobs.slice(i, i + BATCH), jobs.slice(i + BATCH, i + BATCH * 2)].filter(c => c.length);
    const r = await Promise.all(chunks.map(c => readBatch(c, key).then(x => x.ok, e => { lastErr = e.message; return -c.length; })));
    r.forEach(x => x > 0 ? done += x : fail += -x);
  }
  console.log(`extracted ${done}, failed ${fail}, remaining ${Math.max(0, jobs.length - done)}` + (lastErr ? ' lastErr: ' + lastErr.slice(0, 120) : ''));
})();
