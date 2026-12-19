/* In-app update check. Native builds only: the workflow injects
   window.__NATIVE_VERSION__ before this file is appended to app.js.
   Data refreshes stay automatic; only an app update asks for one tap. */
(function () {
  try {
    var LATEST_URL = 'https://heem07.github.io/price-app/latest.json';

    function log(m) {
      try { console.log('DIAG ' + m); } catch (e) {}
    }

    function ownVersionCode() {
      try {
        var v = window.__NATIVE_VERSION__ && window.__NATIVE_VERSION__.versionCode;
        return parseInt(v, 10) || 0;
      } catch (e) { return 0; }
    }

    function buildBar(remote) {
      var bar = document.createElement('div');
      bar.id = 'update-bar';
      bar.setAttribute('dir', 'rtl');
      bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;background:#0f766e;color:#fff;' +
        'font-family:inherit;padding:10px 12px;box-shadow:0 -2px 8px rgba(0,0,0,.25);display:flex;' +
        'flex-direction:column;gap:6px;';
      var row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:10px;justify-content:space-between;';
      var txt = document.createElement('div');
      txt.style.cssText = 'font-size:15px;line-height:1.4;';
      txt.textContent = 'تحديث متاح ' + (remote.versionName || '');
      var btn = document.createElement('button');
      btn.id = 'update-btn';
      btn.type = 'button';
      btn.textContent = 'تحديث الآن';
      btn.style.cssText = 'background:#fff;color:#0f766e;border:0;border-radius:8px;padding:10px 18px;' +
        'font-size:15px;font-weight:700;font-family:inherit;';
      row.appendChild(txt);
      row.appendChild(btn);
      var hint = document.createElement('div');
      hint.id = 'update-hint';
      hint.style.cssText = 'font-size:12px;opacity:.9;line-height:1.5;';
      hint.textContent = 'لو منع الهاتف التثبيت: اضغط «الإعدادات» ثم «السماح من هذا المصدر» مرة واحدة، وبعدها «تثبيت».';
      bar.appendChild(row);
      bar.appendChild(hint);
      document.body.appendChild(bar);
      log('UPDATE bar shown');
      btn.addEventListener('click', function () { log('UPDATE button clicked'); start(remote); });
      var auto = false;
      try { auto = localStorage.getItem('diag_auto_update') === '1'; } catch (e) {}
      if (auto) {
        log('UPDATE auto mode on');
        setTimeout(function () { log('UPDATE auto start'); start(remote); }, 2000);
      }
    }

    function start(remote) {
      var url = remote.apkUrl || '';
      var APK_NAME = 'price-app-' + ownVersionCode() + '-update.apk';
      log('UPDATE download start url=' + url);
      var hint = document.getElementById('update-hint');
      if (hint) { hint.textContent = 'جارٍ تنزيل التحديث… سيظهر شاشة التثبيت بعد قليل.'; }
      var plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.ApkUpdater;
      if (plugin && plugin.download) {
        plugin.download({ url: url, filename: APK_NAME }).then(function (r) {
          log('UPDATE download enqueued id=' + (r && r.id));
        }).catch(function (e) {
          log('UPDATE plugin error ' + e);
          fallback(url);
        });
      } else {
        fallback(url);
      }
    }

    function fallback(url) {
      log('UPDATE fallback open url=' + url);
      try { window.open(url, '_system'); } catch (e) { try { location.href = url; } catch (e2) {} }
    }

    function check() {
      var OWN = ownVersionCode();
      if (!OWN) { log('UPDATE skip no-native-version'); return; }
      log('UPDATE module own=' + OWN);
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) { return; }
        settled = true;
        log('UPDATE offline (timeout)');
      }, 8000);
      var req;
      try {
        req = fetch(LATEST_URL + '?t=' + Date.now(), { cache: 'no-store' });
      } catch (e) {
        clearTimeout(timer); settled = true; log('UPDATE offline ' + e); return;
      }
      req.then(function (r) { return r.json(); }).then(function (j) {
        if (settled) { return; }
        settled = true; clearTimeout(timer);
        var remoteVc = parseInt(j && j.versionCode, 10) || 0;
        log('UPDATE found remote=' + remoteVc + ' own=' + OWN);
        if (remoteVc > OWN) {
          try { buildBar(j); } catch (e) { log('UPDATE bar error ' + e); }
        } else { log('UPDATE up-to-date'); }
      }).catch(function (e) {
        if (settled) { return; }
        settled = true; clearTimeout(timer);
        log('UPDATE offline ' + e);
      });
    }

    window.PRICEAPP_CHECK_UPDATE = check;
    setTimeout(check, 2500);
  } catch (e) {}
})();
