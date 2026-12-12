// Warms the flyer cache: one tsawq search triggers article discovery + Gemini
// extraction for anything stale (cache refreshes every 12h through loadProducts).
// Needs GEMINI_API_KEY in env (or config.json). Run after the daily snapshot.
const tsawq = require('./adapters/tsawq-flyers');

// Every pass writes one line so the free Gemini quota can be measured against a normal
// day of posters instead of guessed: how many were needed, how many the quota allowed,
// and whether the day ended complete.
function logQuota(s) {
  try {
    const line = JSON.stringify({ at: new Date().toISOString(), ...s, failSamples: undefined, firstError: (s.failSamples || [])[0] || null });
    require('fs').appendFileSync(require('path').join(__dirname, 'docs', 'flyer-quota-log.jsonl'), line + '\n');
  } catch {}
}

(async () => {
  try {
    const budgetMs = parseInt(process.env.WARM_BUDGET_MS || '80000', 10);
    const s = await tsawq.warm({ budgetMs });
    logQuota(s);
    if (s.remaining === 0) {
      console.log(`flyer cache warm: ${s.rows} offer rows across ${s.stores} stores`);
      require('./status').record('warm', { ok: true, detail: `${s.rows} offer rows across ${s.stores} stores` });
    } else {
      console.log(`flyer warm progress: ${s.extracted} posters extracted this pass, ${s.cached} already cached, ${s.failed} failed, ${s.remaining} left, ${s.articlesSkipped || 0} articles not scanned — run again to continue`);
      if (s.failSamples && s.failSamples.length) console.log('  failures: ' + s.failSamples.join(' | '));
      require('./status').record('warm', { ok: true, detail: `partial: ${s.remaining} posters left` });
    }
  } catch (e) {
    console.log('flyer warm failed: ' + e.message);
    require('./status').record('warm', { ok: false, errors: [String(e.message || e)] });
    process.exitCode = 1;
  }
})();
