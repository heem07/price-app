/* Remote data for the native app: prices and the data stamp come from the site,
   the bundled copy is the offline fallback. Nothing here shows on screen except
   the existing freshness line, which will simply carry the newer date. */
(function () {
  try {
    if (!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())) return;
    var BASE = 'https://heem07.github.io/price-app/';
    var origFetch = window.fetch ? window.fetch.bind(window) : null;
    if (!origFetch) return;

    function log(m) { try { console.log('DIAG ' + m); } catch (e) {} }
    function isDataUrl(u) { return /^(\.\/)?(prices|version)\.json(\?|$)/.test(u); }
    function onCellular() {
      try {
        var c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        return !!(c && c.type === 'cellular');
      } catch (e) { return false; }
    }

    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      if (!isDataUrl(url)) return origFetch(input, init);
      var name = url.replace(/^\.\//, '').split('?')[0];
      var remote = BASE + url.replace(/^\.\//, '');
      // Prices are megabytes: on a metered link, wait for Wi-Fi instead.
      if (name === 'prices.json' && onCellular()) {
        log('DATA skip prices on cellular, bundled stays');
        return Promise.reject(new Error('cellular'));
      }
      return origFetch(remote, init).then(function (r) {
        if (!r.ok) throw new Error('http ' + r.status);
        log('DATA remote ok ' + name);
        return r;
      }).catch(function (e) {
        log('DATA remote failed ' + name + ' (' + (e && e.message) + '), using bundled');
        return origFetch(input, init);
      });
    };
  } catch (e) {}
})();
