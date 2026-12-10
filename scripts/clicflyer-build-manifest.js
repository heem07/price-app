// Turns the browser-collected ClicFlyer Mansoura rows (/tmp/cf-raw.jsonl: group, store, slug,
// v = "VALID TILL NOV 30, 2026" printed on the public flyer page, imgs = page image URLs on
// cdn.clicflyer.net) into clicflyer-manifest.json for adapters/clicflyer-flyers.js.
// Collected by the daily run through the browser (clicflyer.com itself answers 503 to plain HTTP
// from the sandbox); the page images on the CDN are public and download normally.
const fs = require('fs');
const MON = { JAN:1,FEB:2,MAR:3,APR:4,MAY:5,JUN:6,JUL:7,AUG:8,SEP:9,OCT:10,NOV:11,DEC:12 };
const FALLBACK = { // dates shown on the retailer listing when the flyer page had not rendered its own
  'kazyon-special-offer-495833':'2026-11-28','bim-market-special-offers-496295':'2026-11-29',
  'bim-market-special-offers-497187':'2026-12-01','bim-market-special-offers-497191':'2026-12-02',
  'bim-market-special-offers-496796':'2026-11-30',
  'kazyon-special-offers-500367':'2026-12-06','kazyon-special-offers-499419':'2026-12-03',
  'bim-market-special-offers-500710':'2026-12-07','bim-market-special-offers-497191':'2026-12-02',
  'kazyon-special-offers-501556':'2026-12-09','bim-market-special-offers-501249':'2026-12-09' };
const rows = fs.readFileSync(process.argv[2] || '/tmp/cf-raw.jsonl','utf8').trim().split('\n').map(JSON.parse);
const out = rows.map(r => {
  let until = FALLBACK[r.slug] || null;
  const m = /([A-Z]{3})\s+(\d+),\s*(\d{4})/i.exec(r.v || '');
  if (m) until = `${m[3]}-${String(MON[m[1].toUpperCase()]).padStart(2,'0')}-${String(m[2]).padStart(2,'0')}`;
  return { group:r.group, store:r.store, slug:r.slug, url:'https://clicflyer.com/shoppers/en/egypt/mansoura/flyers/'+r.slug, validUntil:until, validDatesFromPage:!!m, images:r.imgs, collected:new Date().toISOString() };
});
fs.writeFileSync(__dirname + '/../clicflyer-manifest.json', JSON.stringify(out, null, 1));
console.log(out.map(o=>[o.slug,o.validUntil,o.images.length].join(' ')).join('\n'));
