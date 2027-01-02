// Daily retry probe for stores blocked or unreachable from our server.
// Public endpoints only; one light request each; never retries in a loop.
const TARGETS = [
  ['elnekhely',     'https://elnekhely.technology/catalogsearch/result/?q=rice'],
  ['metromarket',   'https://metromarket-eg.com/search?q=rice'],
  ['elaraby',       'https://www.elarabygroup.com/en/search?text=rice'],
  ['yaoota',        'https://yaoota.com/en-eg/search/?q=rice'],
  ['gourmet',       'https://gourmetegypt.com/catalogsearch/result/?q=rice'],
];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
(async () => {
  for (const [name, url] of TARGETS) {
    const t = Date.now();
    try {
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), 15000);
      const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en,ar' }, signal: ctl.signal, redirect: 'follow' });
      clearTimeout(to);
      const body = await r.text();
      const wall = /just a moment|cf-chl|cloudflare|akamai|challenge|captcha/i.test(body.slice(0, 20000)) ? ' WALL?' : '';
      // A 200 proves nothing: several Egyptian shops answer 200 with a 404 page, a
      // challenge page or a marketing home page. Count price markers before calling it alive.
      const prices = (body.match(/EGP|ج\.م|جنيه|\bLE\b/g) || []).length;
      const alive = r.status === 200 && prices >= 5 ? '' : ' NOT-A-CATALOGUE';
      console.log(`${name}: HTTP ${r.status} ${body.length}b ${Date.now()-t}ms prices=${prices}${alive}${wall}`);
    } catch (e) {
      console.log(`${name}: FAIL ${e.cause?.code || e.name} ${Date.now()-t}ms`);
    }
  }
})();
