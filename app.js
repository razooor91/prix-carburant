'use strict';
const API = 'https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/prix-des-carburants-en-france-flux-instantane-v2/';
const ROUTERS = [
  'https://router.project-osrm.org/route/v1/driving/',
  'https://routing.openstreetmap.de/routed-car/route/v1/driving/'
];
const GEOS = ['https://data.geopf.fr/geocodage/search', 'https://api-adresse.data.gouv.fr/search/'];
async function geoSearch(q, limit, auto) {
  let last;
  for (const g of GEOS) {
    try { return (await getJSON(`${g}?q=${encodeURIComponent(q)}&limit=${limit}${auto ? '&autocomplete=1' : ''}`, { tries: 2, timeout: 8000 })).features; }
    catch (e) { last = e; }
  }
  throw last;
}
// fetch avec délai max + nouvelles tentatives (réseau mobile capricieux)
async function getJSON(url, { tries = 3, timeout = 15000 } = {}) {
  let err;
  for (let i = 0; i < tries; i++) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
    try {
      const r = await fetch(url, { signal: ctl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { err = e; if (i < tries - 1) await new Promise(r => setTimeout(r, 400 * (i + 1))); }
    finally { clearTimeout(t); }
  }
  throw err;
}
const FUELS = [['gazole', 'Gazole'], ['e10', 'SP95-E10'], ['sp95', 'SP95'], ['sp98', 'SP98'], ['e85', 'E85'], ['gplc', 'GPLc']];
const FIELDS = ['id', 'adresse', 'ville', 'geom', 'horaires_automate_24_24', ...FUELS.flatMap(([k]) => [k + '_prix', k + '_maj'])].join(',');
const $ = s => document.querySelector(s);
const DESK = matchMedia('(min-width: 900px)'), isDesk = () => DESK.matches;
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem('c_' + k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('c_' + k, JSON.stringify(v)); } catch {} }
};
const idb = {
  open: () => new Promise((res, rej) => { const r = indexedDB.open('carb', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }),
  async get(k) { try { const db = await this.open(); return await new Promise(res => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(null); }); } catch { return null; } },
  async set(k, v) { try { const db = await this.open(); db.transaction('kv', 'readwrite').objectStore('kv').put(v, k); } catch {} }
};

const qs = new URLSearchParams(location.search);
const state = {
  mode: store.get('mode', 'near'),
  fav: FUELS.some(f => f[0] === store.get('fav', null)) ? store.get('fav', null) : null,
  fuel: FUELS.some(f => f[0] === qs.get('fuel')) ? qs.get('fuel') : (FUELS.some(f => f[0] === store.get('fav', null)) ? store.get('fav') : store.get('fuel', 'gazole')),
  radius: store.get('radius', 10), corridor: store.get('corridor', 3), sort: store.get('sort', 'price'),
  center: store.get('center', { lat: 48.8566, lon: 2.3522, label: 'Paris' }),
  near: [], rt: null, activeId: null,
  A: store.get('A', null), B: store.get('B', null),
  cars: store.get('cars', []),              // jusqu'à 2 véhicules : {name,brand,model,ver,fuel,conso,wltp,cap,capEst,level,manual}
  car: store.get('car', 0),                 // véhicule actif
  alerts: store.get('alerts', {}),          // alertes baisse de prix { idStation: {fuel, ref} }
  alertLog: store.get('alertlog', []),
  favs: store.get('favs', {}),              // stations favorites { id: {id, adresse, ville, lat, lon} }
  hist: store.get('hist', {}),              // historique local des prix { id: [{d:'AAAA-MM-JJ', gazole:..}] }
  favList: [], follow: false, paused: false
};
if (qs.get('mode') === 'route') state.mode = 'route';
(() => { // ancien « Mon plein » → véhicule
  const t = store.get('tank', null);
  if (!state.cars.length && t) { state.cars = [{ name: 'Mon véhicule', fuel: state.fuel, conso: null, cap: t.cap, level: t.level, manual: true }]; store.set('cars', state.cars); }
  if (!state.cars[state.car]) state.car = 0;
  const c = state.cars[state.car];
  if (c && !FUELS.some(f => f[0] === qs.get('fuel')) && FUELS.some(f => f[0] === c.fuel)) state.fuel = c.fuel;
})();

/* ---------- Carte ---------- */
const map = L.map('map', { zoomControl: false }).setView([state.center.lat, state.center.lon], 12);
L.control.zoom({ position: 'bottomright', zoomInTitle: 'Zoomer', zoomOutTitle: 'Dézoomer' }).addTo(map);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
map.on('click', () => { if (state.activeId) closeCard(); });
const markers = L.layerGroup().addTo(map), routeLayer = L.layerGroup().addTo(map);
const syncZoom = () => map.getContainer().classList.toggle('lowzoom', map.getZoom() < 14);
map.on('zoomend', syncZoom); syncZoom();
let meMarker = null, searchBtn = null;

/* ---------- Enseignes (brands.json, construit chaque semaine par GitHub Actions) ---------- */
let BRANDS = null;
getJSON('brands.json', { tries: 2, timeout: 10000 }).then(j => { BRANDS = j; if (cur().length) render(false); }).catch(() => {});
const brandOf = s => (BRANDS && BRANDS.b[s.id] != null) ? BRANDS.n[BRANDS.b[s.id]] : null;
const BRAND_STYLE = [
  ['totalenergies', '#e11d2e', '#fff', 'TE'], ['leclerc', '#0b5ed7', '#fff', 'E.L'], ['intermarch', '#e30613', '#fff', 'iM'],
  ['carrefour', '#1d4ed8', '#fff', 'C'], ['auchan', '#e2001a', '#fff', 'A'], ['syst', '#e2231a', '#fff', 'U'],
  ['esso', '#0b3d91', '#fff', 'E'], ['shell', '#ffd500', '#c8102e', 'S'], ['bp', '#00923f', '#fff', 'bp'],
  ['avia', '#0c4da2', '#fff', 'AV'], ['casino', '#00a550', '#fff', 'C'], ['netto', '#ffd400', '#222', 'N'],
  ['cora', '#e30613', '#fff', 'co'], ['elan', '#f58220', '#fff', 'EL'], ['eni', '#ffd500', '#222', 'eni'],
  ['dyneff', '#0067b1', '#fff', 'D'], ['vito', '#e30613', '#fff', 'V'], ['lidl', '#0050aa', '#fff', 'L'],
  ['colruyt', '#e30613', '#fff', 'C'], ['sherpa', '#e30613', '#fff', 'S'], ['monoprix', '#e30613', '#fff', 'M'], ['match', '#e30613', '#fff', 'M']
];
const PUMP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16"/><path d="M3 21h12M4 10h10"/><path d="M14 8h2a2 2 0 0 1 2 2v6a1.5 1.5 0 0 0 3 0V9l-3-3"/></svg>';
function badge(name) {
  if (!name) return `<div class="badge" style="background:var(--bg);color:var(--muted)">${PUMP}</div>`;
  const n = name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const b = BRAND_STYLE.find(x => n.includes(x[0]));
  if (b) return `<div class="badge" style="background:${b[1]};color:${b[2]}">${b[3]}</div>`;
  let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  const ini = name.split(/[\s'-]+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('');
  return `<div class="badge" style="background:hsl(${h} 55% 42%);color:#fff">${esc(ini)}</div>`;
}

/* ---------- Utilitaires ---------- */
const fmt = n => n.toFixed(3).replace('.', ',');
const rad = Math.PI / 180;
const km = (a, b, c, d) => {
  const x = (c - a) * rad, y = (d - b) * rad;
  const h = Math.sin(x / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(y / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
const ago = iso => {
  if (!iso) return null;
  const h = (Date.now() - new Date(iso)) / 36e5;
  if (h < 1) return { t: "à l'instant", old: false };
  if (h < 24) return { t: `il y a ${Math.round(h)} h`, old: false };
  const d = Math.round(h / 24);
  return { t: `il y a ${d} j`, old: d >= 3 };
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const title = s => esc(String(s || '').toLowerCase().replace(/(^|[\s-])\S/g, m => m.toUpperCase()));
const dur = s => { const m = Math.round(s / 60), h = Math.floor(m / 60); return h ? `${h} h ${String(m % 60).padStart(2, '0')}` : `${m} min`; };
const dkm = n => n.toFixed(n < 10 ? 1 : 0).replace('.', ',');
function toast(msg, ms = 3500) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.id); toast.id = setTimeout(() => t.hidden = true, ms);
}
const fuelLabel = () => FUELS.find(f => f[0] === state.fuel)[1];
const enrich = (s, f) => { s.price = s[f + '_prix']; s.upd = s[f + '_maj']; return s; };

/* ---------- Données : « autour de moi » (requête ciblée) ---------- */
let reqId = 0;
async function load() {
  const id = ++reqId, f = state.fuel, { lat, lon } = state.center;
  skeleton('Recherche…');
  const p = new URLSearchParams({
    select: FIELDS, limit: 100, order_by: `${f}_prix asc`,
    where: `${f}_prix is not null and within_distance(geom, geom'POINT(${lon} ${lat})', ${state.radius}km)`
  });
  let rows;
  try {
    rows = (await getJSON(`${API}records?${p}`)).results;
  } catch {
    // secours : base complète déjà téléchargée sur l'appareil
    const cached = await idb.get('all');
    if (cached) {
      rows = cached.data.filter(s => s[f + '_prix'] != null && km(lat, lon, s.geom.lat, s.geom.lon) <= state.radius);
      toast('Hors ligne : prix du ' + new Date(cached.t).toLocaleDateString('fr-FR'));
    }
  }
  if (id !== reqId || state.mode !== 'near') return;
  if (!rows) { fail(load); return; }
  state.near = rows.filter(s => s.geom).map(s => {
    enrich(s, f); s.dist = km(lat, lon, s.geom.lat, s.geom.lon); return s;
  }).sort((a, b) => a.price - b.price).slice(0, 100);
  state.activeId = null;
  render(!state.follow);
}
function skeleton(msg) { $('#list').innerHTML = '<li class="skeleton"></li>'.repeat(4); $('#count').textContent = msg; }
function fail(retry) {
  $('#count').textContent = 'Service indisponible';
  $('#list').innerHTML = '<li class="empty">Impossible de récupérer les données.<br>Vérifiez votre connexion.<br><br><button class="pill" id="retry">Réessayer</button></li>';
  $('#retry').onclick = retry;
}

/* ---------- Base complète (pour l'itinéraire), mise en cache 45 min ---------- */
async function allStations() {
  const cached = await idb.get('all');
  if (cached && Date.now() - cached.t < 45 * 60e3) return cached.data;
  try {
    const data = (await getJSON(`${API}exports/json?select=${FIELDS}`, { tries: 2, timeout: 40000 })).filter(s => s.geom && s.geom.lat != null);
    await idb.set('all', { t: Date.now(), data });
    return data;
  } catch (e) {
    console.warn('allStations', e);
    if (cached) { toast('Hors ligne : prix du ' + new Date(cached.t).toLocaleDateString('fr-FR') + ' ' + new Date(cached.t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })); return cached.data; }
    throw new Error('Prix indisponibles pour le moment, réessayez');
  }
}

/* ---------- Itinéraire ---------- */
async function fetchRoute(a, b) {
  const path = `${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson`;
  let last;
  for (const base of ROUTERS) {
    try {
      const j = await getJSON(base + path, { tries: 2, timeout: 15000 });
      if (j.code === 'Ok' && j.routes[0]) return j.routes[0];
      last = new Error(j.code);
    } catch (e) { last = e; }
  }
  throw last;
}
// points rééchantillonnés (≥ 250 m) + distance cumulée
function prepare(coords) {
  const pts = [], cum = [];
  let acc = 0;
  coords.forEach(([lon, lat], i) => {
    if (!pts.length) { pts.push([lat, lon]); cum.push(0); return; }
    const [pl, po] = pts[pts.length - 1], d = km(pl, po, lat, lon), last = i === coords.length - 1;
    if (d < .25 && !last) return;
    acc += d; pts.push([lat, lon]); cum.push(acc);
  });
  return { pts, cum };
}
// stations à moins de maxKm de la route ; renvoie aussi la position (km) le long du trajet
function corridor(all, rt, maxKm) {
  const { pts, cum } = rt.prep, f = state.fuel;
  let minLa = 90, maxLa = -90, minLo = 180, maxLo = -180;
  pts.forEach(([la, lo]) => { minLa = Math.min(minLa, la); maxLa = Math.max(maxLa, la); minLo = Math.min(minLo, lo); maxLo = Math.max(maxLo, lo); });
  const dLa = maxKm / 110, dLo = maxKm / 70;
  const out = [];
  for (const s of all) {
    const p = s[f + '_prix'];
    if (p == null) continue;
    const la = s.geom.lat, lo = s.geom.lon;
    if (la < minLa - dLa || la > maxLa + dLa || lo < minLo - dLo || lo > maxLo + dLo) continue;
    let best = Infinity, along = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [la1, lo1] = pts[i], [la2, lo2] = pts[i + 1];
      if (la < Math.min(la1, la2) - dLa || la > Math.max(la1, la2) + dLa) continue;
      const k = Math.cos(la1 * rad) * 111.32;
      if (lo < Math.min(lo1, lo2) - maxKm / k || lo > Math.max(lo1, lo2) + maxKm / k) continue;
      const bx = (lo2 - lo1) * k, by = (la2 - la1) * 110.57, px = (lo - lo1) * k, py = (la - la1) * 110.57;
      const L2 = bx * bx + by * by;
      const t = L2 ? Math.max(0, Math.min(1, (px * bx + py * by) / L2)) : 0;
      const d = Math.hypot(px - t * bx, py - t * by);
      if (d < best) { best = d; along = cum[i] + t * Math.sqrt(L2); }
    }
    if (best <= maxKm) out.push(enrich({ ...s, dist: best, along }, f));
  }
  return out;
}
async function searchRoute() {
  const btn = $('#goRoute'); btn.disabled = true;
  try {
    skeleton("Calcul de l'itinéraire…");
    let a = state.A, b = state.B;
    const ta = $('#qa').value.trim(), tb = $('#qb').value.trim();
    if (!ta) a = await myPos();
    else if (!a || a.label !== ta) a = await geocode(ta);
    if (!tb) throw new Error('Indiquez une arrivée');
    if (!b || b.label !== tb) b = await geocode(tb);
    state.A = a; state.B = b; store.set('A', a); store.set('B', b);
    $('#qa').value = a.label; $('#qb').value = b.label;
    const route = await fetchRoute(a, b).catch(() => { throw new Error("Calcul d'itinéraire indisponible, réessayez"); });
    $('#count').textContent = 'Recherche des stations…';
    const all = await allStations();
    state.rt = { a, b, dist: route.distance / 1000, dur: route.duration, line: route.geometry.coordinates.map(([lo, la]) => [la, lo]), prep: prepare(route.geometry.coordinates), all, stations: [] };
    state.activeId = null;
    collapseRoute(true); drawRoute(); applyCorridor(true);
    if (!isDesk()) setSheet(peek());
    $('#qa').blur(); $('#qb').blur();
  } catch (e) {
    toast(e.message || 'Erreur', 5000);
    if (state.rt) { render(false); } else { $('#count').textContent = 'Itinéraire'; $('#list').innerHTML = '<li class="empty">Saisissez un départ et une arrivée.</li>'; }
  } finally { btn.disabled = false; }
}
function collapseRoute(on) {
  const f = $('#routeForm'), b = $('#routeSummary');
  f.classList.toggle('collapsed', on); b.hidden = !on;
  if (on && state.rt) b.innerHTML = `<span>${esc(state.rt.a.label.split(',')[0])} → ${esc(state.rt.b.label.split(',')[0])}</span><i>Modifier</i>`;
}
$('#routeSummary').onclick = () => collapseRoute(false);
function applyCorridor(fit) {
  if (!state.rt) return;
  state.rt.stations = corridor(state.rt.all, state.rt, state.corridor);
  render(fit);
}
function drawRoute() {
  routeLayer.clearLayers();
  const r = state.rt; if (!r) return;
  L.polyline(r.line, { color: '#fff', weight: 9, opacity: .9 }).addTo(routeLayer);
  L.polyline(r.line, { color: '#2563eb', weight: 5, opacity: .95 }).addTo(routeLayer);
  [[r.a, 'A', '#2563eb'], [r.b, 'B', '#dc2626']].forEach(([p, l, c]) =>
    L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="pin-ab" style="background:${c}">${l}</div>` }), interactive: false }).addTo(routeLayer));
}

/* ---------- Rendu ---------- */
const cur = () => state.mode === 'near' ? state.near : state.mode === 'fav' ? state.favList : (state.rt ? state.rt.stations : []);
const isFav = id => !!state.favs[id];
const activeCar = () => state.cars[state.car] || null;
const litres = () => { const c = activeCar(); return c && c.cap ? Math.max(0, Math.round(c.cap * (1 - (c.level ?? 20) / 100) * 10) / 10) : 0; };
const eur2 = n => n.toFixed(2).replace('.', ',');
const today = () => new Date().toISOString().slice(0, 10);

/* ---------- Favoris + historique local des prix ---------- */
function recordHist(rows) {
  const d = today();
  rows.forEach(s => {
    if (!isFav(s.id)) return;
    const snap = { d }; FUELS.forEach(([k]) => { if (s[k + '_prix'] != null) snap[k] = s[k + '_prix']; });
    const h = state.hist[s.id] || (state.hist[s.id] = []);
    if (h.length && h[h.length - 1].d === d) h[h.length - 1] = snap; else h.push(snap);
    if (h.length > 120) h.splice(0, h.length - 120);
  });
  store.set('hist', state.hist);
}
function trendOf(s) {
  const pts = (state.hist[s.id] || []).filter(e => e[state.fuel] != null).map(e => [e.d, e[state.fuel]]);
  if (pts.length < 2) return null;
  const days = Math.max(1, Math.round((new Date(today()) - new Date(pts[0][0])) / 864e5));
  return { pts, days, delta: (pts[pts.length - 1][1] - pts[0][1]) * 100 };
}
function spark(pts) {
  const v = pts.map(p => p[1]), lo = Math.min(...v), hi = Math.max(...v), W = 84, H = 26;
  const xy = pts.map((p, i) => `${(i / (pts.length - 1) * (W - 4) + 2).toFixed(1)},${(H - 3 - (hi === lo ? .5 : (p[1] - lo) / (hi - lo)) * (H - 6)).toFixed(1)}`).join(' ');
  const down = v[v.length - 1] <= v[0];
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><polyline points="${xy}" fill="none" stroke="${down ? '#16a34a' : '#dc2626'}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}
async function loadFavs() {
  const ids = Object.keys(state.favs);
  if (!ids.length) { state.favList = []; state.activeId = null; map.setView([state.center.lat, state.center.lon], 12); render(false); return; }
  skeleton('Chargement…');
  const f = state.fuel;
  let rows;
  try {
    const p = new URLSearchParams({ select: FIELDS, limit: 100, where: ids.slice(0, 100).map(i => `id=${+i}`).join(' or ') });
    rows = (await getJSON(`${API}records?${p}`)).results;
  } catch {
    const cached = await idb.get('all');
    if (cached) { rows = cached.data.filter(s => state.favs[s.id]); toast('Hors ligne : prix du ' + new Date(cached.t).toLocaleDateString('fr-FR')); }
  }
  if (state.mode !== 'fav') return;
  if (!rows) { fail(loadFavs); return; }
  recordHist(rows);
  state.favMissing = rows.filter(s => s[f + '_prix'] == null).length;
  state.favList = rows.filter(s => s.geom && s[f + '_prix'] != null).map(s => {
    enrich(s, f); s.dist = km(state.center.lat, state.center.lon, s.geom.lat, s.geom.lon); return s;
  });
  state.activeId = null;
  render(true);
}
function toggleFav(id) {
  const s = cur().find(x => x.id === id) || state.favList.find(x => x.id === id);
  if (isFav(id)) { delete state.favs[id]; delete state.alerts[id]; store.set('alerts', state.alerts); toast('Station retirée des favoris'); }
  else if (s) {
    state.favs[id] = { id, adresse: s.adresse, ville: s.ville, lat: s.geom.lat, lon: s.geom.lon };
    recordHist([s]); toast('Station ajoutée aux favoris ★ · touchez 🔕 pour être alerté');
  }
  store.set('favs', state.favs); navigator.vibrate && navigator.vibrate(10);
  if (state.mode === 'fav') { state.favList = state.favList.filter(x => isFav(x.id)); if (state.activeId === id) state.activeId = null; }
  render(false);
  document.querySelectorAll(`[data-fav="${id}"]`).forEach(b => b.classList.add('pop'));
}
// coût « tout compris » : plein + carburant brûlé pour aller à la station et revenir
const netOf = s => { const c = activeCar(), L = litres() || 40, conso = (c && c.conso) || 6.5, off = state.mode === 'route' ? s.dist * 2 : s.dist * 2; return s.price * (L + off * conso / 100); };
function sorted() {
  const a = [...cur()], by = state.mode === 'route' ? 'along' : 'dist';
  a.sort(state.sort === 'net' ? (x, y) => netOf(x) - netOf(y) : state.sort === 'price' ? (x, y) => x.price - y.price || x[by] - y[by] : (x, y) => x[by] - y[by]);
  return a;
}
function tierOf(price, min, max) {
  const t = max === min ? 0 : (price - min) / (max - min);
  return t < .34 ? 'good' : t < .67 ? 'mid' : 'bad';
}
function colorFor(price, min, max) {
  const t = max === min ? 0 : (price - min) / (max - min);
  return t < .34 ? '#16a34a' : t < .67 ? '#f59e0b' : '#dc2626';
}
function dirLink(s) {
  const apple = /iPhone|iPad|Macintosh/.test(navigator.userAgent), st = `${s.geom.lat},${s.geom.lon}`;
  if (state.mode === 'route' && state.rt) {
    const { a, b } = state.rt, A = `${a.lat},${a.lon}`, B = `${b.lat},${b.lon}`;
    return apple ? `https://maps.apple.com/?saddr=${A}&daddr=${st}+to:${B}&dirflg=d`
      : `https://www.google.com/maps/dir/?api=1&origin=${A}&destination=${B}&waypoints=${st}&travelmode=driving`;
  }
  return apple ? `https://maps.apple.com/?daddr=${st}&dirflg=d` : `https://www.google.com/maps/dir/?api=1&destination=${st}`;
}
function render(fit) {
  const isRoute = state.mode === 'route', isFavs = state.mode === 'fav', all = cur(), list = sorted().slice(0, 250), label = fuelLabel(), L50 = litres();
  if (isRoute && !state.rt) { markers.clearLayers(); return; }
  $('#count').textContent = isFavs ? (all.length ? `${all.length} favori${all.length > 1 ? 's' : ''}` : 'Aucun favori') : (all.length ? `${all.length} station${all.length > 1 ? 's' : ''}` : 'Aucune station');
  $('#where').textContent = isRoute
    ? `${label} · ${state.rt.a.label.split(',')[0]} → ${state.rt.b.label.split(',')[0]} · ${Math.round(state.rt.dist)} km · ${dur(state.rt.dur)}`
    : isFavs ? `${label} · vos stations favorites${state.favMissing ? ` · ${state.favMissing} sans ce carburant` : ''}`
    : `${label} · autour de ${state.center.label || 'ma position'} · ${state.radius} km`;
  $('#fbtn').textContent = `⚙ ${isRoute ? '≤ ' + state.corridor : isFavs ? '' : state.radius} ${isFavs ? '' : 'km · '}${state.sort === 'price' ? 'Prix' : state.sort === 'net' ? 'Malin' : isRoute ? 'Sur la route' : 'Distance'}`.replace('  ', ' ');
  $('#sort').textContent = state.sort === 'price' ? '↑ Prix' : state.sort === 'net' ? '💡 Malin' : (isRoute ? '↑ Sur la route' : '↑ Distance');
  const prices = all.map(s => s.price), min = Math.min(...prices), max = Math.max(...prices);
  const byPrice = [...all].sort((a, b) => a.price - b.price), best = byPrice[0];

  let pauseId = null;   // trajet > 150 km : la moins chère vers le milieu du parcours
  if (isRoute && state.rt.dist > 150) {
    const mid = all.filter(s => s.along > state.rt.dist * .35 && s.along < state.rt.dist * .65).sort((x, y) => x.price - y.price)[0];
    if (mid) pauseId = mid.id;
  }
  const netBest = all.reduce((m, s) => netOf(s) < netOf(m) ? s : m, all[0] || {});
  state.lastAvg = prices.reduce((x, y) => x + y, 0) / (prices.length || 1);
  const avg = prices.reduce((x, y) => x + y, 0) / (prices.length || 1);
  const stats = $('#stats'), saving = $('#saving');
  if (all.length > 1) {
    stats.hidden = false;
    stats.innerHTML = `<div class="stat min"><small>Moins cher</small><b>${fmt(min)}</b></div><div class="stat"><small>Moyenne</small><b>${fmt(avg)}</b></div><div class="stat"><small>Plus cher</small><b>${fmt(max)}</b></div>`;
    const eco = (avg - min) * (L50 || 50);
    saving.hidden = eco < 0.5;
    saving.textContent = L50 ? `Jusqu'à ${eur2(eco)} € d'économie sur votre plein de ${L50} L` : `Jusqu'à ${eur2(eco)} € d'économie sur un plein de 50 L`;
  } else { stats.hidden = true; saving.hidden = true; }
  const trip = $('#trip'), car = activeCar();
  if (isRoute && state.rt && all.length) {
    trip.hidden = false;
    if (car && car.conso) {
      const lt = state.rt.dist * car.conso / 100;
      trip.innerHTML = `<b>🚗 Coût du trajet</b> · ${Math.round(state.rt.dist)} km ≈ ${lt.toFixed(1).replace('.', ',')} L (${car.conso.toString().replace('.', ',')} L/100)<div class="tripc"><span><small>au meilleur prix</small><b>${eur2(lt * min)} €</b></span><span><small>au prix moyen</small><b>${eur2(lt * avg)} €</b></span><span><small>économie</small><b class="t-good">${eur2(lt * (avg - min))} €</b></span></div>`;
    } else trip.hidden = true;   // sans véhicule, le bouton « Ajouter mon véhicule » suffit
  } else trip.hidden = true;
  $('#carbar').hidden = isFavs && !all.length;

  markers.clearLayers();
  const rankOf = new Map(byPrice.map((s, i) => [s.id, i]));
  let pins = list;
  if (isRoute && list.length > 40) {   // longs trajets : 3 moins chères par tronçon de 50 km seulement, pour garder la carte lisible
    const seg = new Map();
    byPrice.forEach(s => { const k = Math.floor(s.along / 50), g = seg.get(k) || seg.set(k, []).get(k); if (g.length < 3) g.push(s); });
    const keep = new Set([...seg.values()].flat().map(s => s.id)); if (state.activeId) keep.add(state.activeId);
    pins = list.filter(s => keep.has(s.id));
  }
  pins.forEach(s => {
    const isBest = s === best, rank = rankOf.get(s.id);
    const icon = L.divIcon({
      className: '', iconSize: [0, 0],
      html: `<div class="pin${isBest ? ' best' : ''}${rank < 15 ? ' lead' : ''}${s.id === state.activeId ? ' sel' : ''}" style="--c:${colorFor(s.price, min, max)}">${isFav(s.id) ? '★ ' : ''}${fmt(s.price)}</div>`
    });
    L.marker([s.geom.lat, s.geom.lon], { icon, zIndexOffset: s.id === state.activeId ? 2000 : isBest ? 1000 : (500 - rank), keyboard: false }).on('click', () => select(s.id, true)).addTo(markers);
  });

  const view = s => {
    const u = ago(s.upd), br = brandOf(s), tier = tierOf(s.price, min, max), rk = rankOf.get(s.id), medal = rk < 3 && all.length > 3 ? ['🥇', '🥈', '🥉'][rk] + ' ' : '';
    const isNet = s.id === netBest.id && netBest.id !== best.id, isPause = pauseId === s.id;
    const where = isRoute
      ? `<span class="tag km">km ${Math.round(s.along)}</span><span class="tag">${s.dist < .15 ? 'sur la route' : 'à ' + dkm(s.dist) + ' km'}</span>`
      : `<span class="tag km">${dkm(s.dist)} km</span>`;
    const d = (s.price - avg) * 100, tr = isFavs ? trendOf(s) : null;
    let delta = Math.abs(d) < 0.05 ? '' : `<small class="${d < 0 ? 't-good' : 't-bad'}">${d < 0 ? '−' : '+'}${Math.abs(d).toFixed(1).replace('.', ',')} c vs moy.</small>`;
    if (L50) {
      const e = (s.price - avg) * L50;
      delta = `<small class="plein">${eur2(s.price * L50)} € le plein</small>` + (Math.abs(e) < 0.05 ? '' : `<small class="${e < 0 ? 't-good' : 't-bad'}">${e < 0 ? '−' : '+'}${eur2(Math.abs(e))} € vs moy.</small>`);
    }
    if (isFavs) delta += tr ? `<small class="${tr.delta <= 0 ? 't-good' : 't-bad'}">${tr.delta <= 0 ? '↓' : '↑'} ${Math.abs(tr.delta).toFixed(1).replace('.', ',')} c en ${tr.days} j</small>` : '<small class="muted">suivi depuis aujourd’hui</small>';
    const head = `${badge(br)}
      <div class="info"><b>${medal}${isFav(s.id) ? '<span class="fstar">★</span> ' : ''}${br || title(s.adresse)}</b><span class="addr">${br ? `${title(s.adresse)}, ${title(s.ville)}` : title(s.ville)}</span>
        <div class="meta">${s === best ? '<span class="tag best">Meilleur prix</span>' : ''}${isPause ? '<span class="tag net">⏸ Pause conseillée</span>' : ''}${isNet ? '<span class="tag net">💡 Meilleur choix</span>' : ''}${where}${state.sort === 'net' ? `<span class="tag">≈ ${eur2(netOf(s))} € tout compris</span>` : ''}${u && u.old ? `<span class="tag stale">${u.t}</span>` : ''}</div></div>
      <div class="price"><strong class="t-${tier}">${fmt(s.price)}<i>€</i></strong>${delta}</div>`;
    const go = `<div class="actions"><button class="favstar${isFav(s.id) ? ' on' : ''}" data-fav="${s.id}" aria-label="Favori" title="${isFav(s.id) ? 'Retirer des favoris' : 'Ajouter aux favoris'}">${isFav(s.id) ? '★' : '☆'}</button>${isFav(s.id) ? `<button class="favstar bell${state.alerts[s.id] ? ' on' : ''}" data-bell="${s.id}" aria-label="Alerte baisse de prix" title="Alerte baisse de prix">${state.alerts[s.id] ? '🔔' : '🔕'}</button>` : ''}<a class="go" data-go="${s.id}" href="${dirLink(s)}" target="_blank" rel="noopener">${isRoute ? 'Passer par cette station' : 'Y aller'}</a></div>`;
    return { u, head, go };
  };
  $('#list').innerHTML = list.length ? list.map(s => {
    const { u, head, go } = view(s);
    const row = ([k, n]) => `<tr class="${k === state.fuel ? 'sel' : ''}"><td>${n}</td><td>${fmt(s[k + '_prix'])} €</td></tr>`;
    const others = FUELS.filter(([k]) => k !== state.fuel && s[k + '_prix'] != null).map(row).join('');
    return `<li class="card${s === best ? ' best' : ''}${s.id === state.activeId ? ' active' : ''}${s.id === state.activeId && !state.fromMap ? ' open' : ''}" data-id="${s.id}">
      ${head}
      <div class="detail"><table>${row(FUELS.find(f => f[0] === state.fuel))}</table>${others ? `<details><summary>Autres carburants</summary><table>${others}</table></details>` : ''}
        ${(() => { const t = trendOf(s); return t ? `<div class="trend">${spark(t.pts)}<span>Évolution sur ${t.days} j (relevés de cet appareil)</span></div>` : ''; })()}
        <div class="note">${u ? 'Prix relevé ' + u.t : ''}${s.horaires_automate_24_24 === 'Oui' ? ' · Automate 24h/24' : ''}</div>${go}</div>
    </li>`;
  }).join('') : `<li class="empty">${isFavs ? '<div class="bigstar">☆</div><b>Aucune station favorite</b><br>Touchez ☆ sur une station pour suivre son prix et activer une alerte 🔔.<br><button class="go-btn" id="favBrowse" type="button">Voir les stations autour de moi</button>' : isRoute ? 'Aucune station sur ce trajet.<br>Élargissez la distance max.' : 'Aucune station dans ce rayon.<br>Essayez un rayon plus grand.'}</li>`;

  // fiche flottante de la station touchée sur la carte (visible même panneau replié)
  const pc = $('#pinCard'), sel = list.find(x => x.id === state.activeId);
  if (sel && state.fromMap) { const v = view(sel); pc.innerHTML = `<button class="x" aria-label="Fermer">×</button><div class="pc-row">${v.head}</div>${v.go}`; pc.hidden = false; }
  else pc.hidden = true;
  document.documentElement.style.setProperty('--pc-h', pc.hidden ? '0px' : (pc.offsetHeight + 12) + 'px');

  if (fit) {
    const top = $('#top').offsetHeight + 10, desk = isDesk();
    const opt = desk ? { paddingTopLeft: [50, 50], paddingBottomRight: [50, 50] } : { paddingTopLeft: [20, top], paddingBottomRight: [20, peek() + 20] };
    let pts;
    if (isRoute) pts = state.rt.line;
    else if (isFavs) pts = all.map(s => [s.geom.lat, s.geom.lon]);
    else { pts = byPrice.slice(0, 30).map(s => [s.geom.lat, s.geom.lon]); pts.push([state.center.lat, state.center.lon]); }
    if (pts.length) map.fitBounds(pts, { ...opt, maxZoom: 15, animate: true });
  }
  if (searchBtn) { searchBtn.remove(); searchBtn = null; }
}
function closeCard() {
  state.activeId = null; state.fromMap = false;
  if (state.prevSheet) { setSheet(state.prevSheet); state.prevSheet = null; }
  render(false);
}
function select(id, fromMap) {
  const same = state.activeId === id;
  if (same) return closeCard();
  const mobile = !isDesk();
  if (!(fromMap && mobile) && state.prevSheet) { setSheet(state.prevSheet); state.prevSheet = null; }
  if (fromMap && mobile) { if (!state.prevSheet) state.prevSheet = sheetPx(); setSheet(110); }   // libère la carte
  state.activeId = id; state.fromMap = !!fromMap;
  render(false);
  const s = cur().find(x => x.id === id);
  if (!s) return;
  const pc = $('#pinCard');
  if (fromMap && mobile && !pc.hidden) {
    // place la pastille entre les boutons de carburant et la fiche flottante
    const p = map.latLngToContainerPoint([s.geom.lat, s.geom.lon]), size = map.getSize();
    const topY = $('.chips').getBoundingClientRect().bottom + 8, cardTop = innerHeight - 110 - 12 - pc.offsetHeight;
    map.panBy([p.x - size.x / 2, p.y - ((topY + cardTop - 14) / 2 + 20)], { animate: true });
  } else map.panTo([s.geom.lat, s.geom.lon], { animate: true });
  if (!fromMap) $(`.card[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
$('#pinCard').addEventListener('click', e => {
  if (e.target.closest('.x')) return closeCard();
  const bl = e.target.closest('[data-bell]'); if (bl) return toggleBell(+bl.dataset.bell);
  const f = e.target.closest('[data-fav]'); if (f) toggleFav(+f.dataset.fav);
});
$('#list').addEventListener('click', e => {
  const bl = e.target.closest('[data-bell]'); if (bl) return toggleBell(+bl.dataset.bell);
  const f = e.target.closest('[data-fav]'); if (f) return toggleFav(+f.dataset.fav);
  if (e.target.closest('a')) return;
  const c = e.target.closest('.card'); if (c) select(+c.dataset.id);
});

/* ---------- Position & géocodage ---------- */
function myPos() {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error('Géolocalisation indisponible'));
    navigator.geolocation.getCurrentPosition(
      p => res({ lat: p.coords.latitude, lon: p.coords.longitude, label: 'Ma position' }),
      err => rej(new Error(err.code === 1 ? 'Autorisez la localisation ou saisissez un départ' : 'Position introuvable')),
      { timeout: 10000, maximumAge: 60000 });
  });
}
async function geocode(q) {
  const f = (await geoSearch(q, 1, false).catch(() => { throw new Error('Recherche de lieu indisponible'); }))[0]; if (!f) throw new Error(`Lieu introuvable : « ${q} »`);
  return { lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], label: f.properties.label };
}
function showMe(lat, lon) {
  if (meMarker) meMarker.setLatLng([lat, lon]);
  else meMarker = L.marker([lat, lon], { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [16, 16] }), interactive: false, zIndexOffset: 3000 }).addTo(map);
}
function setCenter(lat, lon, label, isMe) {
  state.center = { lat, lon, label }; store.set('center', state.center);
  if (isMe) showMe(lat, lon);
  load();
}

/* ---------- Suivi de position (« me suivre ») ---------- */
let watchId = null, lastQ = null, firstFix = true;
const fab = $('#follow');
function paintFollow() {
  fab.classList.toggle('on', state.follow && !state.paused);
  fab.classList.toggle('paused', state.follow && state.paused);
  fab.setAttribute('aria-pressed', state.follow);
  fab.title = !state.follow ? 'Me suivre' : state.paused ? 'Recentrer sur moi' : 'Arrêter le suivi';
}
function onPos(p) {
  const lat = p.coords.latitude, lon = p.coords.longitude;
  showMe(lat, lon);
  if (!state.follow) return;
  if (firstFix || !state.paused) {
    if (state.mode !== 'route' || firstFix) map.setView([lat, lon], firstFix ? Math.max(map.getZoom(), 14) : map.getZoom(), { animate: true });
  }
  firstFix = false;
  if (state.mode === 'near' && (!lastQ || km(lat, lon, lastQ.lat, lastQ.lon) >= Math.max(1.5, state.radius * .25))) {
    lastQ = { lat, lon }; setCenter(lat, lon, 'ma position', true);
  }
}
function startFollow() {
  if (!navigator.geolocation) return toast('Géolocalisation indisponible');
  state.follow = true; state.paused = false; firstFix = true; lastQ = null; paintFollow();
  watchId = navigator.geolocation.watchPosition(onPos, e => {
    // refus = on arrête ; signal perdu passager (tunnel…) = on continue d'écouter sans bruit
    if (e.code === 1) { toast('Autorisez la localisation pour être suivi'); stopFollow(); }
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 60000 });
  toast('Suivi de position activé');
}
function stopFollow() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null; state.follow = false; state.paused = false; paintFollow();
}
fab.onclick = () => {
  if (!state.follow) startFollow();
  else if (state.paused) { state.paused = false; paintFollow(); if (meMarker) map.panTo(meMarker.getLatLng()); }
  else { stopFollow(); toast('Suivi arrêté'); }
};
map.on('dragstart', () => { if (state.follow && !state.paused) { state.paused = true; paintFollow(); } });
function locate(silent) {
  const b = $('#locate'); b.classList.add('busy');
  myPos().then(p => { b.classList.remove('busy'); setCenter(p.lat, p.lon, 'ma position', true); })
    .catch(e => { b.classList.remove('busy'); if (!silent) toast(e.message); });
}
$('#locate').onclick = () => { if (state.mode !== 'near') setMode('near'); locate(false); };

/* ---------- Auto-complétion (partagée) ---------- */
const sug = $('#suggest');
let st;
function placeSuggest(input) {   // liste collée sous le champ, au-dessus de tout, et jamais plus haute que l'écran visible
  const r = input.getBoundingClientRect(), vh = (window.visualViewport ? window.visualViewport.height : innerHeight);
  Object.assign(sug.style, { top: Math.round(r.bottom + 4) + 'px', left: Math.round(r.left) + 'px', width: Math.round(r.width) + 'px', maxHeight: Math.max(120, vh - r.bottom - 16) + 'px' });
}
function attachSuggest(input, onPick) {
  input.addEventListener('input', () => {
    clearTimeout(st); input._picked = false;
    const v = input.value.trim();
    if (v.length < 3) { sug.hidden = true; return; }
    st = setTimeout(async () => {
      try {
        const seen = new Set(), feats = (await geoSearch(v, 8, true)).filter(f => { const k = f.properties.label + f.properties.context; return seen.has(k) ? false : (seen.add(k), true); }).slice(0, 5);
        sug.innerHTML = feats.map((f, i) => `<li data-i="${i}"><b>${esc(f.properties.label)}</b><small>${esc(f.properties.context)}</small></li>`).join('');
        sug._f = feats; sug._cb = onPick; sug._in = input; sug.hidden = !feats.length;
        placeSuggest(input);
      } catch { sug.hidden = true; }
    }, 250);
  });
  input.addEventListener('blur', () => setTimeout(() => { if (sug._in === input) sug.hidden = true; }, 200));
}
sug.addEventListener('pointerdown', e => e.preventDefault());
sug.addEventListener('click', e => {
  const li = e.target.closest('li'); if (!li) return;
  const f = sug._f[+li.dataset.i], [lon, lat] = f.geometry.coordinates;
  sug.hidden = true; sug._in.value = f.properties.label;
  sug._cb({ lat, lon, label: f.properties.label, short: f.properties.city || f.properties.name });
});
attachSuggest($('#q'), p => { $('#q').blur(); setCenter(p.lat, p.lon, p.short, false); });
attachSuggest($('#qa'), p => { state.A = p; $('#qb').focus(); });
attachSuggest($('#qb'), p => { state.B = p; $('#qb').blur(); });
$('#searchForm').addEventListener('submit', e => { e.preventDefault(); sug.querySelector('li')?.click(); });
$('#routeForm').addEventListener('submit', e => { e.preventDefault(); sug.hidden = true; searchRoute(); });
$('#locA').onclick = async () => { try { const p = await myPos(); state.A = p; $('#qa').value = ''; toast('Départ : ma position'); } catch (e) { toast(e.message); } };
$('#swap').onclick = () => {
  const a = $('#qa'), b = $('#qb');
  [a.value, b.value] = [b.value || '', a.value]; [state.A, state.B] = [state.B, state.A];
};

/* ---------- Onglets & réglages ---------- */
function setMode(m) {
  state.mode = m; store.set('mode', m);
  if (state.prevSheet) { setSheet(state.prevSheet); state.prevSheet = null; }
  document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.m === m));
  $('#searchForm').hidden = m !== 'near'; $('#routeForm').hidden = m !== 'route';
  $('#radius').hidden = m !== 'near'; $('#corridor').hidden = m !== 'route';
  sug.hidden = true; if (searchBtn) { searchBtn.remove(); searchBtn = null; }
  routeLayer.clearLayers();
  requestAnimationFrame(syncTop);
  if (m === 'route') collapseRoute(!!state.rt);
  if (m === 'near') { state.activeId = null; state.near.length ? render(true) : load(); }
  else if (m === 'fav') { state.activeId = null; state.fromMap = false; markers.clearLayers(); loadFavs(); }
  else {
    drawRoute(); state.activeId = null;
    if (state.rt) render(true);
    else { markers.clearLayers(); $('#count').textContent = 'Itinéraire'; $('#where').textContent = 'Du point A au point B'; $('#list').innerHTML = '<li class="empty">Saisissez un départ et une arrivée pour trouver<br>les carburants les moins chers sur le trajet.</li>'; }
  }
}
document.querySelector('.tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b && b.dataset.m !== state.mode) setMode(b.dataset.m); });
const syncTop = () => document.documentElement.style.setProperty('--top-h', $('#top').offsetHeight + 'px');
new ResizeObserver(syncTop).observe($('#top'));

const fuelsEl = $('#fuels');
let renderChips = function () {
  fuelsEl.innerHTML = FUELS.map(([k, n]) => `<button class="chip" role="radio" data-k="${k}" aria-checked="${k === state.fuel}">${k === state.fav ? '★ ' : ''}${n}</button>`).join('')
    + `<button class="chip favbtn" id="favBtn" aria-label="Définir comme carburant prioritaire" title="Définir ce carburant comme prioritaire">${state.fav === state.fuel ? '★ Prioritaire' : '☆ Prioritaire'}</button>`;
}
function renderCars() {
  $('#carbar').innerHTML = state.cars.map((c, i) => `<button class="chip carchip${i === state.car ? ' on' : ''}" data-car="${i}" title="${i === state.car ? 'Modifier ce véhicule' : 'Utiliser ce véhicule'}">🚗 ${esc(c.name)}${i === state.car && litres() ? ' · ' + litres() + ' L' : ''}</button>`).join('')
    + (state.cars.length < 2 ? `<button class="chip tankbtn" id="tankBtn" title="Ajouter un véhicule">🚗 ${state.cars.length ? '＋ 2ᵉ véhicule' : '＋ Ajouter mon véhicule (coût du plein)'}</button>` : '');
}
const _rc = renderChips; renderChips = function () { _rc(); renderCars(); };
renderChips();
$('#carbar').addEventListener('click', e => {
  if (e.target.closest('#tankBtn')) return openCar(state.cars.length);
  const cc = e.target.closest('[data-car]'); if (!cc) return;
  const i = +cc.dataset.car;
  if (i === state.car) return openCar(i);
  state.car = i; store.set('car', i);
  const c = activeCar(); if (c && FUELS.some(f => f[0] === c.fuel)) { state.fuel = c.fuel; store.set('fuel', c.fuel); }
  renderChips(); toast(`Véhicule : ${c.name}`);
  return state.mode === 'near' ? load() : state.mode === 'fav' ? loadFavs() : applyCorridor(false);
});
fuelsEl.addEventListener('click', e => {
  if (e.target.closest('#favBtn')) {
    state.fav = state.fav === state.fuel ? null : state.fuel;
    store.set('fav', state.fav); renderChips();
    toast(state.fav ? `${fuelLabel()} sera toujours affiché en premier à l'ouverture` : 'Carburant prioritaire retiré');
    return;
  }
  const b = e.target.closest('.chip'); if (!b) return;
  state.fuel = b.dataset.k; store.set('fuel', state.fuel);
  renderChips();
  if (state.mode === 'near') load(); else if (state.mode === 'fav') loadFavs(); else applyCorridor(false);
});
$('#radius').value = state.radius;
$('#radius').onchange = e => { state.radius = +e.target.value; store.set('radius', state.radius); load(); };
$('#corridor').value = state.corridor;
$('#corridor').onchange = e => { state.corridor = +e.target.value; store.set('corridor', state.corridor); applyCorridor(false); };
$('#sort').onclick = () => { state.sort = state.sort === 'price' ? 'net' : state.sort === 'net' ? 'pos' : 'price'; if (state.sort === 'net') toast('💡 Malin : prix du plein + trajet pour y aller');  store.set('sort', state.sort); render(false); };

map.on('dragend', () => {
  if (state.mode !== 'near') return;
  const c = map.getCenter();
  if (km(c.lat, c.lng, state.center.lat, state.center.lon) < Math.max(2, state.radius * .6) || searchBtn) return;
  searchBtn = L.DomUtil.create('button', 'pill here');
  searchBtn.textContent = 'Rechercher dans cette zone';
  searchBtn.onclick = () => { const m = map.getCenter(); setCenter(m.lat, m.lng, 'cette zone', false); };
  document.body.appendChild(searchBtn);
});

/* ---------- Bottom sheet (glisser) ---------- */
const sheet = $('#sheet');
const peek = () => innerHeight * .42, full = () => innerHeight * .88, sheetPx = () => sheet.offsetHeight;
function setSheet(px) { document.documentElement.style.setProperty('--sheet-h', Math.round(px) + 'px'); }
(() => {
  const g = $('#grab'); let y0 = null, h0, moved;
  g.addEventListener('pointerdown', e => { y0 = e.clientY; h0 = sheetPx(); moved = false; sheet.classList.add('dragging'); g.setPointerCapture(e.pointerId); });
  g.addEventListener('pointermove', e => { if (y0 == null) return; moved = true; setSheet(Math.min(full(), Math.max(110, h0 + y0 - e.clientY))); });
  const end = () => {
    if (y0 == null) return; sheet.classList.remove('dragging');
    const h = sheetPx();
    if (!moved) setSheet(h > peek() * 1.2 ? peek() : full());
    else setSheet([110, peek(), full()].reduce((a, b) => Math.abs(b - h) < Math.abs(a - h) ? b : a));
    y0 = null;
  };
  g.addEventListener('pointerup', end); g.addEventListener('pointercancel', end);
  g.addEventListener('keydown', e => { if (e.key === 'Enter') setSheet(sheetPx() > peek() * 1.2 ? peek() : full()); });
})();

/* ---------- Démarrage ---------- */
if (state.A) $('#qa').value = state.A.label === 'Ma position' ? '' : state.A.label;
if (state.B) $('#qb').value = state.B.label;
setMode(state.mode);
if (state.mode === 'near') { if (!store.get('center_set', false) || qs.get('source') === 'pwa') locate(true); }
store.set('center_set', true);
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});

/* ---------- Mes véhicules (2 max) : Marque → Modèle → Motorisation ---------- */
const tm = $('#tankModal');
let CATALOG = null, editing = 0, draft = null;
const num = v => { const n = parseFloat(String(v).replace(',', '.')); return isFinite(n) ? n : 0; };
// Aucune base ouverte ne donne la contenance du réservoir : estimation depuis la conso (à vérifier par l'utilisateur)
function estCap(wltp, fuel, kind) {
  if (kind === 'hr') return 45;
  const k = fuel === 'gazole' ? 11 : kind === 'hnr' ? 9.5 : 8.5;
  return Math.max(35, Math.min(95, Math.round(wltp * k / 5) * 5));
}
async function loadCatalog() {
  if (CATALOG) return CATALOG;
  try { CATALOG = (await getJSON('vehicles.json', { tries: 2, timeout: 12000 })).b || []; } catch { CATALOG = []; }
  return CATALOG;
}
const opt = (v, t, sel) => `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(t)}</option>`;
function carPreview() {
  const cap = Math.max(5, Math.min(200, num($('#tkCap').value) || 50)), lvl = +$('#tkLvl').value;
  $('#tkLvlTxt').textContent = lvl + ' %';
  $('#tkRes').innerHTML = `Il vous faut environ <b>${(Math.round(cap * (1 - lvl / 100) * 10) / 10).toString().replace('.', ',')} L</b> pour faire le plein.`;
  $('#tkEst').hidden = !draft.capEst;
  $('#cmHr').hidden = draft.kind !== 'hr';
}
function fillModels() {
  const b = CATALOG.find(x => x.n === $('#cmBrand').value), man = $('#cmBrand').value === '__man';
  $('#cmManual').hidden = !man; $('#cmFunnel').hidden = man;
  $('#cmModel').innerHTML = opt('', b ? 'Choisir le modèle…' : '—') + (b ? b.m.map(m => opt(m.n, m.n)).join('') : '');
  $('#cmModel').disabled = !b; fillVers();
}
function fillVers() {
  const b = CATALOG.find(x => x.n === $('#cmBrand').value), m = b && b.m.find(x => x.n === $('#cmModel').value);
  $('#cmVer').innerHTML = opt('', m ? 'Choisir la motorisation…' : '—') + (m ? m.v.map((v, i) => opt(i, `${v[0]} · ${v[1] === 'gazole' ? 'Diesel' : v[1] === 'e85' ? 'E85' : 'Essence'}${v[3] === 'hnr' ? ' · hybride' : v[3] === 'hr' ? ' · hybride rechargeable' : v[3] === 'gpl' ? ' · GPL' : ''}`)).join('') : '');
  $('#cmVer').disabled = !m;
}
function pickVer() {
  const b = CATALOG.find(x => x.n === $('#cmBrand').value), m = b && b.m.find(x => x.n === $('#cmModel').value), v = m && m.v[+$('#cmVer').value];
  if (!v) return;
  Object.assign(draft, { name: `${b.n} ${m.n}`, brand: b.n, model: m.n, ver: v[0], fuel: v[1], wltp: v[2], kind: v[3], manual: false });
  draft.conso = Math.round(v[2] * (v[3] === 'hr' ? 1 : 1.15) * 10) / 10;       // consommation réelle ≈ WLTP + 15 %
  draft.cap = estCap(v[2], v[1], v[3]); draft.capEst = true;
  $('#cmConso').value = draft.conso; $('#tkCap').value = draft.cap; carPreview();
}
async function openCar(i) {
  editing = i;
  const c = state.cars[i];
  draft = c ? { ...c } : { name: '', fuel: state.fuel, conso: 6.5, cap: 50, capEst: false, level: 20, manual: false };
  $('#cmTitle').textContent = c ? `Véhicule ${i + 1}` : `Ajouter un véhicule (${i + 1}/2)`;
  $('#tkOff').hidden = !c;
  $('#tkLvl').value = draft.level ?? 20; $('#tkCap').value = draft.cap || 50; $('#cmConso').value = draft.conso || '';
  $('#cmName').value = draft.manual ? draft.name : ''; $('#cmFuel').innerHTML = FUELS.map(([k, n]) => opt(k, n, k === draft.fuel)).join('');
  tm.hidden = false;
  const cat = await loadCatalog();
  $('#cmBrand').innerHTML = opt('', 'Choisir la marque…') + cat.map(b => opt(b.n, b.n, !draft.manual && b.n === draft.brand)).join('') + opt('__man', 'Autre véhicule (saisie manuelle)', !!(c && draft.manual));
  fillModels();
  if (c && !c.manual) {
    $('#cmModel').value = c.model; fillVers();
    const m = cat.find(x => x.n === c.brand)?.m.find(x => x.n === c.model), idx = m ? m.v.findIndex(v => v[0] === c.ver && v[1] === c.fuel) : -1;
    if (idx >= 0) $('#cmVer').value = idx;
  }
  carPreview();
}
$('#cmBrand').onchange = () => { fillModels(); if ($('#cmBrand').value === '__man') { draft.manual = true; draft.brand = draft.model = draft.ver = null; draft.capEst = false; draft.kind = ''; } carPreview(); };
$('#cmModel').onchange = () => { fillVers(); };
$('#cmVer').onchange = pickVer;
$('#tkCap').addEventListener('input', () => { draft.capEst = false; carPreview(); });
$('#cmConso').addEventListener('input', () => { draft.conso = num($('#cmConso').value); });
$('#tkLvl').addEventListener('input', carPreview);
$('#tkSave').onclick = () => {
  const cap = Math.max(5, Math.min(200, num($('#tkCap').value) || 50)), conso = num($('#cmConso').value);
  const man = $('#cmBrand').value === '__man';
  if (!man && !draft.model) return toast('Choisissez marque, modèle et motorisation (ou « Autre véhicule »)');
  if (man) { draft.manual = true; draft.fuel = $('#cmFuel').value; draft.name = $('#cmName').value.trim() || 'Mon véhicule'; }
  const car = { name: draft.name, brand: draft.brand || null, model: draft.model || null, ver: draft.ver || null, fuel: draft.fuel, conso: conso > 0 ? Math.min(conso, 40) : null, wltp: draft.wltp || null, kind: draft.kind || '', cap, capEst: !!draft.capEst, level: +$('#tkLvl').value, manual: !!draft.manual };
  state.cars[editing] = car; state.car = editing; store.set('cars', state.cars); store.set('car', state.car);
  state.fuel = car.fuel; store.set('fuel', car.fuel);
  tm.hidden = true; renderChips(); toast(`${car.name} enregistré · plein de ${litres()} L`);
  state.mode === 'near' ? load() : state.mode === 'fav' ? loadFavs() : applyCorridor(false);
};
$('#tkOff').onclick = () => {
  state.cars.splice(editing, 1); state.car = 0; store.set('cars', state.cars); store.set('car', 0);
  tm.hidden = true; renderChips(); render(false);
};
tm.addEventListener('click', e => { if (e.target === tm) tm.hidden = true; });
tm.addEventListener('click', e => { if (e.target === tm) tm.hidden = true; });


/* ---------- Petit jeu : économies cumulées, niveaux, confettis ---------- */
const LEVELS = [[0, 'Apprenti pompiste'], [5, 'Chasseur de centimes'], [20, 'Radar à bons plans'], [50, 'Stratège du plein'], [120, 'Roi du litre']];
state.score = store.get('score', { eur: 0, n: 0, last: null });
const lvlOf = e => { let i = 0; LEVELS.forEach((l, k) => { if (e >= l[0]) i = k; }); return i; };
function renderScore() {
  const el = $('#score'), s = state.score, i = lvlOf(s.eur), nxt = LEVELS[i + 1];
  el.hidden = !s.n;
  if (!s.n) return;
  el.innerHTML = `🏆 <b>${eur2(s.eur)} €</b> économisés · ${LEVELS[i][1]}${nxt ? `<span class="bar"><i style="width:${Math.min(100, (s.eur - LEVELS[i][0]) / (nxt[0] - LEVELS[i][0]) * 100)}%"></i></span>` : ''}`;
}
function confetti() {
  const c = document.createElement('div'); c.className = 'confetti';
  c.innerHTML = Array.from({ length: 26 }, (_, i) => `<i style="left:${Math.random() * 100}%;background:hsl(${i * 40},85%,55%);animation-delay:${Math.random() * .25}s;--dx:${(Math.random() - .5) * 120}px"></i>`).join('');
  document.body.appendChild(c); setTimeout(() => c.remove(), 1800);
}
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]'); if (!g) return;
  const s = cur().find(x => String(x.id) === g.dataset.go); if (!s || state.lastAvg == null) return;
  const gain = Math.max(0, (state.lastAvg - s.price) * (litres() || 40));
  const prev = lvlOf(state.score.eur);
  state.score.eur += gain; state.score.n++; store.set('score', state.score);
  renderScore(); confetti(); navigator.vibrate && navigator.vibrate(15);
  toast(gain >= .05 ? `🎉 +${eur2(gain)} € économisés vs la moyenne !` : 'Bonne route !');
  if (lvlOf(state.score.eur) > prev) setTimeout(() => toast(`🏅 Nouveau niveau : ${LEVELS[lvlOf(state.score.eur)][1]} !`), 2200);
});
renderScore();


/* ---------- Alertes baisse de prix (stations favorites) ----------
   Pas de serveur : la vérification se fait à l'ouverture de l'app, au retour sur l'app, puis toutes les 15 min tant qu'elle est ouverte. */
function toggleBell(id) {
  if (state.alerts[id]) { delete state.alerts[id]; store.set('alerts', state.alerts); toast('Alerte désactivée'); return render(false); }
  const s = cur().find(x => x.id === id) || state.favList.find(x => x.id === id);
  if (!s) return;
  state.alerts[id] = { fuel: state.fuel, ref: s.price };
  store.set('alerts', state.alerts);
  toast(`🔔 Je vous préviens si le ${fuelLabel()} baisse sous ${fmt(s.price)} €`);
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  render(false);
}
function renderAlerts() {
  const el = $('#alerts');
  el.hidden = !state.alertLog.length;
  el.innerHTML = state.alertLog.map((x, i) => `<div class="alert"><span>🔔 <b>${esc(x.name)}</b> · ${esc(x.fuel)} <b>${fmt(x.price)} €</b> <em>−${(x.drop * 100).toFixed(1).replace('.', ',')} c</em></span><button data-ax="${i}" aria-label="Fermer">×</button></div>`).join('');
}
$('#alerts').addEventListener('click', e => {
  const b = e.target.closest('[data-ax]'); if (!b) return;
  state.alertLog.splice(+b.dataset.ax, 1); store.set('alertlog', state.alertLog); renderAlerts();
});
let checking = false;
async function checkAlerts() {
  const ids = Object.keys(state.alerts);
  if (!ids.length || checking) return;
  checking = true;
  try {
    const p = new URLSearchParams({ select: FIELDS, limit: 100, where: ids.slice(0, 100).map(i => `id=${+i}`).join(' or ') });
    const rows = (await getJSON(`${API}records?${p}`, { tries: 2, timeout: 12000 })).results;
    recordHist(rows);
    rows.forEach(s => {
      const al = state.alerts[s.id], np = al && s[al.fuel + '_prix'];
      if (np == null) return;
      if (al.ref - np >= 0.0095) {
        const name = brandOf(s) || state.favs[s.id]?.ville || title(s.ville), fl = (FUELS.find(f => f[0] === al.fuel) || [])[1] || al.fuel;
        state.alertLog.unshift({ name, fuel: fl, price: np, drop: al.ref - np, t: Date.now() });
        state.alertLog = state.alertLog.slice(0, 5);
        try { if ('Notification' in window && Notification.permission === 'granted') new Notification('Gazolina : baisse de prix', { body: `${name} · ${fl} ${fmt(np)} €`, icon: 'icons/icon-192.png' }); } catch {}
        toast(`🔔 ${name} : ${fl} a baissé à ${fmt(np)} €`);
      }
      al.ref = np;
    });
    store.set('alerts', state.alerts); store.set('alertlog', state.alertLog); renderAlerts();
  } catch {} finally { checking = false; }
}
renderAlerts();
setTimeout(checkAlerts, 2500);
setInterval(checkAlerts, 15 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkAlerts(); });

$('#list').addEventListener('click', e => { if (e.target.closest('#favBrowse')) setMode('near'); });


/* ---------- Menu Filtres ---------- */
const fpop = $('#fpop'), fbtn = $('#fbtn');
fbtn.onclick = e => { e.stopPropagation(); fpop.hidden = !fpop.hidden; fbtn.setAttribute('aria-expanded', String(!fpop.hidden)); };
document.addEventListener('click', e => { if (!fpop.hidden && !e.target.closest('.ctrl')) { fpop.hidden = true; fbtn.setAttribute('aria-expanded', 'false'); } });

/* ---------- Tirer pour actualiser ---------- */
(() => {
  const sc = $('.scroll'), ptr = $('#ptr'); let y0 = null, dy = 0;
  sc.addEventListener('touchstart', e => { y0 = sc.scrollTop <= 0 ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
  sc.addEventListener('touchmove', e => {
    if (y0 == null) return;
    dy = Math.max(0, Math.min(90, (e.touches[0].clientY - y0) * .5));
    ptr.style.height = dy + 'px'; ptr.style.opacity = Math.min(1, dy / 50); ptr.classList.toggle('ready', dy > 45);
  }, { passive: true });
  sc.addEventListener('touchend', () => {
    if (y0 == null) return; y0 = null;
    const go = dy > 45; ptr.style.height = go ? '38px' : '0'; ptr.classList.toggle('spin', go);
    if (go) {
      (state.mode === 'near' ? load() : state.mode === 'fav' ? loadFavs() : Promise.resolve(applyCorridor(false)));
      setTimeout(() => { ptr.classList.remove('spin', 'ready'); ptr.style.height = '0'; ptr.style.opacity = 0; toast('Prix actualisés'); }, 1400);
    } else { ptr.style.opacity = 0; }
  });
})();

/* ---------- Accueil au premier lancement ---------- */
(() => {
  if (store.get('onboarded', false) || qs.get('source') === 'pwa' && state.cars.length) return;
  const box = $('#onb'), body = $('#onbBody'); let step = 0;
  const steps = [
    () => `<h3>👋 Bienvenue sur Gazolina</h3><p class="tk-note">Les carburants les moins chers autour de vous et sur votre trajet. Trois petites questions pour régler l'app.</p>
      <label class="fld">Votre carburant habituel</label><div class="onbfuels">${FUELS.map(([k, n]) => `<button class="chip${k === state.fuel ? ' on' : ''}" data-f="${k}">${n}</button>`).join('')}</div>
      <div class="modal-actions"><button class="go-btn" data-next>Continuer</button></div>`,
    () => `<h3>🚗 Votre véhicule</h3><p class="tk-note">Pour calculer le coût d'un plein et d'un trajet. Vous pourrez l'ajouter plus tard.</p>
      <div class="modal-actions"><button class="pill" data-next>Plus tard</button><button class="go-btn" data-car>Ajouter mon véhicule</button></div>`,
    () => `<h3>📍 Votre position</h3><p class="tk-note">Pour afficher les stations les plus proches. Elle reste sur votre téléphone.</p>
      <div class="modal-actions"><button class="pill" data-done>Non merci</button><button class="go-btn" data-loc>Autoriser la position</button></div>`
  ];
  const draw = () => { body.innerHTML = steps[step](); };
  const finish = () => { store.set('onboarded', true); box.hidden = true; };
  box.addEventListener('click', e => {
    const f = e.target.closest('[data-f]');
    if (f) { state.fuel = f.dataset.f; state.fav = state.fuel; store.set('fuel', state.fuel); store.set('fav', state.fav); renderChips(); load(); return draw(); }
    if (e.target.closest('[data-next]')) { step++; return draw(); }
    if (e.target.closest('[data-car]')) { finish(); return openCar(0); }
    if (e.target.closest('[data-loc]')) { finish(); return locate(false); }
    if (e.target.closest('[data-done]')) return finish();
  });
  draw(); box.hidden = false;
})();
