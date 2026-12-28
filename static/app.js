"use strict";

const $ = s => document.querySelector(s);
const all = s => Array.from(document.querySelectorAll(s));
const v = $('video'), P = $('#page'), A = $('article'), D = $('#sheet'), F = $('#frame'), C = $('#cards'), S = $('#status');
const scannerEl = $('#scanner');
const tabs = all('#dock .dock-btn');

try {
  for (const k of Object.keys(localStorage)) {
    if (/^(app[_-]?token|token|(?:floh|scanner).*token)$/i.test(k)) localStorage.removeItem(k);
  }
} catch {}

function local(k, x) {
  try {
    if (x !== undefined) localStorage.setItem('fl2' + k, x);
    return localStorage.getItem('fl2' + k);
  } catch { return null; }
}

let cfg = {
  currency: 'EUR', rate: 4.3, threshold: 'ROI', minimum: 100,
  commission: 12, costs: 3, budget: 0, mode: 'single',
  audio: false, full: false, wishlist: []
};
let diag = {}, loaded = false, tab = 0, mode = 'single';
let hist = [], inv = [], current = null, view = 0, job = null, epoch = 0, timer, rev = 0;
let serverWarm = false, scanClock = null, scanStart = 0;

const uid = () => crypto.randomUUID();
const stamp = t => new Date(t * 1000).toLocaleString('pl-PL', {
  day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
});
const fullStamp = t => new Date(t * 1000).toLocaleString('pl-PL');
const day = t => {
  const d = t == null ? new Date() : new Date(t * 1000);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};
const headerDate = () => {
  const d = new Date();
  const wd = d.toLocaleDateString('pl-PL', { weekday: 'short' }).replace('.', '').toUpperCase();
  const mo = d.toLocaleDateString('pl-PL', { month: 'short' }).replace('.', '').toUpperCase();
  return `${wd}  |  ${String(d.getDate()).padStart(2, '0')} ${mo}  |  ${d.getFullYear()}`;
};
const num = n => Number(n).toLocaleString('pl-PL', { maximumFractionDigits: 2 });
const factor = c => c === 'PLN' ? cfg.rate : 1;
const money = n => num(n * factor(cfg.currency)) + ' ' + cfg.currency;
const roi = (p, b) => b > 0 ? num(100 * p / b) + '%' : '—';
const net = n => n * (1 - cfg.commission / 100) - cfg.costs;
const pluralPhotos = n => n === 1 ? '1 zdjęcie w kolejce' : (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20)) ? `${n} zdjęcia w kolejce` : `${n} zdjęć w kolejce`;
const queryFor = a => Object.values(a.links || {}).at(-1)?.query || a.ebay_query || a.name;

function say(t) {
  clearTimeout(timer);
  const x = D.open ? $('#sheet aside') : $('#toast');
  x.textContent = t;
  timer = setTimeout(() => { x.textContent = ''; }, 4000);
}

function run(f) {
  return async e => {
    try { await f(e); }
    catch (err) { if (err.name !== 'AbortError') say(err.message || 'Błąd operacji'); }
  };
}

function el(p, tag, t = '', cls = '') {
  const x = document.createElement(tag);
  if (cls) x.className = cls;
  if (t !== '' && t !== null && t !== undefined) x.textContent = t;
  p.append(x);
  return x;
}

function btn(p, t, f, cls = '') {
  const b = el(p, 'button', t, cls);
  b.type = 'button';
  b.onclick = run(async e => {
    e.stopPropagation();
    if (b.disabled) return;
    b.disabled = true;
    try { await f(e); } finally { b.disabled = false; }
  });
  return b;
}

const row = (p, cls = '') => el(p, 'div', '', ('row wrap ' + cls).trim());
const tile = (p, cls = '') => el(p, 'div', '', ('tile ' + cls).trim());

function field(p, title, value = '', type = 'text', choices = null) {
  const isCheck = type === 'checkbox';
  const l = el(p, 'label', '', isCheck ? 'toggle' : 'field');
  el(l, 'span', title);
  const x = el(l, choices ? 'select' : type === 'textarea' ? 'textarea' : 'input');
  if (choices) {
    choices.forEach(c => {
      const opt = el(x, 'option', typeof c === 'string' ? c : c[1]);
      opt.value = typeof c === 'string' ? c : c[0];
    });
  } else if (type !== 'textarea') {
    x.type = type;
  }
  if (isCheck) x.checked = !!value;
  else x.value = value ?? '';
  if (type === 'number') { x.min = 0; x.step = 'any'; x.inputMode = 'decimal'; }
  if (type === 'textarea') x.maxLength = 600;
  return x;
}

function checkItem(p, title, checked) {
  const l = el(p, 'label', '', 'check-item');
  const x = el(l, 'input');
  x.type = 'checkbox';
  x.checked = !!checked;
  el(l, 'span', title);
  return x;
}

function ask(p, t, f, cls = 'danger btn-sm') {
  let until = 0;
  const b = btn(p, t, async () => {
    if (Date.now() < until) return f();
    until = Date.now() + 4500;
    b.textContent = 'Potwierdź';
    setTimeout(() => { b.textContent = t; }, 4600);
  }, cls);
  return b;
}

async function api(path, method = 'GET', data, ctrl = new AbortController(), ms = 30000) {
  const jpg = data instanceof Blob;
  let timed = false;
  const id = setTimeout(() => { timed = true; ctrl.abort(); }, ms);
  try {
    const r = await fetch('/api/' + path, {
      method,
      signal: ctrl.signal,
      headers: data ? { 'Content-Type': jpg ? 'image/jpeg' : 'application/json' } : {},
      body: jpg ? data : JSON.stringify(data)
    });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d) throw Error(typeof d?.detail === 'string' ? d.detail : 'Błąd serwera · ' + r.status);
    serverWarm = true;
    return d;
  } catch (e) {
    if (timed) throw Error('Przekroczono czas ' + Math.round(ms / 1000) + ' s');
    if (e instanceof TypeError) throw Error('Brak połączenia z serwerem');
    throw e;
  } finally {
    clearTimeout(id);
  }
}

/* Live Elapsed Timer on Status Pill */
function startScanTimer(prefix) {
  stopScanTimer();
  scanStart = performance.now();
  S.classList.add('busy');
  const tick = () => {
    const sec = ((performance.now() - scanStart) / 1000).toFixed(1).replace('.', ',');
    S.textContent = `${prefix} ${sec} s · anuluj ×`;
  };
  tick();
  scanClock = setInterval(tick, 120);
}

function stopScanTimer() {
  if (scanClock) { clearInterval(scanClock); scanClock = null; }
  S.classList.remove('busy');
}

/* Cold-start Render Warmup Ping */
function warmupServer() {
  if (serverWarm || !navigator.onLine) return;
  let showed = false;
  const wakeHint = setTimeout(() => {
    if (!serverWarm && !job && !tab && mode !== 'ean') {
      showed = true;
      S.textContent = 'Budzenie serwera…';
    }
  }, 650);
  fetch('/health', { cache: 'no-store' })
    .then(r => {
      if (r.ok) {
        serverWarm = true;
        if (showed && !job && !tab && track && mode !== 'ean') {
          S.textContent = auto ? 'LIVE · przytrzymaj kadr' : 'Dotknij, aby skanować';
        }
      }
    })
    .catch(() => {})
    .finally(() => clearTimeout(wakeHint));
}

function defaultStatus() {
  if (!track) return 'Kamera wyłączona';
  if (mode === 'ean') return barcodeDetector ? 'Skieruj na kod kreskowy' : 'Dotknij, aby wpisać EAN';
  if (auto) return 'LIVE · przytrzymaj kadr';
  return 'Dotknij, aby skanować';
}

function abort() {
  epoch++;
  job?.abort();
  job = null;
  stopScanTimer();
  S.textContent = defaultStatus();
}

S.onclick = () => { if (job) { pause(); abort(); } };

function sheet(t) {
  rev++;
  $('#handle b').textContent = t;
  $('#sheet aside').textContent = '';
  A.replaceChildren();
  if (!D.open) D.showModal();
  A.scrollTop = 0;
}

$('#close').onclick = () => D.close();
D.onclose = () => { rev++; abort(); prev = null; stable = 0; };

let startY;
$('#handle').onpointerdown = e => {
  startY = e.clientY;
  if (!e.target.closest('button')) $('#handle').setPointerCapture(e.pointerId);
};
$('#handle').onpointerup = e => {
  if (e.clientY - startY > 65) D.close();
};
$('#photo button').onclick = () => $('#photo').close();

function choose(f, camera = false) {
  const i = document.createElement('input');
  i.type = 'file';
  i.accept = 'image/*';
  if (camera) i.capture = 'environment';
  i.onchange = run(() => i.files[0] && f(i.files[0]));
  i.click();
}

function download(blob, name) {
  const a = document.createElement('a');
  a.download = name;
  a.href = URL.createObjectURL(blob);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

/* Lighter Phone-side Compression for Faster LTE Upload */
async function compress(source, multi, highRes = false) {
  let img = source, url;
  try {
    if (source !== v) {
      img = new Image();
      img.src = url = URL.createObjectURL(source);
      await img.decode();
    }
    const rect = source === v ? crop(!multi && !highRes) : [0, 0, img.naturalWidth, img.naturalHeight];
    const maxDim = highRes ? 1280 : (multi ? 1152 : 896);
    const quality = highRes ? .82 : (multi ? .75 : .72);
    const scale = Math.min(1, maxDim / Math.max(rect[2], rect[3]));
    const c = document.createElement('canvas');
    c.width = Math.round(rect[2] * scale);
    c.height = Math.round(rect[3] * scale);
    c.getContext('2d').drawImage(img, ...rect, 0, 0, c.width, c.height);
    return await new Promise((ok, no) =>
      c.toBlob(b => b ? ok(b) : no(Error('Błąd JPEG')), 'image/jpeg', quality)
    );
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

/* Native BarcodeDetector (EAN / ISBN — 0 AI tokens) */
let barcodeDetector = null;
let lastCode = '', lastCodeAt = 0, eanBusy = false;

(async () => {
  if (!('BarcodeDetector' in window)) return;
  try {
    const wanted = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'];
    const supported = window.BarcodeDetector.getSupportedFormats
      ? await window.BarcodeDetector.getSupportedFormats()
      : wanted;
    const formats = wanted.filter(f => supported.includes(f));
    if (formats.length) barcodeDetector = new window.BarcodeDetector({ formats });
  } catch {}
})();

function renderEanCard(code, fmt = 'EAN') {
  const clean = String(code || '').trim();
  if (!clean) return;
  const isIsbn = /^(978|979)\d{10}$/.test(clean);
  const tag = isIsbn ? 'ISBN-13  |  0 TOKENÓW' : `${String(fmt).toUpperCase().replace('_', '-')}  |  0 TOKENÓW`;
  const q = encodeURIComponent(clean);

  C.replaceChildren();
  const p = tile(C, 'selected');
  el(p, 'span', tag, 'meta');
  el(p, 'div', clean, 'ean-code');
  el(p, 'div', isIsbn ? 'Książka / wydawnictwo — sprawdź ceny po ISBN' : 'Kod kreskowy — otwórz od razu sprzedane aukcje', 'scan-note');

  const linksRow = row(p);
  linksRow.style.marginTop = '10px';
  const targets = [
    ['eBay Sold', `https://www.ebay.de/sch/i.html?LH_Sold=1&LH_Complete=1&_nkw=${q}`],
    ['eBay aktywne', `https://www.ebay.de/sch/i.html?_nkw=${q}`],
    ['Allegro', `https://allegrolokalnie.pl/oferty/q/${q}`],
    ['OLX', `https://www.olx.pl/oferty/q-${q}/`],
    ['Google', `https://www.google.com/search?q=${q}`]
  ];
  for (const [lbl, u] of targets) {
    const lk = el(linksRow, 'a', lbl, 'link-chip');
    lk.href = u;
    lk.target = '_blank';
    lk.rel = 'noopener noreferrer';
    lk.onclick = e => e.stopPropagation();
  }

  const foot = el(p, 'div', '', 'card-foot');
  btn(foot, 'Kupiłem', () => edit({ name: `${isIsbn ? 'ISBN' : 'EAN'} ${clean}`, notes: `Kod: ${clean}` }), 'btn-primary btn-sm');
  btn(foot, 'Kopiuj', async () => {
    try { await navigator.clipboard.writeText(clean); say('Skopiowano kod'); }
    catch { say(clean); }
  }, 'btn-ghost btn-sm');
  btn(foot, 'Wpisz inny', openManualEan, 'btn-ghost btn-sm');
  S.textContent = 'Odczytano kod · ' + clean;
}

function openManualEan() {
  pause();
  sheet('Kod EAN / ISBN');
  const form = el(A, 'form');
  const inp = field(form, 'Wpisz kod z opakowania lub książki', lastCode || '', 'text');
  inp.inputMode = 'numeric';
  inp.placeholder = 'np. 5026555423120 lub 978832830...';
  inp.required = true;
  const go = el(form, 'button', 'Szukaj po kodzie', 'btn-primary btn-full');
  go.style.marginTop = '12px';
  form.onsubmit = e => {
    e.preventDefault();
    const val = inp.value.trim();
    if (!val) return;
    lastCode = val;
    D.close();
    renderEanCard(val, 'KOD');
  };
  setTimeout(() => inp.focus(), 80);
}

async function detectBarcodeOnce(fromClick = false) {
  if (!barcodeDetector) {
    if (fromClick) openManualEan();
    return;
  }
  if (eanBusy || !ready()) return;
  eanBusy = true;
  try {
    const found = await barcodeDetector.detect(v);
    const hit = found?.find(x => x.rawValue);
    if (hit) {
      const code = hit.rawValue.trim();
      const tNow = performance.now();
      if (fromClick || code !== lastCode || tNow - lastCodeAt > 2600) {
        lastCode = code;
        lastCodeAt = tNow;
        navigator.vibrate?.(60);
        renderEanCard(code, hit.format || 'EAN');
      }
    } else if (fromClick) {
      say('Nie wykryto kodu · przybliż lub wpisz ręcznie');
    }
  } catch {
    if (fromClick) openManualEan();
  } finally {
    eanBusy = false;
  }
}

/* Camera & Live Loop */
let track, caps = {}, digital = 1, session = 0, auto = false, prev, last, stable = 0, next = 0, changing = false, frameURL;

function pause() {
  auto = false;
  $('#live').classList.remove('on');
}

function stop() {
  pause();
  session++;
  v.srcObject?.getTracks().forEach(t => t.stop());
  v.srcObject = null;
  track = null;
  scannerEl.classList.add('cam-off');
  digital = 1;
  v.style.transform = '';
  $('#torch').hidden = true;
  $('#torch').classList.remove('on');
  changing = false;
  prev = last = null;
  stable = 0;
}

async function setCamera(opts) {
  const t = track;
  if (!t) return false;
  try { await t.applyConstraints({ advanced: [opts] }); return t === track; }
  catch { return false; }
}

async function zoom(z) {
  if (!track || changing || job) return;
  const t = track;
  changing = true;
  try {
    if (caps.zoom) {
      const { min, max, step } = caps.zoom, s = step || .01;
      await setCamera({ zoom: Math.max(min, Math.min(max, min + Math.round((z - min) / s) * s)) });
    }
    if (t !== track) return;
    digital = Math.max(1, z / (t.getSettings().zoom || 1));
    v.style.transform = `scale(${digital})`;
    prev = last = null;
    stable = 0;
    next = performance.now() + 300;
    all('#zoom button').forEach(x => x.classList.toggle('on', +x.dataset.z === z));
  } finally {
    if (t === track) changing = false;
  }
}

async function start() {
  if (tab || !F.hidden || document.hidden) return;
  stop();
  const id = session;
  S.textContent = 'Uruchamiam kamerę…';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }
    });
    if (id !== session) { stream.getTracks().forEach(t => t.stop()); return; }
    v.srcObject = stream;
    track = stream.getVideoTracks()[0];
    if (track.getSettings().facingMode === 'user') throw Error();
    scannerEl.classList.remove('cam-off');
    track.onended = () => { if (id === session) { stop(); S.textContent = 'Kamera wyłączona'; } };
    await v.play();
    if (id !== session) return;
    caps = track.getCapabilities?.() || {};
    $('#torch').hidden = !caps.torch;
    if (caps.focusMode?.includes('continuous')) await setCamera({ focusMode: 'continuous' });
    if (id !== session) return;
    await zoom(1);
    if (id === session && !job) S.textContent = defaultStatus();
  } catch {
    if (id === session) { stop(); S.textContent = 'Włącz dostęp do kamery'; }
  }
}

$('#power').onclick = () => {
  abort();
  if (!F.hidden) return resetFrame();
  if (track) { stop(); S.textContent = 'Kamera wyłączona'; }
  else start();
};

$('#torch').onclick = async () => {
  const b = $('#torch'), on = !b.classList.contains('on');
  if (await setCamera({ torch: on })) b.classList.toggle('on', track.getSettings().torch ?? on);
  else say('Latarka niedostępna');
};

all('#zoom button').forEach(b => { b.onclick = () => zoom(+b.dataset.z); });

function changeMode(m) {
  pause();
  abort();
  mode = m;
  scannerEl.classList.remove('mode-single', 'mode-multi', 'mode-ean');
  scannerEl.classList.add('mode-' + m);
  $('#single').classList.toggle('on', m === 'single');
  $('#multi').classList.toggle('on', m === 'multi');
  $('#ean').classList.toggle('on', m === 'ean');
  $('#live').disabled = m !== 'single';
  C.replaceChildren();
  last = prev = null;
  S.textContent = defaultStatus();
  if (m === 'ean' && !barcodeDetector) {
    say('Przeglądarka bez auto-skanu EAN · dotknij spustu, by wpisać kod');
  }
}

for (const m of ['single', 'multi', 'ean']) $('#' + m).onclick = () => changeMode(m);

function crop(focused = false) {
  const w = v.videoWidth, h = v.videoHeight;
  const k = Math.max(v.clientWidth / w, v.clientHeight / h) * digital;
  const cw = v.clientWidth / k, ch = v.clientHeight / k;
  const vx = (w - cw) / 2, vy = (h - ch) / 2;
  if (!focused) return [vx, vy, cw, ch];
  const fw = cw * 0.75, fh = ch * 0.75;
  const fx = Math.max(0, Math.min(w - fw, vx + (cw - fw) / 2));
  const fy = Math.max(0, Math.min(h - fh, vy + (ch - fh) * 0.42));
  return [fx, fy, fw, fh];
}

const tiny = document.createElement('canvas');
tiny.width = tiny.height = 48;
const ctx = tiny.getContext('2d', { willReadFrequently: true });

function sample() {
  ctx.drawImage(v, ...crop(), 0, 0, 48, 48);
  const pix = ctx.getImageData(0, 0, 48, 48).data, a = new Uint8Array(2304);
  for (let i = 0; i < a.length; i++) a[i] = (pix[4 * i] + 2 * pix[4 * i + 1] + pix[4 * i + 2]) >> 2;
  return a;
}

function mad(a, b) {
  if (!b) return 255;
  let n = 0;
  for (let i = 0; i < a.length; i++) n += Math.abs(a[i] - b[i]);
  return n / a.length;
}

const ready = () => track && v.readyState >= 2 && v.videoWidth && !tab && !D.open && !changing && !document.hidden && F.hidden;

$('#live').onclick = () => {
  if (auto) { pause(); abort(); return; }
  if (!ready() || job || mode !== 'single') return;
  auto = true;
  last = prev = null;
  $('#live').classList.add('on');
  S.textContent = 'LIVE · przytrzymaj kadr';
};

setInterval(() => {
  if (!ready() || job) return;
  if (mode === 'ean') {
    if (barcodeDetector) detectBarcodeOnce(false);
    return;
  }
  if (!auto || performance.now() < next) return;
  const a = sample();
  stable = mad(a, prev) < 6 ? stable + 1 : 0;
  prev = a;
  if (last && mad(a, last) > 18) C.replaceChildren();
  if (stable >= 2 && mad(a, last) >= 11) run(() => scan(v, a))();
}, 240);

/* IndexedDB Offline Queue */
function queue(action, key) {
  return new Promise((ok, no) => {
    const r = indexedDB.open('floh-v2', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('photos', { keyPath: 'id' });
    r.onerror = () => no(Error('Brak dostępu do kolejki'));
    r.onsuccess = () => {
      const db = r.result, tx = db.transaction('photos', 'readwrite'), s = tx.objectStore('photos');
      const q = action === 'getAll' ? s.getAll() : s[action](key);
      tx.oncomplete = () => { db.close(); ok(q.result); };
      tx.onabort = () => no(Error('Nie zapisano zdjęcia. Sprawdź wolne miejsce.'));
    };
  });
}

function resetFrame() {
  abort();
  if (frameURL) URL.revokeObjectURL(frameURL);
  frameURL = null;
  F.replaceChildren();
  F.hidden = $('#again').hidden = true;
  scannerEl.classList.remove('frozen');
  $('#tools').hidden = false;
  C.replaceChildren();
  if (!track) start();
}

$('#again').onclick = resetFrame;

function freeze(blob) {
  stop();
  F.hidden = $('#again').hidden = false;
  scannerEl.classList.add('frozen');
  $('#tools').hidden = true;
  const p = el(F, 'div'), img = el(p, 'img');
  img.onload = fit;
  img.src = frameURL = URL.createObjectURL(blob);
}

function fit() {
  const img = $('#frame img');
  if (!img?.naturalWidth) return;
  const a = img.naturalWidth, b = img.naturalHeight;
  const k = Math.min(F.clientWidth / a, F.clientHeight / b);
  Object.assign(img.parentNode.style, {
    width: a * k + 'px', height: b * k + 'px',
    top: (F.clientHeight - b * k) / 2 + 'px',
    left: (F.clientWidth - a * k) / 2 + 'px'
  });
}

window.addEventListener('resize', fit);

async function scan(src, motion = null, queued = null) {
  if (job) return;
  if (mode === 'ean' && !queued) {
    await detectBarcodeOnce(true);
    return;
  }
  const id = ++epoch, ctrl = job = new AbortController(), multi = (queued?.mode || mode) === 'multi';
  next = performance.now() + 1750;
  C.replaceChildren();
  startScanTimer(multi ? 'Stół…' : 'Analizuję…');
  let entry = queued;
  try {
    if (!entry) entry = { id: uid(), mode: multi ? 'multi' : 'single', blob: await compress(src, multi) };
    if (epoch !== id) return;
    if (multi) freeze(entry.blob);
    if (!navigator.onLine) throw Error('Brak połączenia');
    const d = await api((multi ? 'scan-multi' : 'scan') + '?uid=' + entry.id, 'POST', entry.blob, ctrl, multi ? 42000 : 30000);
    if (epoch !== id) return;
    if (queued) await queue('delete', entry.id);
    if (epoch !== id) return;
    last = motion;
    stopScanTimer();
    if (!d.items.length) { S.textContent = 'Brak rozpoznanych przedmiotów'; return; }
    if (motion && (!ready() || mad(sample(), motion) > 19)) { S.textContent = 'Zapisano w Historii'; return; }
    current = d;
    draw();
    announce(d);
    const elapsed = ((performance.now() - scanStart) / 1000).toFixed(1).replace('.', ',');
    S.textContent = `Gotowe (${elapsed} s) · dotknij karty`;
    if (!multi && d.pending) {
      startScanTimer('eBay.de…');
      const z = await api('market/' + d.id, 'POST', undefined, ctrl, 15000);
      if (epoch === id) {
        stopScanTimer();
        current = z;
        draw();
        S.textContent = z.warning || 'LIVE eBay.de';
      }
    }
  } catch (e) {
    if (id !== epoch) return;
    stopScanTimer();
    pause();
    S.textContent = 'Spróbuj ponownie';
    if (entry && !queued && /Brak połączenia|Przekroczono czas/.test(e.message) && !ctrl.signal.aborted) {
      await queue('put', entry);
      say('Zapisano w kolejce offline (Historia)');
    } else say(e.message);
  } finally {
    if (epoch === id) { stopScanTimer(); job = null; }
  }
}

v.onclick = $('#shot').onclick = run(() => {
  if (mode === 'ean') return barcodeDetector && ready() ? detectBarcodeOnce(true) : openManualEan();
  return ready() ? scan(v) : start();
});
$('#gallery').onclick = () => {
  pause();
  abort();
  if (mode === 'ean') changeMode('single');
  choose(b => scan(b));
};
$('#last').onclick = run(async () => {
  const d = current || (await api('history'))[0];
  if (d) detail(d, 0);
  else say('Brak zapisanych skanów');
});

function announce(d) {
  const a = d.items[0];
  if (d.wishlist_hit) {
    navigator.vibrate?.([120, 60, 120]);
  } else if (d.items.some(x => label(x) === 'Perełki')) {
    navigator.vibrate?.([70, 40, 70]);
  }
  if (cfg.audio && window.speechSynthesis) {
    const x = new SpeechSynthesisUtterance(
      `${a.name}. ${label(a)}. Maksymalnie ${money(limit(a))}. ` +
      (cfg.full ? `${range(a)}. ${a.reason} ${a.inspection_tip}` : '')
    );
    x.lang = 'pl-PL';
    speechSynthesis.cancel();
    speechSynthesis.speak(x);
  }
}

/* Pricing & Verdicts */
const risk = a => a.verdict === 'UWAGA_PODROBKA' || a.deep_check?.authenticity_status === 'WYSOKIE_RYZYKO_PODROBKI';
const low = a => a.market?.low ?? a.deep_check?.revised_est_low_eur ?? a.est_low_eur;
const high = a => Math.max(low(a), a.market?.high ?? a.deep_check?.revised_est_high_eur ?? a.est_high_eur);
const limit = a => {
  if (risk(a)) return 0;
  if (a.market?.low) return Math.min(low(a), Math.round(a.market.low * 0.45 * 100) / 100);
  return Math.min(low(a), a.deep_check?.revised_max_buy_eur ?? a.max_buy_eur);
};
const range = a => money(low(a)) + ' – ' + money(high(a));
const target = (a, mult = 1) => {
  const base = low(a) * mult;
  const maxLim = limit(a) * mult;
  return Math.max(0, Math.min(maxLim, cfg.threshold === 'EUR' ? net(base) - cfg.minimum : net(base) / (1 + cfg.minimum / 100)));
};
const label = a => risk(a) ? 'Podróbki' : a.verdict === 'ODPAD' ? 'Odpad' : limit(a) > 0 && target(a) >= limit(a) ? 'Perełki' : 'Średniaki';
const color = a => ({ 'Perełki': '#82d9ae', 'Średniaki': '#e2ba72', 'Odpad': '#7d8582', 'Podróbki': '#e07b70' })[label(a)];

function select(i, scroll = true) {
  [...C.children].forEach((x, j) => x.classList.toggle('selected', i === j));
  all('.box').forEach(x => x.classList.toggle('selected', +x.dataset.i === i));
  if (scroll) C.children[i]?.scrollIntoView({ block: 'nearest', inline: 'center' });
}

function draw() {
  C.replaceChildren();
  all('.box').forEach(x => x.remove());
  const d = current;
  if (!d) return;
  d.items.forEach((a, i) => {
    if (!F.hidden && a.bbox) {
      const [x, y, w, h] = a.bbox;
      const b = btn(F.firstChild, '', () => select(i), 'box');
      el(b, 'span', '#' + (i + 1));
      b.dataset.i = i;
      Object.assign(b.style, {
        left: x * 100 + '%', top: y * 100 + '%',
        width: w * 100 + '%', height: h * 100 + '%',
        color: color(a)
      });
    }
    const p = tile(C);
    p.onclick = () => select(i, false);
    summary(p, d, i, true);
    const foot = el(p, 'div', '', 'card-foot');
    btn(foot, 'Kupiłem', () => edit({}, d, i), 'btn-primary btn-sm');
    btn(foot, 'Legit Check', () => deepMenu(d, i), 'deep btn-sm');
    const eb = el(foot, 'a', 'eBay Sold', 'btn-ghost btn-sm');
    eb.href = 'https://www.ebay.de/sch/i.html?LH_Sold=1&LH_Complete=1&_nkw=' + encodeURIComponent(queryFor(a));
    eb.target = '_blank';
    eb.rel = 'noopener noreferrer';
    eb.onclick = e => e.stopPropagation();
  });
  select(0, false);
}

C.onscroll = () => {
  if (C.firstChild) select(Math.round(C.scrollLeft / (C.firstChild.offsetWidth + 10)), false);
};

function summary(p, d, i, overCam = false) {
  const a = d.items[i];
  const b = btn(p, '', () => {
    if (overCam) select(i, false);
    detail(d, i);
  }, 'scan-click');

  const body = el(b, 'div', '', 'scan-body');
  const srcTag = a.deep_check ? 'LEGIT CHECK' : (a.source || 'EST. AI');
  const rankTag = d.kind === 'multi' ? `#${i + 1}/${d.items.length}  |  ` : '';
  el(body, 'span', `${rankTag}${srcTag}  |  ${a.confidence}%  |  ${a.category}`, 'meta');
  el(body, 'span', (a.wishlist_hit ? '★ WISHLIST · ' : '') + a.name, 'scan-title');
  el(body, 'strong', range(a), 'price');

  const sub = el(body, 'div', '', 'scan-sub');
  const dot = el(sub, 'span', '', 'dot');
  dot.style.background = color(a);
  el(sub, 'span', `${label(a)} · Limit ${money(limit(a))}`);

  const noteTxt = overCam ? (a.reason || a.inspection_tip) : (stamp(d.ts) + (a.note ? ' · ' + a.note : ''));
  if (noteTxt) el(body, 'div', noteTxt, 'scan-note');

  if (d.thumb && !overCam) {
    const img = el(b, 'img', '', 'thumb');
    img.src = d.thumb;
    img.alt = '';
  }
}

function update(d) {
  if (current?.id === d.id) { current = d; draw(); }
  const j = hist.findIndex(x => x.id === d.id);
  if (j >= 0) hist[j] = d;
  if (tab === 1) renderHistory();
}

async function modify(d, i, data) {
  const z = await api('history/' + d.id + '?item_index=' + i, 'PATCH', data);
  Object.assign(d, z);
  update(z);
  return z;
}

async function external(d, i, deep, blob) {
  pause();
  abort();
  sheet(deep ? 'Głęboka analiza' : 'eBay.de Sold');
  const id = epoch, ctrl = job = new AbortController();
  el(A, 'p', deep ? 'Analizuję detale na mocniejszym modelu (do 65 s)…' : 'Sprawdzam zakończone aukcje na eBay.de…');
  btn(A, 'Anuluj', () => D.close(), 'btn-ghost');
  try {
    const z = await api((deep ? 'deep-check?scan_id=' + d.id + '&' : 'market/' + d.id + '?') + 'item_index=' + i, 'POST', blob, ctrl, deep ? 65000 : 15000);
    if (epoch !== id) return;
    update(z);
    detail(z, i);
    if (z.warning) say(z.warning);
  } catch (e) {
    if (epoch === id) { detail(d, i); say(e.message); }
  } finally {
    if (epoch === id) job = null;
  }
}

const market = (d, i) => external(d, i, false);

function deepMenu(d, i) {
  pause();
  abort();
  sheet('Legit Check');
  const box = tile(A);
  el(box, 'span', 'GŁĘBOKA WERYFIKACJA AI', 'meta');
  el(box, 'h2', d.items[i].name);
  el(box, 'p', 'Sprawdza detale, rzadkość, checklistę testów przy stoisku oraz skrypty negocjacji.');
  const stack = el(A, 'div', '', 'row wrap');
  btn(stack, 'Analizuj obecne zdjęcie', () => external(d, i, true), 'btn-primary btn-full');
  btn(stack, 'Zrób zbliżenie detalu (metka / sygnatura)', () => {
    const rv = rev;
    choose(async file => {
      const b = await compress(file, true, true);
      if (rv === rev && D.open) await external(d, i, true, b);
    }, true);
  }, 'deep btn-full');
  btn(stack, 'Dodaj zbliżenie z galerii', () => {
    const rv = rev;
    choose(async file => {
      const b = await compress(file, true, true);
      if (rv === rev && D.open) await external(d, i, true, b);
    }, false);
  }, 'btn-ghost btn-full');
  btn(stack, 'Wróć do szczegółów', () => detail(d, i), 'btn-ghost btn-sm');
}

function copy(p, text) {
  const box = el(p, 'div', '', 'copy-box');
  const t = el(box, 'pre', text);
  btn(box, 'Kopiuj tekst', async () => {
    try {
      await navigator.clipboard.writeText(t.textContent);
      say('Skopiowano do schowka');
    } catch {
      const r = document.createRange();
      r.selectNodeContents(t);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      say('Zaznaczono tekst');
    }
  }, 'btn-ghost btn-sm');
}

/* Detail Bottom Sheet (Deduplicated links + Untested Risk Toggle) */
function detail(d, i) {
  pause();
  abort();
  sheet(stamp(d.ts));
  const a = d.items[i], x = a.deep_check, m = a.market, version = rev;

  if (d.kind === 'multi') {
    const r = el(A, 'div', '', 'chips');
    r.style.margin = '0 0 12px';
    r.style.padding = '0';
    d.items.forEach((h, j) => btn(r, '#' + (j + 1) + ' ' + h.name, () => detail(d, j), i === j ? 'on' : ''));
  }

  const top = el(A, 'div', '', 'row');
  top.style.alignItems = 'flex-start';
  const info = el(top, 'div', '', 'scan-body');
  el(info, 'span', `${a.category}  |  ${a.confidence}%  |  ${x ? 'LEGIT CHECK' : (a.source || 'EST. AI')}`, 'meta');
  el(info, 'h2', a.name);
  if (d.thumb) {
    const img = el(top, 'img', '', 'thumb');
    img.src = d.thumb;
    img.onclick = () => {
      const f = $('#photo img');
      f.onerror = () => { f.onerror = null; f.src = d.thumb; };
      f.src = '/api/scans/' + d.id + '/image';
      $('#photo').showModal();
    };
  }

  const priceCard = tile(A);
  priceCard.style.marginTop = '12px';
  el(priceCard, 'span', m ? `LIVE eBay.de  |  MEDIANA ${money(m.median)}` : 'SZACOWANA WARTOŚĆ (EST. AI)', 'meta');
  el(priceCard, 'strong', range(a), 'hero-val');
  const sub = el(priceCard, 'div', '', 'scan-sub');
  const dot = el(sub, 'span', '', 'dot');
  dot.style.background = color(a);
  el(sub, 'span', `${label(a)} · Max zakup ${money(limit(a))}`);
  el(priceCard, 'p', ({ SZYBKA: 'Płynność: szybka', SREDNIA: 'Płynność: średnia', NISZOWA: 'Płynność: niszowa' }[a.liquidity] || 'Płynność: brak danych') + ' · ' + (a.best_platform || '—'));
  if (a.reason || a.inspection_tip) el(priceCard, 'p', [a.reason, a.inspection_tip].filter(Boolean).join(' '));

  const act = row(A);
  act.style.marginBottom = '10px';
  const buyBtn = btn(act, 'Kupiłem', () => edit({}, d, i, note.value), 'btn-primary');
  buyBtn.style.flex = '1';
  const star = btn(act, a.starred ? '★ Zapisano' : '☆ Wrócę tu', async () => {
    const z = await modify(d, i, { starred: !d.items[i].starred });
    star.textContent = z.items[i].starred ? '★ Zapisano' : '☆ Wrócę tu';
  }, 'btn-ghost');
  btn(A, 'Głęboka analiza / Legit Check', () => deepMenu(d, i), 'deep btn-full');

  /* Single consolidated external links bar right at the top */
  const qTop = encodeURIComponent(queryFor(a));
  const ql = row(A);
  ql.style.marginTop = '10px';
  function addLink(lbl, u) {
    const lk = el(ql, 'a', lbl, 'link-chip');
    lk.href = u;
    lk.target = '_blank';
    lk.rel = 'noopener noreferrer';
  }
  const linkEntries = Object.entries(a.links || {});
  const labelsMap = { body: 'Korpus', lens: 'Obiektyw', kit: 'Zestaw', watch: 'Zegarek', ebay: '' };
  if (linkEntries.length > 1) {
    for (const [k, item] of linkEntries) {
      const suffix = labelsMap[k] ? ' · ' + labelsMap[k] : '';
      addLink('eBay Sold' + suffix, 'https://www.ebay.de/sch/i.html?LH_Sold=1&LH_Complete=1&_nkw=' + encodeURIComponent(item.query));
    }
  } else {
    addLink('eBay Sold', 'https://www.ebay.de/sch/i.html?LH_Sold=1&LH_Complete=1&_nkw=' + qTop);
  }
  addLink('eBay aktywne', 'https://www.ebay.de/sch/i.html?_nkw=' + qTop);
  addLink('OLX', 'https://www.olx.pl/oferty/q-' + encodeURIComponent(a.name.replace(/\s+/g, '-')) + '/');
  addLink('Allegro Lokalnie', 'https://allegrolokalnie.pl/oferty/q/' + qTop);

  /* Manual Model Correction (no new AI scan needed) */
  const fixBox = el(A, 'details', '', 'tile');
  fixBox.style.marginTop = '12px';
  const fixSum = el(fixBox, 'summary');
  fixSum.innerHTML = '<span>Popraw model / frazę wyszukiwania</span><svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>';
  const fixBody = el(fixBox, 'div', '', 'acc-body');
  const fixInp = field(fixBody, 'Dokładna nazwa lub symbol modelu', a.name || '', 'text');
  fixInp.placeholder = 'np. Fujifilm FinePix A610';
  const fixRow = row(fixBody);
  btn(fixRow, 'Zapisz i odśwież linki', async () => {
    const val = fixInp.value.trim();
    if (!val) return say('Wpisz nazwę modelu');
    const z = await modify(d, i, { name: val, ebay_query: val });
    detail(z, i);
    say('Zaktualizowano model i linki');
  }, 'btn-primary btn-sm');
  if (diag.serp) {
    btn(fixRow, 'Zapisz + eBay LIVE', async () => {
      const val = fixInp.value.trim();
      if (!val) return say('Wpisz nazwę modelu');
      const z = await modify(d, i, { name: val, ebay_query: val });
      await market(z, i);
    }, 'btn-ghost btn-sm');
  }

  /* Live Profit Calculator with Untested / Damaged (-40%) Toggle */
  const calc = tile(A);
  calc.style.marginTop = '12px';
  el(calc, 'span', 'KALKULATOR PRZY STOISKU', 'meta');
  const price = field(calc, `Cena sprzedawcy (${cfg.currency})`, '', 'number');
  const riskWrap = el(calc, 'div', '', 'risk-pill');
  const untested = field(riskWrap, 'Niesprawdzony / uszkodzony (−40%)', false, 'checkbox');
  const out = el(calc, 'strong', '', 'hero-val');
  out.style.fontSize = '19px';
  const hint = el(calc, 'small', '');

  function recalc() {
    const mult = untested.checked ? 0.6 : 1;
    const baseLow = low(a) * mult;
    const t = Math.floor(target(a, mult) * factor(cfg.currency) * 100) / 100 / factor(cfg.currency);
    hint.textContent = `${untested.checked ? 'Baza −40%: ' : 'Baza: '}${money(baseLow)} − ${cfg.commission}% − ${money(cfg.costs)} · Bezpieczny limit: ${money(t)}`;
    if (!price.value || +price.value < 0) {
      out.textContent = '';
      return;
    }
    const b = +price.value / factor(cfg.currency);
    const p = net(baseLow) - b;
    const go = t > 0 && b <= t && !risk(a) && a.verdict !== 'ODPAD';
    const haggle = !go && t > 0 && p > 0 && !risk(a) && a.verdict !== 'ODPAD';
    out.style.color = go ? 'var(--good)' : haggle ? 'var(--mid)' : 'var(--bad)';
    out.textContent = `${go ? 'BIERZ' : haggle ? 'TARGUJ DO ' + money(t) : 'ODPUŚĆ'} · ${money(p)} · ROI ${roi(p, b)}`;
  }
  price.oninput = recalc;
  untested.onchange = recalc;
  recalc();

  /* Deep Check Result */
  if (x) {
    const p = tile(A);
    el(p, 'span', `LEGIT CHECK  |  ${x.rarity_level || 'OCENA'}`, 'meta');
    el(p, 'h2', x.exact_model_guess);
    el(p, 'p', `${x.authenticity_status.replaceAll('_', ' ')} (${x.authenticity_score}%)`);
    if (x.summary) el(p, 'p', x.summary);
    el(p, 'strong', `${range(a)} · limit ${money(limit(a))}`, 'price');

    if (x.on_site_checklist?.length) {
      el(p, 'h3', 'Sprawdź na miejscu');
      const checks = x.on_site_checklist.map((t, j) => checkItem(p, t, (a.checked || []).includes(j)));
      for (const c of checks) {
        c.onchange = run(async () => {
          checks.forEach(b => { b.disabled = true; });
          try { await modify(d, i, { checked: checks.flatMap((b, j) => b.checked ? [j] : []) }); }
          catch (e) { c.checked = !c.checked; throw e; }
          finally { checks.forEach(b => { b.disabled = false; }); }
        });
      }
    }
    if (x.red_flags?.length) {
      el(p, 'h3', 'Na co uważać');
      x.red_flags.forEach(t => el(p, 'p', '• ' + t));
    }
    if (x.missing_photo_request) el(p, 'p', x.missing_photo_request);
    if (x.part_out_advice) {
      el(p, 'h3', 'Na części czy całość');
      el(p, 'p', x.part_out_advice);
    }
    for (const [lang, t] of [['PL', x.negotiation_script_pl], ['DE', x.negotiation_script_de]]) {
      if (t) { el(p, 'h3', 'Negocjacje · ' + lang); copy(p, t); }
    }
  }

  /* Notes */
  const noteCard = tile(A);
  const note = field(noteCard, 'Notatka ze stoiska', a.note || '', 'textarea');
  const nr = row(noteCard);
  btn(nr, 'Zapisz notatkę', async () => { await modify(d, i, { note: note.value }); say('Zapisano notatkę'); }, 'btn-ghost btn-sm');
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (Rec) {
    btn(nr, 'Dyktuj', () => {
      const rec = new Rec();
      rec.lang = 'pl-PL';
      rec.onresult = e => { note.value = (note.value + ' ' + e.results[0][0].transcript).trim().slice(0, 600); };
      rec.onerror = () => say('Dyktowanie niedostępne');
      rec.start();
    }, 'btn-ghost btn-sm');
  }

  /* Market & Details */
  const marketCard = tile(A);
  el(marketCard, 'span', 'RYNEK I WYCENA', 'meta');
  el(marketCard, 'p', 'EST. AI: ' + money(a.est_low_eur) + ' – ' + money(a.est_high_eur));
  if (m) {
    el(marketCard, 'strong', 'Mediana ' + money(m.median), 'hero-val');
    el(marketCard, 'p', `${m.kept} z ${m.n} sprzedaży · ${money(m.low)} – ${money(m.high)} · ${stamp(m.ts)}`);
  }
  if (diag.serp) btn(marketCard, 'Pobierz medianę z eBay.de', () => market(d, i), 'btn-ghost btn-sm');

  const pair = y => y.map(money).join(' – ');
  if (a.total_working_eur?.[1]) el(marketCard, 'p', `Sprawny: ${pair(a.total_working_eur)} · uszkodzony: ${pair(a.total_defect_eur)}`);
  for (const t of [a.body, a.lens]) {
    if (t?.name) el(marketCard, 'p', `${t.name} ${t.specs || ''} · sprawny ${pair(t.working_eur)} · uszkodzony ${pair(t.defect_eur)}`);
  }
  if (a.category.toUpperCase() === 'WATCH' && a.watch) {
    el(marketCard, 'p', [a.watch.brand, a.watch.model_ref, a.watch.movement, 'Ryzyko: ' + a.watch.fake_risk, a.watch.fake_note].filter(Boolean).join(' · '));
  }
  if (a.parts) el(marketCard, 'p', 'Na części: ' + a.parts);

  const args = [...new Set([a.negotiation_hint, ...(a.arguments || [])])].filter(Boolean);
  if (args.length) {
    el(A, 'h3', 'Argumenty do negocjacji');
    const ac = tile(A);
    args.forEach(t => el(ac, 'p', '• ' + t));
  }

  /* Ad Generator */
  if (!risk(a)) {
    el(A, 'h3', 'Gotowe ogłoszenie');
    const seg = el(A, 'div', '', 'seg-bar');
    const adWrap = el(A, 'div');
    const bPl = btn(seg, 'OLX / Vinted', () => showAd(false), 'on');
    const bDe = btn(seg, 'eBay.de (DE)', () => showAd(true));
    function showAd(de) {
      bPl.classList.toggle('on', !de);
      bDe.classList.toggle('on', de);
      adWrap.replaceChildren();
      copy(adWrap, de
        ? `${(a.title_de || a.name).slice(0, 80)}\n${a.condition_de || 'Funktion nicht geprüft. Zustand siehe Fotos.'}\nPrivatverkauf, keine Garantie oder Rücknahme.`
        : `${a.name}\nNa sprzedaż ${a.name}. ${a.condition_pl || 'Sprawność niepotwierdzona. Stan jak na zdjęciach.'}\n#${a.category} #${a.name.split(' ')[0]}`
      );
    }
    showAd(false);
  }

  if (inv.some(b => b.status === 'stock' && b.name.toLowerCase() === a.name.toLowerCase())) {
    el(A, 'p', 'Podobny przedmiot jest już w Magazynie.', 'c-mid');
  }

  const delWrap = el(A, 'div');
  delWrap.style.marginTop = '16px';
  ask(delWrap, 'Usuń sesję z historii', () => erase(d), 'danger btn-full');
  if (version === rev) A.scrollTop = 0;
}

async function erase(d) {
  await api('history/' + d.id, 'DELETE');
  hist = hist.filter(x => x.id !== d.id);
  if (d.id === current?.id) { current = null; resetFrame(); }
  D.close();
  if (tab === 1) renderHistory();
}

async function allHistory() {
  let list = [], before = 0;
  for (;;) {
    const page = await api('history?before=' + before);
    list.push(...page);
    if (page.length < 30) return list;
    before = page.at(-1).id;
  }
}

/* History Tab */
let hf = local('history') || 'Wszystkie';
if (hf === 'Ryzyko podróbki') hf = 'Podróbki';
if (hf === 'Multi-item') hf = 'Cały stół';
if (hf === 'Do obserwacji') hf = 'Zapisane';
let sf = local('stock') || 'Wszystkie', query = '';

function filters(p, choices, active, cb, cls = 'chips') {
  const r = el(p, 'div', '', cls);
  choices.forEach(t => btn(r, t, () => cb(t), active === t ? 'on' : ''));
}

function renderHistory() {
  const parent = $('#results');
  if (!parent) return;
  parent.replaceChildren();
  let offset = 0;
  const entries = [];
  for (const d of hist) {
    const indices = d.items.flatMap((a, i) => {
      const hay = [a.name, a.watch?.brand, a.category, a.note, a.ebay_query].join(' ').toLocaleLowerCase();
      const matchQ = hay.includes(query.toLocaleLowerCase());
      const matchF = hf === 'Wszystkie'
        || hf === label(a)
        || (hf === 'Cały stół' && d.kind === 'multi')
        || (hf === 'Legit Check' && !!a.deep_check)
        || (hf === 'Zapisane' && !!a.starred);
      return matchQ && matchF ? [i] : [];
    });
    if (indices.length) entries.push([d, indices]);
  }

  function more() {
    for (const [d, indices] of entries.slice(offset, offset + 30)) {
      const p = tile(parent);
      if (d.kind === 'multi') el(p, 'span', `CAŁY STÓŁ  |  ${d.items.length} TRAFIEŃ`, 'meta');
      indices.forEach((i, idx) => {
        if (idx > 0) {
          const sep = el(p, 'div');
          sep.style.borderTop = '1px solid var(--border)';
          sep.style.margin = '12px 0';
        }
        const a = d.items[i];
        summary(p, d, i, false);
        const foot = el(p, 'div', '', 'card-foot');
        btn(foot, 'Kupiłem', () => edit({}, d, i), 'btn-ghost btn-sm');
        btn(foot, a.starred ? '★' : '☆', () => modify(d, i, { starred: !a.starred }), 'btn-ghost btn-sm');
        el(foot, 'span', '', 'spacer');
        if (idx === indices.length - 1) ask(foot, 'Usuń', () => erase(d), 'danger btn-sm');
      });
    }
    offset += 30;
    if (entries.length > offset) {
      const b = btn(parent, 'Pokaż starsze', () => { b.remove(); more(); }, 'btn-ghost btn-full');
    }
  }

  more();
  if (!entries.length) el(parent, 'div', 'Brak pasujących skanów', 'empty-state');
}

async function historyUI() {
  const qWrap = el(P, 'div');
  queue('getAll').then(items => {
    if (!items.length) return;
    const q = tile(qWrap);
    el(q, 'span', 'KOLEJKA OFFLINE', 'meta');
    el(q, 'p', pluralPhotos(items.length));
    for (const e of items) {
      const r = row(q);
      r.style.marginTop = '8px';
      btn(r, 'Wyślij (' + (e.mode === 'multi' ? 'stół' : 'pojedynczy') + ')', async () => {
        await navigate(0);
        changeMode(e.mode);
        await scan(null, null, e);
      }, 'btn-primary btn-sm');
      ask(r, 'Usuń', async () => {
        await queue('delete', e.id);
        r.remove();
        if (!q.querySelector('.row')) q.remove();
      }, 'danger btn-sm');
    }
  }).catch(() => {});

  const sw = el(P, 'div', '', 'search-wrap');
  sw.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
  const input = el(sw, 'input');
  input.type = 'search';
  input.value = query;
  input.placeholder = 'Szukaj w historii…';
  input.oninput = () => { query = input.value; renderHistory(); };

  const f = el(P, 'div');
  const hChoices = ['Wszystkie', 'Perełki', 'Średniaki', 'Odpad', 'Podróbki', 'Cały stół', 'Legit Check', 'Zapisane'];
  const chipsRow = el(f, 'div', '', 'chips');
  const chipBtns = hChoices.map((labelTxt, idx) => btn(chipsRow, labelTxt, () => {
    hf = labelTxt;
    local('history', labelTxt);
    chipBtns.forEach((b, j) => b.classList.toggle('on', j === idx));
    chipBtns[idx].scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    renderHistory();
  }, hf === labelTxt ? 'on' : ''));
  const activeChip = chipBtns[hChoices.indexOf(hf)];
  if (activeChip) requestAnimationFrame(() => activeChip.scrollIntoView({ inline: 'center', block: 'nearest' }));

  el(P, 'div').id = 'results';
  renderHistory();
}

/* Inventory Tab */
const currencies = [['EUR', 'EUR (€)'], ['PLN', 'PLN (zł)']];
const eur = (n, c, r) => c === 'PLN' ? n / r : n;
const cost = b => eur(b.buy_price, b.buy_currency, b.buy_rate);
const sold = b => b.status === 'sold';
const value = b => (b.est_low_eur + b.est_high_eur) / 2;
const profit = b => sold(b) ? eur(b.sell_price - b.fees - b.shipping - b.extra, b.sell_currency, b.sell_rate) - cost(b) : net(b.est_low_eur) - cost(b);
const sum = (arr, fn) => arr.reduce((n, b) => n + fn(b), 0);

function edit(b = {}, d = null, i = 0, note, asSold = false) {
  pause();
  abort();
  const a = d?.items[i], selling = asSold || sold(b);
  sheet(b.id ? 'Edytuj wpis' : 'Dodaj do magazynu');
  const inputs = {}, form = el(A, 'form'), key = b.uid || uid();

  function add(k, t, val = '', type = 'text', opts = null) {
    const x = inputs[k] = field(form, t, b[k] ?? val, type, opts);
    x.required = ['name', 'buy_price', 'buy_rate', 'sell_rate', 'ts_bought', 'ts_sold', 'sell_price'].includes(k);
    return x;
  }

  add('name', 'Nazwa przedmiotu', a?.name);
  add('category', 'Kategoria', a?.category || 'other');
  add('ts_bought', 'Data zakupu', day(b.ts_bought), 'date').value = day(b.ts_bought);

  const g1 = el(form, 'div', '', 'grid-2');
  const price = field(g1, 'Cena zakupu', b.buy_price ?? '', 'number');
  price.required = true; inputs.buy_price = price;
  const cur = field(g1, 'Waluta', b.buy_currency ?? cfg.currency, 'text', currencies);
  inputs.buy_currency = cur;

  const rate = add('buy_rate', 'Kurs PLN / EUR', cfg.rate, 'number');
  const preview = el(form, 'small');
  function convert() {
    preview.textContent = rate.value > 0 && price.value ? '≈ ' + num(cur.value === 'EUR' ? price.value * rate.value : price.value / rate.value) + (cur.value === 'EUR' ? ' PLN' : ' EUR') : '';
  }
  for (const x of [price, cur, rate]) x.oninput = convert;
  convert();

  add('location', 'Targ / miejscówka', local('place') || '');
  add('condition', 'Stan', 'Niesprawdzony');
  add('notes', 'Notatka', note ?? a?.note ?? '', 'textarea');

  const g2 = el(form, 'div', '', 'grid-2');
  const lo = field(g2, 'Wycena od (EUR)', b.est_low_eur ?? (a ? low(a) : 0), 'number');
  const hi = field(g2, 'Wycena do (EUR)', b.est_high_eur ?? (a ? high(a) : 0), 'number');
  inputs.est_low_eur = lo; inputs.est_high_eur = hi;

  if (selling) {
    el(form, 'h3', 'Sprzedaż');
    add('ts_sold', 'Data sprzedaży', day(), 'date').value = day(b.ts_sold);
    const gs = el(form, 'div', '', 'grid-2');
    const sp = field(gs, 'Cena sprzedaży', b.sell_price ?? '', 'number');
    sp.required = true; inputs.sell_price = sp;
    const sc = field(gs, 'Waluta sprzedaży', b.sell_currency ?? cfg.currency, 'text', currencies);
    inputs.sell_currency = sc;
    const sr = add('sell_rate', 'Kurs sprzedaży PLN / EUR', cfg.rate, 'number');
    if (!sold(b)) { sp.value = ''; sc.value = cfg.currency; sr.value = cfg.rate; }
    add('platform', 'Platforma', 'OLX', 'text', ['OLX', 'Vinted', 'eBay.de', 'Allegro Lokalnie', 'Inne']);
    if (!inputs.platform.value) inputs.platform.value = 'OLX';
    const gc = el(form, 'div', '', 'grid-2');
    inputs.fees = field(gc, 'Prowizja', b.fees ?? 0, 'number');
    inputs.shipping = field(gc, 'Wysyłka', b.shipping ?? 0, 'number');
    add('extra', 'Inne koszty', 0, 'number');
  }

  const save = el(form, 'button', 'Zapisz w magazynie', 'btn-primary btn-full');
  save.style.marginTop = '14px';
  form.onsubmit = run(async e => {
    e.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    try {
      const p = { uid: key, history_id: d?.id ?? b.history_id ?? null, item_index: b.item_index ?? i, sell_rate: cfg.rate };
      for (const [k, x] of Object.entries(inputs)) {
        p[k] = x.type === 'number' ? +x.value : x.type === 'date' ? new Date(x.value + 'T12:00:00').getTime() / 1000 : x.value;
      }
      await api('inventory' + (b.id ? '/' + b.id : ''), b.id ? 'PUT' : 'POST', p);
      local('place', p.location);
      D.close();
      await navigate(2);
      say('Zapisano w Magazynie');
    } finally { save.disabled = false; }
  });

  if (sold(b)) {
    const rw = el(A, 'div');
    rw.style.marginTop = '10px';
    ask(rw, 'Cofnij sprzedaż', () => edit({ ...b, status: 'stock', ts_sold: null, sell_price: 0, fees: 0, shipping: 0, extra: 0, platform: '' }), 'danger btn-full');
  }
}

async function poster(b) {
  const c = document.createElement('canvas');
  c.width = 1080; c.height = 1200;
  const g = c.getContext('2d');
  g.fillStyle = '#060707';
  g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = 'rgba(255,255,255,0.12)';
  g.lineWidth = 2;
  g.strokeRect(36, 36, 1008, 1128);
  function line(t, y, size = 44, col = '#f5f7f6', weight = '300') {
    g.fillStyle = col;
    g.font = `${weight} ${size}px -apple-system,system-ui,sans-serif`;
    g.fillText(t, 76, y, 928);
  }
  line('FLOHMARKT  |  STRZAŁ DNIA', 108, 28, '#878e8b', '600');
  if (b.thumb) {
    const im = new Image();
    im.src = b.thumb;
    await im.decode();
    const k = Math.min(920 / im.width, 460 / im.height);
    g.drawImage(im, (1080 - im.width * k) / 2, 160, im.width * k, im.height * k);
  }
  line(b.name, 705, 58, '#f5f7f6', '500');
  line('ZAKUP  ·  ' + money(cost(b)) + '  |  ' + day(b.ts_bought), 785, 34, '#878e8b', '400');
  line((sold(b) ? 'SPRZEDANO  ·  ' : 'SZACUNEK OD  ·  ') + money(sold(b) ? eur(b.sell_price, b.sell_currency, b.sell_rate) : b.est_low_eur), 855, 36, '#d2d8d5', '400');
  line((sold(b) ? 'Zysk netto ' : 'Potencjał ') + money(profit(b)), 970, 60, '#82d9ae', '300');
  line('ROI ' + roi(profit(b), cost(b)), 1080, 74, '#f5f7f6', '300');
  c.toBlob(x => x ? download(x, 'strzal-' + b.id + '.png') : say('Błąd PNG'), 'image/png');
}

function stockUI() {
  const stock = inv.filter(x => !sold(x)), done = inv.filter(sold), paid = done.filter(b => cost(b) > 0);
  const today = inv.filter(x => day(x.ts_bought) === day()), spent = sum(today, cost);
  const netProfit = sum(done, profit);

  const grid = el(P, 'div', '', 'grid-kpi');
  const kpis = [
    ['Wydany kapitał', money(sum(inv, cost)), ''],
    ['Wartość na stanie', money(sum(stock, value)), ''],
    ['Zysk netto', money(netProfit), netProfit > 0 ? 'c-good' : netProfit < 0 ? 'c-bad' : ''],
    ['Średnie ROI', paid.length ? num(sum(paid, x => profit(x) / cost(x)) * 100 / paid.length) + '%' : '—', '']
  ];
  for (const [k, t, cls] of kpis) {
    const p = tile(grid);
    el(p, 'span', k, 'meta');
    el(p, 'strong', t, ('hero-val ' + cls).trim());
  }

  const subKpi = el(P, 'small', `Zamrożone: ${money(sum(stock, cost))}  |  ROI portfela: ${roi(netProfit, sum(done, cost))}`);
  subKpi.style.margin = '4px 2px 14px';

  const t = tile(P);
  el(t, 'span', 'KOSZYK DNIA  |  ' + day(), 'meta');
  const m3 = el(t, 'div', '', 'mini-3');
  const dScans = sum(hist.filter(x => day(x.ts) === day()), x => x.items.length);
  for (const [lbl, val] of [['Skany', String(dScans)], ['Zakupy', String(today.length)], ['Wydano', money(spent)]]) {
    const c = el(m3, 'div');
    el(c, 'span', lbl, 'meta');
    el(c, 'b', val);
  }
  el(t, 'p', 'Potencjał niesprzedanych dziś: ' + money(sum(today.filter(x => !sold(x)), profit)));
  if (cfg.budget) {
    el(t, 'strong', 'Pozostały budżet: ' + money(cfg.budget - spent), 'price ' + (spent > cfg.budget ? 'c-bad' : 'c-good'));
  }
  if (today.length) {
    btn(t, 'Karta „Strzał dnia” (PNG)', () => poster([...today].sort((a, b) => profit(b) - profit(a))[0]), 'btn-ghost btn-sm');
  }

  const places = el(P, 'details', '', 'tile');
  const sumEl = el(places, 'summary');
  sumEl.innerHTML = '<span>Ranking miejscówek (zysk)</span><svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>';
  const bodyAcc = el(places, 'div', '', 'acc-body');
  const groups = new Map();
  for (const b of done) {
    const k = b.location || 'Bez lokalizacji';
    groups.set(k, (groups.get(k) || 0) + profit(b));
  }
  if (!groups.size) {
    el(bodyAcc, 'p', 'Brak sprzedanych przedmiotów.');
  } else {
    for (const [k, val] of [...groups].sort((a, b) => b[1] - a[1])) {
      const r = el(bodyAcc, 'div', '', 'diag-row');
      el(r, 'span', k);
      el(r, 'span', money(val), val >= 0 ? 'c-good' : 'c-bad');
    }
  }

  btn(P, '+ Dodaj zakup ręcznie', () => edit(), 'btn-primary btn-full');

  filters(P, ['Wszystkie', 'Na stanie', 'Sprzedane'], sf, f => {
    sf = f;
    local('stock', f);
    renderPageHeader('Magazyn');
    stockUI();
  }, 'seg-bar');

  const list = sf === 'Wszystkie' ? inv : sf === 'Na stanie' ? stock : done;
  if (!list.length) {
    el(P, 'div', 'Brak przedmiotów w tej zakładce', 'empty-state');
    return;
  }

  for (const b of list) {
    const p = tile(P);
    const head = el(p, 'div', '', 'scan-click');
    const body = el(head, 'div', '', 'scan-body');
    el(body, 'span', `${day(b.ts_bought)}  |  ${b.location || 'Bez lokalizacji'}  |  ${b.condition}`, 'meta');
    el(body, 'span', b.name, 'scan-title');
    const pr = profit(b);
    el(body, 'strong', `${sold(b) ? 'Zysk ' : 'Potencjał '}${money(pr)}`, 'price ' + (pr > 0 ? 'c-good' : pr < 0 ? 'c-bad' : ''));
    el(body, 'div', `Zakup ${b.buy_price} ${b.buy_currency} · ROI ${roi(pr, cost(b))}`, 'scan-note');
    if (b.notes) el(body, 'div', b.notes, 'scan-note');
    if (sold(b)) {
      el(body, 'div', `Sprzedano: ${b.platform} · ${day(b.ts_sold)} · ${b.sell_price} ${b.sell_currency}`, 'scan-note');
    } else {
      const n = Math.max(0, Math.floor((Date.now() / 1000 - b.ts_bought) / 86400));
      const age = el(body, 'div', `${n} dni na stanie · wycena ${money(b.est_low_eur)} – ${money(b.est_high_eur)}`, 'scan-note');
      age.classList.add(n > 60 ? 'c-bad' : n >= 14 ? 'c-mid' : 'c-muted');
    }
    if (b.thumb) {
      const img = el(head, 'img', '', 'thumb');
      img.src = b.thumb;
      img.alt = '';
    }

    const foot = el(p, 'div', '', 'card-foot');
    if (!sold(b)) btn(foot, 'Sprzedane', () => edit(b, null, 0, null, true), 'btn-primary btn-sm');
    btn(foot, 'Edytuj', () => edit(b), 'btn-ghost btn-sm');
    btn(foot, 'PNG', () => poster(b), 'btn-ghost btn-sm');
    el(foot, 'span', '', 'spacer');
    ask(foot, 'Usuń', async () => { await api('inventory/' + b.id, 'DELETE'); await navigate(2); });
  }
}

/* Export & Settings (System diagnostics kept hidden) */
async function exportData(k, format) {
  let items = k === 'history' ? await allHistory() : await api('inventory');
  let text = JSON.stringify(items, null, 2);
  if (format === 'csv') {
    if (k === 'history') items = items.flatMap(d => d.items.map(a => ({ ...a, session: d.id, time: fullStamp(d.ts), kind: d.kind })));
    else items = items.map(b => ({ ...b, net_eur: sold(b) ? profit(b) : '', roi: sold(b) ? roi(profit(b), cost(b)) : '' }));
    const keys = [...new Set(items.flatMap(x => Object.keys(x)))].filter(key => key !== 'thumb');
    function cell(val) {
      let s = val && typeof val === 'object' ? JSON.stringify(val) : String(val ?? '');
      if (typeof val === 'string' && /^\s*[=+@-]/.test(s)) s = "'" + s;
      return '"' + s.replaceAll('"', '""') + '"';
    }
    text = '\ufeff' + [keys, ...items.map(x => keys.map(key => x[key]))].map(r => r.map(cell).join(';')).join('\r\n');
  }
  download(new Blob([text], { type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json' }), k + '-' + day() + '.' + format);
}

async function saveSettings(obj) {
  if (!loaded) throw Error('Połącz się z serwerem, aby zapisać.');
  cfg = await api('settings', 'PATCH', obj);
  $('#audio').classList.toggle('on', !!cfg.audio);
  if (!cfg.audio) window.speechSynthesis?.cancel();
}

$('#audio').hidden = !window.speechSynthesis;
$('#audio').onclick = run(() => saveSettings({ ...cfg, audio: !cfg.audio }));

function settingsUI() {
  const f = {};

  el(P, 'h3', 'Wycena i waluta');
  const gVal = tile(P);
  const r1 = el(gVal, 'div', '', 'grid-2');
  f.currency = field(r1, 'Waluta', cfg.currency, 'text', currencies);
  f.rate = field(r1, 'Kurs EUR → PLN', cfg.rate, 'number');
  const r2 = el(gVal, 'div', '', 'grid-2');
  f.threshold = field(r2, 'Próg perełki', cfg.threshold, 'text', [['ROI', 'ROI (%)'], ['EUR', 'Zysk (EUR)']]);
  f.minimum = field(r2, 'Minimalny próg', cfg.minimum, 'number');
  const r3 = el(gVal, 'div', '', 'grid-2');
  f.commission = field(r3, 'Prowizja (%)', cfg.commission, 'number');
  f.costs = field(r3, 'Koszty stałe (EUR)', cfg.costs, 'number');
  f.budget = field(gVal, 'Budżet dzienny EUR (0 = brak limitu)', cfg.budget, 'number');

  el(P, 'h3', 'Skaner i głos');
  const gScan = tile(P);
  f.mode = field(gScan, 'Domyślny tryb startowy', cfg.mode, 'text', [['single', 'Pojedynczy przedmiot'], ['multi', 'Cały stół (Multi-item)']]);
  f.audio = field(gScan, 'Odczyt głosowy wyników', cfg.audio, 'checkbox');
  f.full = field(gScan, 'Rozszerzony komunikat głosowy', cfg.full, 'checkbox');

  el(P, 'h3', 'Lista polowań (Wishlist)');
  const gWish = tile(P);
  const wish = field(gWish, 'Frazy oddzielone przecinkiem', cfg.wishlist.join(', '), 'textarea');
  wish.placeholder = 'np. Nikon, PS2, srebro 925, Walkman';

  btn(P, 'Zapisz ustawienia', async () => {
    const o = { wishlist: wish.value.split(',').map(s => s.trim()).filter(Boolean) };
    for (const [k, x] of Object.entries(f)) {
      o[k] = x.type === 'checkbox' ? x.checked : x.type === 'number' ? +x.value : x.value;
    }
    await saveSettings(o);
    changeMode(cfg.mode);
    say('Ustawienia zapisane');
  }, 'btn-primary btn-full');

  el(P, 'h3', 'Eksport i pamięć');
  const gData = tile(P);
  const ex = el(gData, 'div', '', 'grid-2');
  btn(ex, 'Historia CSV', () => exportData('history', 'csv'), 'btn-ghost btn-sm');
  btn(ex, 'Historia JSON', () => exportData('history', 'json'), 'btn-ghost btn-sm');
  btn(ex, 'Magazyn CSV', () => exportData('inventory', 'csv'), 'btn-ghost btn-sm');
  btn(ex, 'Magazyn JSON', () => exportData('inventory', 'json'), 'btn-ghost btn-sm');

  const cl = el(gData, 'div', '', 'grid-2');
  cl.style.marginTop = '10px';
  ask(cl, 'Wyczyść cache cen', async () => { await api('cache/prices', 'DELETE'); say('Cache cen wyczyszczony'); });
  ask(cl, 'Wyczyść historię', async () => {
    await api('history', 'DELETE');
    hist = []; current = null; C.replaceChildren();
    say('Historia wyczyszczona');
  });

  el(P, 'div', 'Wyceny AI oraz oceny autentyczności mają charakter poglądowy.', 'footnote');
}

function renderPageHeader(title) {
  P.replaceChildren();
  const h = el(P, 'div', '', 'page-head');
  el(h, 'div', headerDate(), 'eyebrow');
  el(h, 'h1', title);
}

async function load() {
  const s = await api('settings');
  cfg = s;
  loaded = true;
  $('#audio').classList.toggle('on', !!s.audio);
  api('diagnostics').then(x => { diag = x; }).catch(() => {});
}

async function navigate(n) {
  const id = ++view;
  tab = n;
  local('tab', n);
  abort();
  stop();
  resetFrame();
  tabs.forEach((b, j) => b.classList.toggle('on', n === j));
  P.hidden = !n;
  scannerEl.hidden = !!n;
  P.replaceChildren();
  P.scrollTop = 0;

  if (!n) {
    if (!loaded) {
      load().then(() => { if (id === view && !job && mode !== 'ean') changeMode(cfg.mode); })
        .catch(() => say('Tryb offline · zdjęcia trafią do kolejki'));
    }
    return;
  }

  renderPageHeader(['Skaner', 'Historia', 'Magazyn', 'Ustawienia'][n]);
  if (n === 1) historyUI();
  const wait = el(P, 'div', 'Ładowanie…', 'empty-state');
  try {
    if (!loaded) await load();
    if (id !== view) return;
    if (n === 3) { settingsUI(); return; }
    const [h, b] = await Promise.all([allHistory(), api('inventory')]);
    if (id !== view) return;
    hist = h;
    inv = b;
    if (n === 1) renderHistory();
    else stockUI();
  } catch (e) {
    if (id === view) {
      say(e.message);
      btn(P, 'Spróbuj ponownie', () => navigate(n), 'btn-ghost btn-full');
    }
  } finally {
    wait.remove();
  }
}

tabs.forEach((b, i) => { b.onclick = run(() => navigate(i)); });

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { stop(); if (!D.open) abort(); }
  else if (!tab && F.hidden && !D.open && !track) start();
});

window.addEventListener('pagehide', () => { stop(); abort(); });
window.addEventListener('online', () => {
  say('Połączenie przywrócone');
  warmupServer();
  if (!loaded) run(load)();
});

if ('serviceWorker' in navigator) {
  const controlled = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (controlled && !job && !D.open && !tab) location.reload();
    else if (controlled) say('Nowa wersja gotowa · odśwież stronę');
  });
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
    .then(r => r.update())
    .catch(() => {});
}

warmupServer();
changeMode('single');
const resume = performance.getEntriesByType('navigation')[0]?.type === 'reload' ? Number(local('tab')) : 0;
navigate([0, 1, 2, 3].includes(resume) ? resume : 0);
