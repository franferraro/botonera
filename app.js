'use strict';
const $ = s => document.querySelector(s);
const KEYS = '1234567890qwertyuiopasdfghjklzxcvbnm'.split('');
const AUDIO_RE = /\.(mp3|wav|ogg|m4a|aac|flac|webm|opus)$/i;

// ---------- Audio engine ----------
const ctx = new (window.AudioContext || window.webkitAudioContext)();
const master = ctx.createGain();
const analyser = ctx.createAnalyser(); analyser.fftSize = 128; analyser.smoothingTimeConstant = .8;
master.connect(analyser); analyser.connect(ctx.destination);

const buffers = new Map();   // id -> AudioBuffer
const peaks = new Map();     // id -> number[]
const loading = new Map();   // id -> Promise
const voices = new Map();    // id -> Set<{src, start, dur, loop}>

// ---------- Estado ----------
const store = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const S = {
  items: [],
  prefs: store('prefs', {}),          // id -> {name,color,key,vol,loop,fav,n}
  uploaded: store('uploaded', []),    // [{id,name}]
  settings: Object.assign({ vol: .8, overlap: true, sort: 'orden' }, store('settings', {})),
  cat: 'Todos', q: '', edit: false, editing: null,
};
const savePrefs = () => localStorage.setItem('prefs', JSON.stringify(S.prefs));
const saveSettings = () => localStorage.setItem('settings', JSON.stringify(S.settings));
const saveUploaded = () => localStorage.setItem('uploaded', JSON.stringify(S.uploaded));
// config.json = ajustes compartidos (base). Los cambios locales van por encima (prototipo).
let BASE = {};
const pref = it => S.prefs[it.id] || (S.prefs[it.id] = Object.create(BASE[it.id] || Object.prototype));
async function loadBase() {
  try { BASE = await (await fetch('config.json', { cache: 'no-store' })).json(); } catch { BASE = {}; }
  for (const id in S.prefs) Object.setPrototypeOf(S.prefs[id], BASE[id] || Object.prototype);
}
function exportConfig() {
  const out = {};
  for (const it of S.items) { if (it.kind !== 'url') continue;
    const p = pref(it), o = {};
    for (const k of ['name', 'color', 'key', 'vol', 'loop', 'fav', 'ts', 'te']) if (p[k] != null && p[k] !== false) o[k] = p[k];
    if (o.vol === 1) delete o.vol; if (Object.keys(o).length) out[it.id] = o; }
  const a = document.createElement('a'); a.download = 'config.json';
  a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' })); a.click();
}

// ---------- IndexedDB (audios subidos) ----------
const db = new Promise((res, rej) => { const r = indexedDB.open('botonera', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('audio'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const idb = async (mode, fn) => { const d = await db; return new Promise((res, rej) => {
  const q = fn(d.transaction('audio', mode).objectStore('audio')); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); };

// ---------- Items ----------
const prettify = f => f.replace(/\.[^.]+$/, '').replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();
const hue = s => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; };
function hslHex(h, s, l) { s /= 100; l /= 100; const a = s * Math.min(l, 1 - l);
  const f = n => { const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); };
  return '#' + f(0) + f(8) + f(4); }
const defColor = it => hslHex(hue(it.cat + it.file), 68, 52);

async function loadItems() {
  let paths = [];
  try { paths = await (await fetch('sounds.json', { cache: 'no-store' })).json(); } catch {}
  const items = paths.map(p => {
    const parts = p.split('/'), file = parts.pop();
    return { id: 'u:' + p, file, name: prettify(file), cat: parts.length ? parts.join(' / ') : 'Sin carpeta', kind: 'url',
             url: 'sounds/' + p.split('/').map(encodeURIComponent).join('/') };
  });
  S.uploaded.forEach(u => items.push({ id: u.id, file: u.name, name: prettify(u.name), cat: 'Subidos', kind: 'file' }));
  S.items = items;
}
const nameOf = it => pref(it).name || it.name;
const colorOf = it => pref(it).color || defColor(it);

function visible() {
  let l = S.items.filter(it => {
    if (S.cat === '★ Favoritos') { if (!pref(it).fav) return false; }
    else if (S.cat !== 'Todos' && it.cat !== S.cat) return false;
    return !S.q || nameOf(it).toLowerCase().includes(S.q) || it.cat.toLowerCase().includes(S.q);
  });
  if (S.settings.sort === 'az') l = [...l].sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'es', { numeric: true }));
  if (S.settings.sort === 'uso') l = [...l].sort((a, b) => (pref(b).n || 0) - (pref(a).n || 0));
  return l;
}

let keyOf = new Map();   // id -> tecla
let keyTo = new Map();   // tecla -> item
function assignKeys(list) {
  keyOf = new Map(); keyTo = new Map(); const used = new Set();
  list.forEach(it => { const k = pref(it).key; if (k && !used.has(k)) { used.add(k); keyOf.set(it.id, k); keyTo.set(k, it); } });
  let i = 0;
  list.forEach(it => { if (keyOf.has(it.id)) return;
    while (i < KEYS.length && used.has(KEYS[i])) i++;
    if (i < KEYS.length) { used.add(KEYS[i]); keyOf.set(it.id, KEYS[i]); keyTo.set(KEYS[i], it); } });
}

// ---------- Carga y forma de onda ----------
function ensureLoaded(it) {
  if (buffers.has(it.id)) return Promise.resolve(buffers.get(it.id));
  if (loading.has(it.id)) return loading.get(it.id);
  const el = padEl(it.id); el && el.classList.add('loading');
  const p = (async () => {
    let ab;
    if (it.kind === 'url') ab = await (await fetch(it.url)).arrayBuffer();
    else { const blob = await idb('readonly', s => s.get(it.id)); if (!blob) throw new Error('sin datos'); ab = await blob.arrayBuffer(); }
    const buf = await ctx.decodeAudioData(ab);
    buffers.set(it.id, buf); { const [a, b] = trimOf(it, buf); peaks.set(it.id, computePeaks(buf, 70, a, b)); }
    const e = padEl(it.id); if (e) { e.classList.remove('loading'); drawWave(e, it.id); const m = e.querySelector('.dur'); if (m) { const [a, b] = trimOf(it, buf); m.textContent = fmt(b - a); } }
    return buf;
  })().catch(err => { console.warn('No se pudo cargar', it.file, err); const e = padEl(it.id); e && e.classList.remove('loading'); })
    .finally(() => loading.delete(it.id));
  loading.set(it.id, p); return p;
}
// Recorte no destructivo: pref.ts (inicio) y pref.te (fin), en segundos
function trimOf(it, buf = buffers.get(it.id)) {
  const dur = buf ? buf.duration : 0, pr = pref(it);
  const a = Math.min(Math.max(0, pr.ts || 0), dur), b = Math.min(dur, pr.te || dur);
  return b - a > .02 ? [a, b] : [0, dur];
}
function computePeaks(buf, n, from = 0, to = buf.duration) {
  const d = buf.getChannelData(0), sr = buf.sampleRate, i0 = Math.floor(from * sr), i1 = Math.max(i0 + 1, Math.floor(to * sr));
  const step = Math.max(1, Math.floor((i1 - i0) / n)), out = [];
  for (let i = 0; i < n; i++) { let m = 0; for (let j = i0 + i * step; j < Math.min(i1, i0 + (i + 1) * step); j += 8) m = Math.max(m, Math.abs(d[j] || 0)); out.push(m); }
  const mx = Math.max(...out, .001); return out.map(v => v / mx);
}
function drawWave(el, id) {
  const c = el.querySelector('canvas'), pk = peaks.get(id); if (!c || !pk) return;
  const g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height); g.fillStyle = '#fff';
  const w = c.width / pk.length;
  pk.forEach((v, i) => { const h = Math.max(2, v * c.height * .9); g.fillRect(i * w + 1, c.height - h, Math.max(1, w - 2), h); });
}
const fmt = s => s < 10 ? s.toFixed(1) + 's' : Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

// ---------- Reproducción ----------
async function play(it) {
  if (ctx.state !== 'running') await ctx.resume().catch(() => {});
  const pr = pref(it), live = voices.get(it.id);
  if (pr.loop && live && live.size) return stop(it.id);
  const buf = buffers.get(it.id) || await ensureLoaded(it); if (!buf) return;
  if (!S.settings.overlap) stopAll();
  const src = ctx.createBufferSource(); src.buffer = buf; src.loop = !!pr.loop;
  const g = ctx.createGain(); g.gain.value = pr.vol ?? 1; src.connect(g); g.connect(master);
  const [ta, tb] = trimOf(it, buf);
  if (pr.loop) { src.loopStart = ta; src.loopEnd = tb; }
  const v = { src, start: ctx.currentTime, dur: tb - ta, loop: !!pr.loop };
  if (!voices.has(it.id)) voices.set(it.id, new Set()); voices.get(it.id).add(v);
  const el = padEl(it.id); el && el.classList.add('playing');
  src.onended = () => { const s = voices.get(it.id); s && s.delete(v);
    if (!s || !s.size) { const e = padEl(it.id); if (e) { e.classList.remove('playing'); e.style.setProperty('--p', 0); } } };
  src.start(0, ta, pr.loop ? undefined : tb - ta);
  pr.n = (pr.n || 0) + 1; savePrefsSoon();
}
function stop(id) { (voices.get(id) || []).forEach(v => { try { v.src.stop(); } catch {} }); voices.delete(id);
  const e = padEl(id); if (e) { e.classList.remove('playing'); e.style.setProperty('--p', 0); } }
function stopAll() { [...voices.keys()].forEach(stop); }
let t; const savePrefsSoon = () => { clearTimeout(t); t = setTimeout(savePrefs, 400); };
function flash(id) { const e = padEl(id); if (!e) return; e.classList.add('hit'); setTimeout(() => e.classList.remove('hit'), 110); }

// ---------- UI ----------
const padEls = new Map();
const padEl = id => padEls.get(id);

function renderTabs() {
  const cats = ['Todos', '★ Favoritos', ...new Set(S.items.map(i => i.cat))];
  const count = c => c === 'Todos' ? S.items.length : c === '★ Favoritos' ? S.items.filter(i => pref(i).fav).length : S.items.filter(i => i.cat === c).length;
  if (!cats.includes(S.cat)) S.cat = 'Todos';
  $('#tabs').innerHTML = '';
  cats.forEach(c => { const b = document.createElement('button'); b.className = 'tab' + (c === S.cat ? ' sel' : '');
    b.append(c); const s = document.createElement('small'); s.textContent = count(c); b.append(s);
    b.onclick = () => { S.cat = c; render(); }; $('#tabs').append(b); });
}
function render() {
  renderTabs();
  const list = visible(); assignKeys(list);
  const grid = $('#grid'); grid.innerHTML = ''; padEls.clear();
  $('#empty').hidden = list.length > 0 || S.items.length > 0 && false;
  $('#empty').hidden = list.length > 0;
  list.forEach(it => {
    const pr = pref(it), b = document.createElement('div');
    b.className = 'pad' + ((voices.get(it.id) || {}).size ? ' playing' : ''); b.dataset.id = it.id; b.tabIndex = 0; b.setAttribute('role', 'button');
    b.style.setProperty('--c', colorOf(it));
    const top = document.createElement('div'); top.className = 'top-row';
    const k = document.createElement('kbd'); k.textContent = (keyOf.get(it.id) || '').toUpperCase(); if (!k.textContent) k.style.visibility = 'hidden';
    const right = document.createElement('span');
    const gear = document.createElement('button'); gear.className = 'gear'; gear.textContent = '⚙'; gear.title = 'Editar';
    gear.onpointerdown = e => e.stopPropagation(); gear.onclick = e => { e.stopPropagation(); openEdit(it); };
    const star = document.createElement('button'); star.className = 'star' + (pr.fav ? ' on' : ''); star.textContent = '★'; star.title = 'Favorito';
    star.onpointerdown = e => e.stopPropagation();
    star.onclick = e => { e.stopPropagation(); pref(it).fav = !pref(it).fav; savePrefs(); S.cat === '★ Favoritos' ? render() : (star.classList.toggle('on'), renderTabs()); };
    right.append(gear, star); top.append(k, right);
    const name = document.createElement('div'); name.className = 'name'; name.textContent = nameOf(it); name.title = it.cat + ' / ' + it.file;
    const meta = document.createElement('div'); meta.className = 'meta';
    const d = document.createElement('span'); d.className = 'dur'; const bf = buffers.get(it.id); if (bf) { const [a, z] = trimOf(it, bf); d.textContent = fmt(z - a); }
    meta.append(d); if (pr.te || pr.ts) meta.append(' ✂'); if (pr.loop) meta.append(' ⟲ loop');
    const cv = document.createElement('canvas'); cv.width = 280; cv.height = 50;
    b.append(cv, top, name, meta);
    b.addEventListener('pointerdown', e => { if (e.button === 2) return; trigger(it); });
    b.addEventListener('contextmenu', e => { e.preventDefault(); openEdit(it); });
    b.addEventListener('keydown', e => { if (e.key === 'Enter') trigger(it); });
    grid.append(b); padEls.set(it.id, b);
    if (peaks.has(it.id)) drawWave(b, it.id);
  });
  // precarga progresiva en segundo plano
  (async () => { for (const it of list) if (!buffers.has(it.id)) await ensureLoaded(it); })();
}
function trigger(it) { flash(it.id); play(it); }

// ---------- Editor ----------
const dlg = $('#dlg');
function openEdit(it) {
  S.editing = it; const pr = pref(it);
  $('#d-name').value = nameOf(it); $('#d-color').value = colorOf(it); $('#d-key').value = pr.key || '';
  $('#d-vol').value = pr.vol ?? 1; $('#d-loop').checked = !!pr.loop; $('#d-fav').checked = !!pr.fav;
  $('#d-del').style.display = it.kind === 'file' ? '' : 'none';
  dlg.showModal(); initTrim(it);
}
// ---- Recorte ----
const T = { buf: null, a: 0, b: 0, src: null };
const tcv = $('#t-cv'), tg = tcv.getContext('2d');
function drawTrim(head) {
  const w = tcv.width, h = tcv.height; tg.clearRect(0, 0, w, h);
  if (!T.buf) return;
  const pk = T.peaks, bw = w / pk.length, x = t => t / T.buf.duration * w;
  tg.fillStyle = '#8b8fa8'; pk.forEach((v, i) => { const bh = Math.max(2, v * h * .9); tg.fillRect(i * bw, (h - bh) / 2, Math.max(1, bw - 1), bh); });
  tg.fillStyle = 'rgba(10,10,20,.65)'; tg.fillRect(0, 0, x(T.a), h); tg.fillRect(x(T.b), 0, w - x(T.b), h);
  tg.fillStyle = '#e84393'; tg.fillRect(x(T.a) - 1, 0, 3, h); tg.fillRect(x(T.b) - 2, 0, 3, h);
  if (head != null) { tg.fillStyle = '#fff'; tg.fillRect(x(head), 0, 2, h); }
}
function syncTrim() {
  $('#t-a').value = T.a.toFixed(2); $('#t-b').value = T.b.toFixed(2); $('#t-len').textContent = 'Duración: ' + (T.b - T.a).toFixed(2) + 's'; drawTrim();
}
async function initTrim(it) {
  stopTrim(); T.buf = null; T.peaks = null; drawTrim(); $('#t-len').textContent = 'Cargando…';
  const buf = await ensureLoaded(it); if (!buf || S.editing !== it) return;
  T.buf = buf; T.peaks = computePeaks(buf, 200); [T.a, T.b] = trimOf(it, buf);
  $('#t-a').max = $('#t-b').max = buf.duration.toFixed(2); syncTrim();
}
function stopTrim() { if (T.src) { try { T.src.stop(); } catch {} T.src = null; } cancelAnimationFrame(T.raf); }
$('#t-play').onclick = () => {
  if (!T.buf) return; stopTrim(); if (ctx.state !== 'running') ctx.resume();
  const s = ctx.createBufferSource(); s.buffer = T.buf; const g = ctx.createGain(); g.gain.value = +$('#d-vol').value;
  s.connect(g); g.connect(master); const t0 = ctx.currentTime, a = T.a, len = T.b - T.a; T.src = s; s.start(0, a, len);
  const tick = () => { const e = ctx.currentTime - t0; if (e >= len) return drawTrim(); drawTrim(a + e); T.raf = requestAnimationFrame(tick); }; tick();
};
$('#t-stop').onclick = () => { stopTrim(); drawTrim(); };
$('#t-reset').onclick = () => { if (!T.buf) return; T.a = 0; T.b = T.buf.duration; syncTrim(); };
const setTrim = (k, v) => { if (!T.buf || isNaN(v)) return; const d = T.buf.duration;
  if (k === 'a') T.a = Math.min(Math.max(0, v), T.b - .05); else T.b = Math.max(Math.min(d, v), T.a + .05); syncTrim(); };
$('#t-a').onchange = e => setTrim('a', +e.target.value);
$('#t-b').onchange = e => setTrim('b', +e.target.value);
let tdrag = null;
tcv.addEventListener('pointerdown', e => { if (!T.buf) return; const r = tcv.getBoundingClientRect(), t = (e.clientX - r.left) / r.width * T.buf.duration;
  tdrag = Math.abs(t - T.a) < Math.abs(t - T.b) ? 'a' : 'b'; tcv.setPointerCapture(e.pointerId); setTrim(tdrag, t); });
tcv.addEventListener('pointermove', e => { if (!tdrag) return; const r = tcv.getBoundingClientRect(); setTrim(tdrag, (e.clientX - r.left) / r.width * T.buf.duration); });
tcv.addEventListener('pointerup', () => tdrag = null);
dlg.addEventListener('close', stopTrim);
$('#d-cancel').onclick = () => dlg.close();
$('#d-reset').onclick = () => { delete S.prefs[S.editing.id]; savePrefs(); dlg.close(); render(); };
$('#d-del').onclick = async () => { const it = S.editing; if (!confirm('¿Eliminar "' + nameOf(it) + '"?')) return;
  stop(it.id); S.uploaded = S.uploaded.filter(u => u.id !== it.id); saveUploaded(); delete S.prefs[it.id]; savePrefs();
  buffers.delete(it.id); peaks.delete(it.id); idb('readwrite', s => s.delete(it.id)); S.items = S.items.filter(i => i.id !== it.id); dlg.close(); render(); };
$('#dform').onsubmit = () => { const it = S.editing, pr = pref(it);
  const nm = $('#d-name').value.trim(); pr.name = nm && nm !== it.name ? nm : null;
  pr.color = $('#d-color').value === defColor(it) ? null : $('#d-color').value;
  const k = $('#d-key').value.trim().toLowerCase(); pr.key = KEYS.includes(k) ? k : null;
  pr.vol = +$('#d-vol').value; pr.loop = $('#d-loop').checked; pr.fav = $('#d-fav').checked;
  if (T.buf && S.editing === it) { const full = T.a < .01 && T.b > T.buf.duration - .01;
    pr.ts = full ? null : +T.a.toFixed(3); pr.te = full ? null : +T.b.toFixed(3);
    const [a, b] = trimOf(it, T.buf); peaks.set(it.id, computePeaks(T.buf, 70, a, b)); }
  stop(it.id);
  savePrefs(); setTimeout(render, 0); };

// ---------- Subidas ----------
async function addFiles(files) {
  for (const f of files) {
    if (!(f.type.startsWith('audio/') || AUDIO_RE.test(f.name))) continue;
    const id = 'f:' + Date.now() + Math.random().toString(36).slice(2, 6);
    await idb('readwrite', s => s.put(f, id)); S.uploaded.push({ id, name: f.name });
  }
  saveUploaded(); await loadItems(); S.cat = 'Subidos'; render();
}

// ---------- Visualizador ----------
const vz = $('#viz'), vg = vz.getContext('2d'), fq = new Uint8Array(analyser.frequencyBinCount);
function frame() {
  analyser.getByteFrequencyData(fq);
  const w = vz.width, h = vz.height, n = 48, bw = w / n; vg.clearRect(0, 0, w, h);
  const grad = vg.createLinearGradient(0, 0, w, 0); grad.addColorStop(0, '#6c5ce7'); grad.addColorStop(1, '#e84393'); vg.fillStyle = grad;
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = fq[Math.floor(i * (fq.length * .75) / n)] / 255; sum += v;
    const bh = Math.max(2, v * h); vg.fillRect(i * bw + 1, (h - bh) / 2, bw - 3, bh); }
  document.documentElement.style.setProperty('--lvl', Math.min(1, sum / n * 1.6).toFixed(3));
  const now = ctx.currentTime;
  voices.forEach((set, id) => { const e = padEl(id); if (!e) return; let p = 0;
    set.forEach(v => { const x = v.loop ? ((now - v.start) % v.dur) / v.dur : Math.min(1, (now - v.start) / v.dur); p = Math.max(p, x); });
    e.style.setProperty('--p', p.toFixed(3)); });
  requestAnimationFrame(frame);
}

// ---------- Eventos ----------
master.gain.value = S.settings.vol; $('#vol').value = S.settings.vol; $('#sort').value = S.settings.sort;
$('#overlap').classList.toggle('on', S.settings.overlap);
$('#vol').oninput = e => { S.settings.vol = +e.target.value; master.gain.value = S.settings.vol; saveSettings(); };
$('#overlap').onclick = e => { S.settings.overlap = !S.settings.overlap; e.target.classList.toggle('on', S.settings.overlap); saveSettings(); };
$('#sort').onchange = e => { S.settings.sort = e.target.value; saveSettings(); render(); };
$('#q').oninput = e => { S.q = e.target.value.trim().toLowerCase(); render(); };
$('#stop').onclick = stopAll;
$('#add').onclick = () => $('#file').click();
$('#file').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
$('#edit').onclick = e => { S.edit = !S.edit; document.body.classList.toggle('editing', S.edit); e.target.classList.toggle('on', S.edit); };
document.addEventListener('keydown', e => {
  if (dlg.open || e.metaKey || e.ctrlKey || e.altKey) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  if (e.key === 'Escape' && typing) { document.activeElement.blur(); return; }
  if (typing) return;
  if (e.key === '/') { e.preventDefault(); $('#q').focus(); return; }
  if (e.key === ' ') { e.preventDefault(); stopAll(); return; }
  if (e.repeat) return;
  const it = keyTo.get(e.key.toLowerCase()); if (it) trigger(it);
});
let dragN = 0;
addEventListener('dragenter', e => { e.preventDefault(); dragN++; $('#drop').classList.add('show'); });
addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; $('#drop').classList.remove('show'); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); dragN = 0; $('#drop').classList.remove('show'); addFiles([...e.dataTransfer.files]); });

$('#export').onclick = exportConfig;
(async () => { await loadBase(); await loadItems(); render(); requestAnimationFrame(frame); })();
