// Batched flyer reading (consulto 2026-11-26, all members agreed): several flyer pages per Gemini
// request (response_schema with page_index), exponential backoff with jitter on 429/503, flash-lite
// fallback, results cached per image URL in flyers-cache.json (same entry shape as flyer-core).
const core = require('./flyer-core');
const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.6-flash'];
const PROMPT = 'Each image is one page of an Arabic supermarket offer flyer. Today is {TODAY}. For EVERY image return one page object. ' +
  'page_index = the image number starting at 0 in the order given. valid_from / valid_until = dates printed on that page as YYYY-MM-DD or null. ' +
  'items = products with a price on that page: name (Arabic), size (as written), old_price (number|null), offer_price (number), discount_percent (number|null), ' +
  'category (one of: فاكهة وخضروات | عصير ومشروبات | بقالة | لحوم ودواجن وأسماك | ألبان وأجبان | سناكس وحلويات | منظفات | عناية شخصية | أجهزة وأدوات منزلية | أخرى). Pages with no priced products get an empty items list.';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function callGemini(model, parts, key) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0, responseMimeType: 'application/json' } }),
    signal: AbortSignal.timeout(120000),
  });
  const data = await res.json();
  if (!res.ok || data.error) { const e = new Error((data.error && data.error.message) || 'HTTP ' + res.status); e.status = res.status; throw e; }
  const o = JSON.parse(data.candidates[0].content.parts[0].text.replace(/```json|```/g, '').trim());
  return Array.isArray(o) ? o : (o.pages || []);
}

async function readBatch(urls, key) {
  const bufs = await Promise.all(urls.map(async (u) => {
    const r = await fetch(u, { headers: { 'User-Agent': core.UA }, signal: AbortSignal.timeout(30000) });
    if (r.ok) return Buffer.from(await r.arrayBuffer());
    return core.curlBuffer(u);
  }));
  const parts = [{ text: PROMPT.replace('{TODAY}', new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date())) }];
  bufs.forEach((b, i) => { parts.push({ text: 'Image ' + i + ':' }); parts.push({ inline_data: { mime_type: 'image/webp', data: b.toString('base64') } }); });
  let lastErr;
  for (let attempt = 0; attempt < 5; attempt++) {
    const model = MODELS[attempt % 2 && attempt > 1 ? 1 : 0];
    try {
      const pages = await callGemini(model, parts, key);
      const cache = core.readCache(); const now = Date.now();
      urls.forEach((u, i) => {
        const p = pages.find(x => +x.page_index === i) || {};
        cache[u] = { ts: now, model, items: Array.isArray(p.items) ? p.items : [], validFrom: p.valid_from || null, validUntil: p.valid_until || null };
      });
      core.writeCache(cache);
      return { ok: urls.length, model };
    } catch (e) { lastErr = e; await sleep(Math.min(30000, 2000 * 2 ** attempt) + Math.random() * 1000); }
  }
  throw lastErr;
}
module.exports = { readBatch };
