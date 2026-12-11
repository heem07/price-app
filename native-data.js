/* Remote data for the native app.
   The site publishes data.json (a small manifest) and the price file it points at.
   On launch the app asks the manifest for the current version and, when the prices
   it already has are older, downloads the new file. Anything that fails leaves the
   bundled copy in place, silently. */
(function () {
  try {
    if (!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())) return;
    var SITE = 'https://heem07.github.io/price-app/';
    var origFetch = window.fetch ? window.fetch.bind(window) : null;
    if (!origFetch) return;

    var manifestP = null;
    function log(m) { try { console.log('DIAG ' + m); } catch (e) {} }
    function onCellular() {
      try {
        var c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        return !!(c && c.type === 'cellular');
      } catch (e) { return false; }
    }
    function jsonResponse(body) {
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    function getManifest() {
      if (manifestP) return manifestP;
      manifestP = origFetch(SITE + 'data.json?t=' + Date.now(), { cache: 'no-store' })
        .then(function (r) {
          if (!r.ok) throw new Error('http ' + r.status);
          return r.json();
        })
        .then(function (m) {
          if (!m || !m.dataVersion || !m.pricesUrl) throw new Error('bad manifest');
          log('DATA manifest ok version=' + m.dataVersion + ' count=' + m.count);
          return m;
        })
        .catch(function (e) {
          manifestP = null;
          log('DATA manifest failed (' + (e && e.message) + ')');
          throw e;
        });
      return manifestP;
    }

    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var name = url.replace(/^\.\//, '').split('?')[0];

      if (name === 'home.json') {
        // The home payload is small, so it is the one data file worth fetching even on
        // mobile data: it is what keeps the first screen from pulling the whole catalogue.
        // Cellular falls back to whatever the APK bundled, and a missing bundle falls
        // through to prices.json, which the handler below already serves.
        if (onCellular()) return origFetch(input, init);
        return origFetch(SITE + 'home.json?t=' + Date.now(), { cache: 'no-store' })
          .then(function (r) {
            if (!r.ok) throw new Error('http ' + r.status);
            log('DATA home ok');
            return r;
          })
          .catch(function () { return origFetch(input, init); });
      }

      if (name === 'version.json') {
        var localP = origFetch(input, init).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
        return Promise.all([getManifest(), localP]).then(function (a) {
          var m = a[0], local = a[1] || {};
          if (local.count && m.count && m.count < local.count) {
            log('DATA skip: remote count ' + m.count + ' below bundled ' + local.count);
            return origFetch(input, init);
          }
          log('DATA stamp remote=' + m.dataVersion);
          return jsonResponse({ built: m.dataVersion, count: m.count, verified: m.built || m.dataVersion });
        }).catch(function () {
          log('DATA stamp bundled');
          return origFetch(input, init);
        });
      }

      if (name === 'prices.json') {
        if (onCellular()) {
          log('DATA skip prices on cellular, bundled stays');
          return origFetch(input, init);
        }
        return getManifest().then(function (m) {
          log('DATA download start ' + m.pricesUrl);
          return origFetch(m.pricesUrl, { cache: 'no-store' });
        }).then(function (r) {
          if (!r.ok) throw new Error('http ' + r.status);
          log('DATA download ok');
          setTimeout(function () {
            try {
              var el = document.getElementById('stamp');
              log('DATA stamp line: ' + (el ? el.textContent : 'none'));
            } catch (e) {}
          }, 2500);
          return r;
        }).catch(function (e) {
          log('DATA download failed (' + (e && e.message) + '), bundled stays');
          return origFetch(input, init);
        });
      }

      return origFetch(input, init);
    };
  } catch (e) {}
})();
