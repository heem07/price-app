// scripts/run-latency.js — keeps a factual record of when each data run actually started
// versus when the cron asked for it. GitHub's cron drifts and sometimes drops a slot; the
// point of this file is that the pattern is measured, not remembered.
//
// Usage: node scripts/run-latency.js            (appends new runs to docs/run-latency.jsonl)
//        node scripts/run-latency.js --print    (also prints the table)
const https = require('https');
const fs = require('fs');
const path = require('path');

const REPO = 'heem07/price-app';
const CRONS_UTC = [[3, 0], [19, 0], [19, 30]];  // the scheduled times in the workflow file
const OUT = path.join(__dirname, '..', 'docs', 'run-latency.jsonl');

function getJSON(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'price-app-run-latency', Accept: 'application/vnd.github+json' } }, (res) => {
      let buf = '';
      res.on('data', (c) => (buf += c));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
        try { resolve(JSON.parse(buf)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

// The cron slot a schedule-triggered run was meant for: the latest slot at or before it.
function scheduledSlot(startedAt) {
  const t = new Date(startedAt);
  let best = null;
  for (const dayOffset of [0, -1]) {
    for (const [h, m] of CRONS_UTC) {
      const d = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + dayOffset, h, m, 0));
      if (d <= t && (!best || d > best)) best = d;
    }
  }
  return best;
}

(async () => {
  const data = await getJSON(`https://api.github.com/repos/${REPO}/actions/workflows/data.yml/runs?per_page=30`);
  const known = new Set();
  if (fs.existsSync(OUT)) {
    for (const line of fs.readFileSync(OUT, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { known.add(JSON.parse(line).run_id); } catch (e) {}
    }
  }
  // A row written while its run was still going says in_progress forever, which reads as
  // "maybe it never finished". Refresh those from the API whenever the run is still listed.
  const state = new Map();
  for (const r of data.workflow_runs || []) state.set(r.id, r.conclusion || r.status);
  let rewritten = false;
  const existing = [];
  if (fs.existsSync(OUT)) {
    for (const line of fs.readFileSync(OUT, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let row;
      try { row = JSON.parse(line); } catch (e) { continue; }
      const now = state.get(row.run_id);
      if (now && row.conclusion !== now && ['in_progress', 'queued', 'pending', null].includes(row.conclusion)) {
        row.conclusion = now;
        rewritten = true;
      }
      existing.push(row);
    }
  }
  if (rewritten) fs.writeFileSync(OUT, existing.map((r) => JSON.stringify(r)).join('\n') + '\n');

  const rows = [];
  for (const r of data.workflow_runs || []) {
    if (known.has(r.id)) continue;
    const slot = r.event === 'schedule' ? scheduledSlot(r.created_at) : null;
    rows.push({
      run_id: r.id,
      event: r.event,
      scheduled_at: slot ? slot.toISOString().replace('.000Z', 'Z') : null,
      started_at: r.created_at,
      late_minutes: slot ? Math.round((new Date(r.created_at) - slot) / 60000) : null,
      conclusion: r.conclusion || r.status,
    });
  }
  rows.sort((a, b) => (a.started_at < b.started_at ? -1 : 1));
  for (const row of rows) fs.appendFileSync(OUT, JSON.stringify(row) + '\n');
  console.log(`recorded ${rows.length} new run(s); file now has ${known.size + rows.length} rows`);

  if (process.argv.includes('--print') || rows.length) {
    const all = fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const sched = all.filter((r) => r.event === 'schedule' && r.late_minutes != null);
    for (const r of sched.slice(-8)) {
      console.log(`  ${r.scheduled_at} -> started ${r.started_at} (+${r.late_minutes} min) ${r.conclusion}`);
    }
    if (sched.length) {
      const avg = Math.round(sched.reduce((s, r) => s + r.late_minutes, 0) / sched.length);
      console.log(`scheduled runs recorded: ${sched.length}, average lateness ${avg} min, worst ${Math.max(...sched.map((r) => r.late_minutes))} min`);
    }
  }
})().catch((e) => { console.error('run-latency failed:', e.message); process.exit(1); });
