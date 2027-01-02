/* Native bridge diagnostic: runs inside the APK (Capacitor) only.
   Answers one question per store: does a native HTTP call get real prices?
   Logs lines starting with DIAG so CI can grep them from logcat. */
(function () {
  var Q = 'سخان';
  var MAGENTO = 'query Search($q: String!){products(search:$q,pageSize:20){total_count items{name sku price_range{minimum_price{final_price{value currency}}}}}}';
  var STORES = [
    { name: 'awadserag', kind: 'html', url: 'https://www.awadserag.com/shop?search=' + encodeURIComponent(Q), marker: /oe_currency_value[^>]*>([\d,.]+)/ },
    { name: 'elghazawy', kind: 'html', url: 'https://elghazawy.com/search?search=' + encodeURIComponent(Q), marker: /(\d[\d,.]*)\s*(?:Egp|EGP|ج)/ },
    { name: 'btech', kind: 'html', url: 'https://btech.com/ar/s?q=' + encodeURIComponent(Q), marker: /"price"\s*:\s*"?([\d.]+)/ },
    { name: 'spinneys', kind: 'magento', url: 'https://mcprod.spinneys-egypt.com/graphql' },
    { name: 'seoudi', kind: 'magento', url: 'https://mcprod.seoudisupermarket.com/graphql' },
    { name: 'hyperone', kind: 'magento', url: 'https://mcprod.hyperone.com.eg/graphql' },
    { name: 'dream2000', kind: 'json', url: 'https://dream2000.com/products.json?limit=50&page=1' },
    { name: 'kimostore', kind: 'json', url: 'https://kimostore.net/products.json?limit=50&page=1' },
    { name: 'compumarts', kind: 'json', url: 'https://compumarts.com/products.json?limit=50&page=1' },
    { name: 'smartkoshk', kind: 'json', url: 'https://smartkoshk.com/products.json?limit=50&page=1' },
    { name: 'darelcomputer', kind: 'json', url: 'https://dar-elcomputer.com/products.json?limit=50&page=1' },
    { name: 'prifix', kind: 'json', url: 'https://prifix.com/products.json?limit=50&page=1' },
    { name: 'zoka', kind: 'json', url: 'https://zoka.co/products.json?limit=50&page=1' },
    { name: 'tradeline', kind: 'json', url: 'https://tradelinestores.com/products.json?limit=50&page=1' },
    { name: 'farmbox-telegram', kind: 'html', url: 'https://t.me/s/farmbox_mansoura', marker: /(\d[\d,.]*)\s*(?:ج|EGP)/ }
  ];

  function log(line) {
    try { console.log('DIAG ' + line); } catch (e) {}
  }

  function call(store) {
    var body = null, headers = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) PriceApp' };
    if (store.kind === 'magento') {
      headers['Content-Type'] = 'application/json';
      headers['Store'] = 'default';
      body = JSON.stringify({ query: MAGENTO, variables: { q: Q } });
    }
    var cap = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorHttp;
    var t0 = Date.now();
    var p = cap
      ? cap.request({ url: store.url, method: store.kind === 'magento' ? 'POST' : 'GET', headers: headers, data: body ? JSON.parse(body) : undefined, connectTimeout: 10000, readTimeout: 28000 })
          .then(function (r) { return { status: r.status, text: typeof r.data === 'string' ? r.data : JSON.stringify(r.data) }; })
      : fetch(store.url, { method: store.kind === 'magento' ? 'POST' : 'GET', headers: headers, body: body, signal: AbortSignal.timeout(28000) })
          .then(function (r) { return r.text().then(function (t) { return { status: r.status, text: t }; }); });
    var hard = new Promise(function (_, rej) {
      setTimeout(function () { rej(new Error('hard-timeout ' + (store.kind === 'json' ? 30000 : 20000) + 'ms')); }, store.kind === 'json' ? 30000 : 20000);
    });
    return Promise.race([p, hard]).then(function (r) {
      var n = 0;
      if (store.kind === 'magento') {
        try { var d = JSON.parse(r.text); n = (d.data && d.data.products && d.data.products.total_count) || 0; } catch (e) {}
      } else if (store.kind === 'json') {
        try { n = (JSON.parse(r.text).products || []).length; } catch (e) {}
      } else if (store.marker) {
        var m = r.text.match(new RegExp(store.marker.source, 'g'));
        n = m ? m.length : 0;
      }
      log(store.name + ' OK status=' + r.status + ' ms=' + (Date.now() - t0) + ' bytes=' + r.text.length + ' hits=' + n + ' bridge=' + (cap ? 'native' : 'fetch'));
    }).catch(function (e) {
      log(store.name + ' FAIL ms=' + (Date.now() - t0) + ' err=' + (e && e.message ? e.message : String(e)) + ' bridge=' + (cap ? 'native' : 'fetch'));
    });
  }

  function run() {
    try { localStorage.setItem('diag_auto_update', '1'); } catch (e) {}
    var prev = null;
    try { prev = localStorage.getItem('diag_persist'); } catch (e) {}
    try { if (!prev) localStorage.setItem('diag_persist', 'set@' + Date.now()); } catch (e) {}
    log('PERSIST before=' + (prev || 'none') + ' after=' + (function () { try { return localStorage.getItem('diag_persist') || 'none'; } catch (e) { return 'err'; } })());
    log('START bridge=' + (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorHttp ? 'native' : 'fetch') + ' query=' + Q);
    Promise.all(STORES.map(function (s) { return call(s); })).then(function () { log('DONE'); });
  }

  if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
    window.addEventListener('load', function () { setTimeout(run, 1500); });
  }
})();
