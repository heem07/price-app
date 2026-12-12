// Shared flyer-image extraction + disk cache, used by the tsawq and manual-flyer adapters.
// Same approach as the verified BIM adapter (24/24 price accuracy on 2026-11-25),
// generalized to jpeg/png/webp and to cache keys of any kind (image URLs, article URLs).
// Freshness rule (user's requirement, 2026-11-25): a flyer's products are shown only while
// the flyer's own confirmed validity range covers today. The model extracts the validity
// dates printed on the flyer (ISO YYYY-MM-DD); flyers without confirmed dates are
// "unconfirmed" and stay out of the current ranking.
// API key comes from env GEMINI_API_KEY or config.json {"gemini_api_key": "..."}.

const fs = require('fs');
const path = require('path');

const CACHE_FILE = path.join(__dirname, '..', 'flyers-cache.json');
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const MODELS = ['gemini-3.6-flash', 'gemini-3.5-flash-lite'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0';

const PROMPT = 'This is an Arabic supermarket offer flyer. Today\'s date is {TODAY}. Reply with ONLY a JSON object, no markdown, with keys: ' +
  'valid_from (offer start date printed on the flyer as YYYY-MM-DD, or null if not printed; ' +
  'if the flyer prints a day and month but no year, assume the nearest sensible year given today\'s date), ' +
  'valid_until (offer end date printed on the flyer as YYYY-MM-DD, or null if not printed; ' +
  'same year rule; for a one-day offer use the same date as valid_from), ' +
  'items: a list of objects with keys name (Arabic product name), size (weight/volume/count as written), ' +
  'old_price (number or null), offer_price (number), discount_percent (number or null), ' +
  'category (exactly one of: فاكهة وخضروات | عصير ومشروبات | بقالة | لحوم ودواجن وأسماك | ألبان وأجبان | سناكس وحلويات | منظفات | عناية شخصية | أجهزة وأدوات منزلية | أخرى).';

function getKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
    return cfg.gemini_api_key || null;
  } catch { return null; }
}

function readCache() {
  try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { return {}; }
}
function writeCache(c) {
  try { fs.writeFileSync(CACHE_FILE, JSON.stringify(c, null, 1)); } catch {}
}

// Some CDNs (tsawq) fingerprint Node's HTTP client and 403 it while plain curl passes.
// Fallback: fetch the same URL with curl (no shell, argument array).
function curlBuffer(url, timeoutMs = 30000) {
  const { execFileSync } = require('child_process');
  return execFileSync('curl', ['-sL', '--max-time', String(Math.ceil(timeoutMs / 1000)), '-A', UA, '--fail', encodeURI(url)], { maxBuffer: 32 * 1024 * 1024 });
}

// Parse an ISO date (YYYY-MM-DD) as LOCAL time (the server runs in the user's timezone).
function parseIso(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || '').trim());
  if (!m) return null;
  const dt = new Date(+m[1], +m[2] - 1, +m[3]);
  return isNaN(dt.getTime()) ? null : dt;
}

// The one freshness gate for flyer sources. Returns 'current', 'expired' or 'unconfirmed'.
// - current: confirmed range covers today (valid_until is inclusive to end of day).
// - expired: confirmed end is before today. Future-start offers are unconfirmed, not current.
// - unconfirmed: dates missing or unparseable. Never shown in the current ranking.
function validityState(validFrom, validUntil, now) {
  const t = now || new Date();
  const from = parseIso(validFrom);
  const until = parseIso(validUntil);
  if (!until) return 'unconfirmed';
  const untilEnd = new Date(until.getFullYear(), until.getMonth(), until.getDate(), 23, 59, 59);
  if (t.getTime() > untilEnd.getTime()) return 'expired';
  if (from) {
    const fromStart = new Date(from.getFullYear(), from.getMonth(), from.getDate(), 0, 0, 0);
    if (t.getTime() < fromStart.getTime()) return 'unconfirmed'; // not started yet
  }
  return 'current';
}

// Send one image buffer to Gemini with the model fallback chain.
// Accepts both the new object format and the old bare-list format (old cached/extractions).
function todayCairo() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function parseJsonLoose(text) {
  let s = text.replace(/```json|```/g, '').trim();
  try { return JSON.parse(s); } catch {}
  // tolerate trailing commas and stray prose around the object
  s = s.replace(/,(\s*[}\]])/g, '$1');
  const i = s.indexOf('{'); const j = s.lastIndexOf('}');
  if (i >= 0 && j > i) return JSON.parse(s.slice(i, j + 1));
  throw new Error('unparseable model JSON');
}
async function extractBuffer(buf, mime, key) {
  const b64 = buf.toString('base64');
  const prompt = PROMPT.replace('{TODAY}', todayCairo());
  let lastErr = null;
  for (const model of MODELS) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: b64 } }] }],
          generationConfig: { temperature: 0 },
        }),
        signal: AbortSignal.timeout(90000),
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error((data.error && data.error.message) || ('HTTP ' + res.status));
      const text = data.candidates[0].content.parts[0].text;
      const parsed = parseJsonLoose(text);
      if (Array.isArray(parsed)) return { items: parsed, model, validFrom: null, validUntil: null };
      if (parsed && Array.isArray(parsed.items)) {
        return { items: parsed.items, model, validFrom: parsed.valid_from || null, validUntil: parsed.valid_until || null };
      }
      throw new Error('model returned unexpected shape');
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('all models failed');
}

// Extract products from a flyer image URL, with a 12h disk cache so the free
// daily limit is not burned by every search. Cached entries carry the validity too.
async function extractImageUrl(url, key) {
  const cache = readCache();
  const now = Date.now();
  const hit = cache[url];
  // Field presence matters: entries written before validity extraction existed (no
  // validUntil key at all) are re-extracted once so the freshness gate can work.
  if (hit && now - hit.ts < CACHE_TTL_MS && 'validUntil' in hit) {
    return { items: hit.items, model: hit.model, cached: true, validFrom: hit.validFrom || null, validUntil: hit.validUntil || null };
  }
  const imgRes = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
  let buf, mime;
  if (imgRes.ok) {
    mime = (imgRes.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    buf = Buffer.from(await imgRes.arrayBuffer());
  } else {
    // CDN fingerprint block (403): retry once through curl before giving up.
    buf = curlBuffer(url);
    mime = url.endsWith('.webp') ? 'image/webp' : (url.endsWith('.png') ? 'image/png' : 'image/jpeg');
  }
  const { items, model, validFrom, validUntil } = await extractBuffer(buf, mime, key);
  cache[url] = { ts: now, model, items, validFrom, validUntil };
  writeCache(cache);
  return { items, model, cached: false, validFrom, validUntil };
}

module.exports = { getKey, readCache, writeCache, extractBuffer, extractImageUrl, validityState, parseIso, CACHE_TTL_MS, UA, PROMPT, curlBuffer };
