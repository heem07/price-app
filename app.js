const $ = (id) => document.getElementById(id);
const norm = (s) => (s || '').toLowerCase()
  .replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c))
  .replace(/[ً-ْٰ]/g, '').replace(/[أإآٱ]/g, 'ا')
  .replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = (n) => (n == null ? '' : Number(n).toLocaleString('en-US', {maximumFractionDigits: 0}));
const sizeTxt = (s) => {
  if (!s || !s.qty) return '';
  const b = s.base;
  if (b === 'g') return (s.qty >= 1000 ? (s.qty / 1000) + ' كجم' : s.qty + ' جم');
  if (b === 'ml') return (s.qty >= 1000 ? (s.qty / 1000) + ' لتر' : s.qty + ' مل');
  return s.qty + ' قطعة';
};
const toast = (m) => { const t = $('toast'); t.textContent = m; t.classList.add('on'); setTimeout(() => t.classList.remove('on'), 2200); };
const LS = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

let DATA = null, VIEW = 'search';
let saved = LS.get('saved', []);      // [{t, best, store}]
let notes = LS.get('notes', []);      // [{ts, text, product}]

function stampLine(d) {
  const v = new Date(d.verified || d.built);
  const dt = v.toLocaleDateString('ar-EG') + ' ' + v.toLocaleTimeString('ar-EG', {hour: '2-digit', minute: '2-digit'});
  $('stamp').textContent = 'آخر تحديث للأسعار: ' + dt + ' · ' + fmt(d.count) + ' منتج';
}

async function loadData(force) {
  const r = await fetch('prices.json', force ? {cache: 'no-store'} : {});
  if (!r.ok) throw new Error('http ' + r.status);
  DATA = await r.json();
  for (const p of DATA.products) p._n = norm(p.t);
  LS.set('built', DATA.built);
  stampLine(DATA);
  render();
}

async function checkUpdate() {
  try {
    const r = await fetch('version.json', {cache: 'no-store'});
    if (!r.ok) return;
    const v = await r.json();
    if (v.built && v.built !== LS.get('built', null)) {
      await loadData(true);
      toast('تم تحديث الأسعار');
    }
  } catch {}
}

const TODAY = new Date().toISOString().slice(0, 10);
const ago = (d) => (d <= 0 ? 'النهاردة' : d === 1 ? 'امبارح' : d === 2 ? 'من يومين' : 'قبل ' + d + ' يوم');

// A price is only shown as trusted when it was checked recently. The state comes
// from the data ('n' today, 'r' recent, 'o' stale, 'u' no date), never guessed here.
function freshTag(o) {
  if (!o.seen || o.f === 'u') return '<span class="ft ft-o">راجعه</span>';
  const days = Math.max(0, Math.round((Date.parse(TODAY) - Date.parse(o.seen)) / 86400000));
  if (o.f === 'o') return '<span class="ft ft-o">راجعه · آخر فحص ' + ago(days) + '</span>';
  if (o.f === 'n' || days === 0) return '<span class="ft ft-n">اتأكد النهاردة</span>';
  return '<span class="ft ft-r">آخر فحص ' + ago(days) + '</span>';
}

function productLi(p) {
  const isSaved = saved.some((s) => s.t === p.t);
  const bestFresh = p.o[0] && (p.o[0].f === 'n' || p.o[0].f === 'r');
  const offers = p.o.map((o) =>
    '<div class="offer"><span class="st">' + esc(o.st) + (o.u ? ' <a href="' + esc(o.u) + '" target="_blank" rel="noopener">فتح</a>' : '') + '</span>' +
    '<span><span class="price">' + fmt(o.p) + ' ج</span>' +
    (o.up ? ' <span class="unit">' + o.up.value + ' ج/' + esc(o.up.per) + '</span>' : '') +
    (o.wz ? ' <span class="wz">الدستة ' + fmt(o.wz) + ' ج</span>' : '') +
    freshTag(o) +
    (o.fake ? ' <span class="fake">خصم وهمي؟</span>' : '') +
    (o.drop ? ' <span class="drop">نزل</span>' : '') +
    '</span></div>').join('');
  const best = p.o[0];
  return '<li><div class="pt">' + esc(p.t) + '</div>' +
    (sizeTxt(p.s) ? '<div class="sz">' + sizeTxt(p.s) + '</div>' : '') +
    (bestFresh ? '' : '<div class="warnline">أرخص سعر هنا لسه متأكدش — راجعه قبل ما تعتمد عليه</div>') +
    offers +
    '<div class="row tight"><button data-save="' + esc(p.t) + '" data-best="' + best.p + '" data-store="' + esc(best.st) + '">' +
    (isSaved ? 'محفوظ ✓' : 'احفظها') + '</button></div></li>';
}

function render() {
  if (!DATA) return;
  if (VIEW === 'search') {
    const q = norm($('q').value);
    const ul = $('results');
    if (q.length < 2) { ul.innerHTML = ''; $('count').textContent = ''; return; }
    const toks = q.split(' ').filter(Boolean);
    const all = DATA.products.filter((p) => toks.every((t) => /^[0-9]+$/.test(t)
      ? new RegExp('(?:^|[^0-9])' + t + '(?![0-9])').test(p._n)
      : p._n.includes(t)))
      .sort((a, b) => (b.o.length - a.o.length) || ((a.o[0] ? a.o[0].p : 0) - (b.o[0] ? b.o[0].p : 0)));
    const hits = all.slice(0, 30);
    $('count').textContent = all.length
      ? (all.length > hits.length ? 'لقينا ' + all.length + ' منتج، بنعرض أول ' + hits.length : 'لقينا ' + all.length + ' منتج')
      : 'مفيش نتايج للكلمة دي';
    ul.innerHTML = hits.map(productLi).join('');
  }
  if (VIEW === 'saved') {
    const ul = $('savedList');
    ul.innerHTML = saved.length
      ? saved.map((s) => '<li style="background:#fff;border-radius:12px;padding:10px 12px;margin-bottom:8px"><div class="pt">' + esc(s.t) + '</div><div class="sz">أرخص: ' + fmt(s.best) + ' ج عند ' + esc(s.store || '') + '</div><div class="row"><button data-unsave="' + esc(s.t) + '">شيلها</button></div></li>').join('')
      : '<div class="empty">لسه محفظتش حاجة. دوّر على منتج واضغط «احفظها».</div>';
  }
  if (VIEW === 'notes') {
    $('notesList').innerHTML = notes.length
      ? notes.slice().reverse().map((n) => '<div class="note"><div>' + esc(n.text) + '</div><small>' + new Date(n.ts).toLocaleString('ar-EG') + (n.product ? ' · ' + esc(n.product) : '') + '</small></div>').join('')
      : '<div class="empty">مفيش ملاحظات.</div>';
  }
}

document.addEventListener('click', (e) => {
  const t = e.target;
  if (t.dataset && t.dataset.save) {
    const title = t.dataset.save;
    if (!saved.some((s) => s.t === title)) {
      saved.push({t: title, best: Number(t.dataset.best), store: t.dataset.store});
      LS.set('saved', saved); t.textContent = 'محفوظ ✓'; toast('اتحفظت في قائمتك');
    }
  }
  if (t.dataset && t.dataset.unsave) {
    saved = saved.filter((s) => s.t !== t.dataset.unsave);
    LS.set('saved', saved); render();
  }
  if (t.dataset && t.dataset.v) {
    VIEW = t.dataset.v;
    document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === VIEW));
    ['search', 'saved', 'notes'].forEach((v) => $('v-' + v).classList.toggle('hidden', v !== VIEW));
    render();
  }
});

$('q').addEventListener('input', render);

$('newNote').addEventListener('click', () => $('noteBox').classList.toggle('hidden'));
$('cancelNote').addEventListener('click', () => { $('noteBox').classList.add('hidden'); $('noteText').value = ''; });
$('sendNote').addEventListener('click', () => {
  const txt = $('noteText').value.trim();
  if (!txt) { toast('اكتب الملاحظة الأول'); return; }
  notes.push({ts: Date.now(), text: txt});
  LS.set('notes', notes);
  $('noteText').value = ''; $('noteBox').classList.add('hidden');
  render();
  window.location.href = 'https://wa.me/?text=' + encodeURIComponent('ملاحظة على تطبيق الأسعار: ' + txt);
});

const qs = new URLSearchParams(location.search);
const initialQ = qs.get('q');
if (initialQ) $('q').value = initialQ;
const initialV = qs.get('v');
if (initialV && ['saved', 'notes'].includes(initialV)) {
  VIEW = initialV;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === VIEW));
  ['search', 'saved', 'notes'].forEach((v) => $('v-' + v).classList.toggle('hidden', v !== VIEW));
}

function setState(text, busy, retry) {
  const el = $('state');
  if (!text) { el.classList.remove('on'); return; }
  $('stateText').textContent = text;
  el.classList.add('on');
  el.querySelector('.spin').style.display = busy ? 'inline-block' : 'none';
  $('retryWrap').style.display = retry ? 'block' : 'none';
}

async function boot() {
  $('q').disabled = true;
  setState(DATA ? '' : 'بنحمّل الأسعار. الملف حوالي ٢ ميجا، بياخد لحظات أول مرة وبعدها بيتخزن على الموبايل.', true, false);
  try {
    await loadData(false);
    $('q').disabled = false;
    setState('');
    checkUpdate();
  } catch (e) {
    setState('معرفناش نحمّل الأسعار. اتأكد إن فيه نت وجرب تاني.', false, true);
  }
}

$('retry').addEventListener('click', boot);
boot();
document.addEventListener('visibilitychange', () => { if (!document.hidden && DATA) checkUpdate(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
