// Map assessment page: basemap, plan overlay with calibration, drawing of asset / line of
// protection / vectors, and per-vector impact results from the existing engine.
/* global maplibregl */
import { VEHICLES, KPH_PER_MPH, MASS_KG, TEST_SPEEDS_KPH, MAX_TEST_SPEED_KPH, nextTestSpeed, testSpeedText, buildRouteSpeeds, startArg } from './maths.js';
import { VERSION } from './version.js';
import { mountThemeToggle } from './theme.js';
import { reportTable, copyRich, flash, hovvaTable } from './copy.js';
import { newProject, newVector, resolveVector, pathLength } from './model.js';
import { makeFrame } from './frames.js';
import { planToLocal, localToPlan, scaleFromTwoPoints, rescale, checkError, measureOnPlan, fitSimilarity } from './calibrate.js';
import { putBlob, getBlob, deleteBlob, loadJSON, saveJSON, blobToDataURL, dataURLToBlob } from './store.js';
import { area, perimeter, polylineLength, dist, centroid, pointInPolygon, nearestOnPolyline, offsetPolygon, simplify, rectangleFrom, minDistance, bufferLine, convexHull } from './geometry/polygon.js';
import { fetchOSM, fetchBuildingAt } from './osm.js';
import { generateVectors } from './autogen.js';
import { requiredProtection, isoDesignation, ISO_CLASS } from './summary.js';
import { loadCatalogue, findProducts, judgeProduct, sectionNeeds, sectionKey, specOf, specText, needText } from './products.js';
import { mountFinder, copySpec } from './finder.js';
import { initPanel, goTo, showStep, setStepStates, STEP_OF } from './panel.js';
import { speedProfile, routePoints, pointAt, colourRuns } from './profile.js';

const KEY_PROJECT = 'vda-map-project-v1', KEY_MAPTILER = 'vda-maptiler-key', KEY_CALC = 'vda-tool-state-v1';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const uid = (p) => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// Speed bands follow the impact test speeds (km/h).
const BAND_COLOURS = ['#2a9d8f', '#8ab17d', '#e9c46a', '#f4a261', '#e76f51', '#e63946', '#c1121f', '#b5179e']; // readable on light and dark maps
const bandColour = (kph) => { const i = TEST_SPEEDS_KPH.findIndex((t) => kph <= t); return BAND_COLOURS[i < 0 ? BAND_COLOURS.length - 1 : i]; };

// ---------- state ----------
let project = loadJSON(KEY_PROJECT) || blankProject();
let frame = project.anchor ? makeFrame(project.anchor) : null;
let planURL = null, planImg = null; // object URL and natural size of the plan image
let mode = null; // null | {kind:'draw', what, points:[]} | {kind:'pick', purpose, picks:[]}
let selected = null; // {kind:'vector'|'lop'|'asset', id}
let drag = null;
let selectedVertex = null; // index of the selected point on the selected item
// The site-wide key comes from config.js (written at deploy from the MAPTILER_KEY setting in
// Vercel). A key saved in this browser overrides it; clearing the box goes back to the site key.
const SITE_KEY = (window.VDA_CONFIG && window.VDA_CONFIG.maptilerKey) || '';
let ownKey = ''; try { ownKey = localStorage.getItem(KEY_MAPTILER) || ''; } catch { /* ignore */ }
let mtKey = ownKey || SITE_KEY;
let results = new Map(); // vector id -> computed result

function blankProject() {
  return newProject({ anchor: null, plan: null, view: { center: [-1.5, 53.0], zoom: 5 }, vectorCounter: 1, obstacles: [], osm: null, osmExcluded: [], details: { date: new Date().toISOString().slice(0, 10) }, issues: [], locked: false });
}
project.obstacles = project.obstacles || []; project.osmExcluded = project.osmExcluded || [];
project.details = project.details || {}; project.issues = project.issues || [];
if (project.searchGround) $('ag-ground').value = project.searchGround;
let saveTimer;
function save() { clearTimeout(saveTimer); saveTimer = setTimeout(() => saveJSON(KEY_PROJECT, project), 250); }
const isEmpty = () => !project.plan && !project.osm && !project.assets.length && !project.lops.length && !project.vectors.length && !project.obstacles?.length;
function ensureFrame(lngLat) {
  if (frame && !isEmpty()) return;
  project.anchor = { lng: lngLat.lng, lat: lngLat.lat };
  frame = makeFrame(project.anchor);
}
const toLocal = (ll) => frame.toLocal({ lng: ll.lng, lat: ll.lat });
const toLL = (p) => { const q = frame.toLngLat(p); return [q.lng, q.lat]; };

// ---------- map ----------
const map = new maplibregl.Map({
  container: 'map',
  style: { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eef0f2' } }] },
  center: project.view.center, zoom: project.view.zoom, maxZoom: 22, attributionControl: { compact: true },
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), 'top-right');
const geo = new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, fitBoundsOptions: { maxZoom: 18 }, showUserLocation: true });
map.addControl(geo, 'top-right');
geo.on('error', () => toast('Your location is not available. Allow location for this site in the browser, then try again.'));
map.addControl(new maplibregl.ScaleControl({ unit: 'metric', maxWidth: 140 }), 'bottom-left');
map.on('moveend', () => { const c = map.getCenter(); project.view = { center: [c.lng, c.lat], zoom: map.getZoom() }; save(); });
map.on('zoomend', () => { if (selected) renderAll(true); }); // "add point" dots depend on zoom

function basemapSource(kind) {
  if (kind === 'none') return null;
  if (mtKey) {
    const k = encodeURIComponent(mtKey);
    return kind === 'satellite'
      ? { type: 'raster', tiles: [`https://api.maptiler.com/maps/satellite/256/{z}/{x}/{y}.jpg?key=${k}`], tileSize: 256, maxzoom: 20, attribution: '© MapTiler © OpenStreetMap contributors' }
      : { type: 'raster', tiles: [`https://api.maptiler.com/maps/streets-v2/256/{z}/{x}/{y}.png?key=${k}`], tileSize: 256, maxzoom: 20, attribution: '© MapTiler © OpenStreetMap contributors' };
  }
  return { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© OpenStreetMap contributors' };
}
function setBasemap(kind) {
  if (kind === 'satellite' && !mtKey) { toast('Satellite needs a map key (Site step). Showing the street map.'); kind = 'streets'; }
  for (const b of $('basemap').children) { const on = b.dataset.base === kind; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
  if (map.getLayer('base')) map.removeLayer('base');
  if (map.getSource('base')) map.removeSource('base');
  const src = basemapSource(kind);
  if (src) { map.addSource('base', src); map.addLayer({ id: 'base', type: 'raster', source: 'base' }, 'plan-anchor'); }
  project.basemap = kind; save();
  setBuildingSource();
}

// Building outlines for "Tap a building" come from MapTiler's vector tiles (the same service as
// the basemap), drawn invisibly so a tap can find them. Without a key they come from OpenStreetMap.
let buildingKey = null;
function setBuildingSource() {
  if (buildingKey === mtKey || !map.getLayer('plan-anchor')) return;
  if (map.getLayer('mt-building')) map.removeLayer('mt-building');
  if (map.getSource('mt-vec')) map.removeSource('mt-vec');
  buildingKey = mtKey;
  if (!mtKey) return;
  map.addSource('mt-vec', { type: 'vector', url: `https://api.maptiler.com/tiles/v3/tiles.json?key=${encodeURIComponent(mtKey)}` });
  map.addLayer({ id: 'mt-building', type: 'fill', source: 'mt-vec', 'source-layer': 'building', minzoom: 13, paint: { 'fill-color': '#000', 'fill-opacity': 0 } }, 'plan-anchor');
}

const EMPTY = { type: 'FeatureCollection', features: [] };
map.on('load', () => {
  map.addLayer({ id: 'plan-anchor', type: 'background', paint: { 'background-opacity': 0 } }); // keeps plan above basemap
  for (const id of ['osm', 'obstacle', 'asset', 'lop', 'req', 'raw', 'path', 'speed', 'handles', 'mids', 'temp', 'picks', 'snap']) map.addSource(id, { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'osm-fill', type: 'fill', source: 'osm', paint: { 'fill-color': ['case', ['get', 'excluded'], '#2a9d8f', ['get', 'water'], '#1d6fd6', '#6b7280'], 'fill-opacity': ['case', ['get', 'sel'], 0.55, ['get', 'excluded'], 0.15, 0.3] } });
  map.addLayer({ id: 'osm-line', type: 'line', source: 'osm', paint: { 'line-color': ['case', ['get', 'excluded'], '#2a9d8f', '#4b5563'], 'line-width': ['case', ['get', 'sel'], 2.5, 0.8], 'line-dasharray': [1, 0] } });
  map.addLayer({ id: 'obstacle-fill', type: 'fill', source: 'obstacle', paint: { 'fill-color': '#7c3aed', 'fill-opacity': ['case', ['get', 'sel'], 0.5, 0.3] } });
  map.addLayer({ id: 'obstacle-line', type: 'line', source: 'obstacle', paint: { 'line-color': '#7c3aed', 'line-width': 2 } });
  // Protected zone: the area inside a closed line of protection, lightly shaded.
  map.addLayer({ id: 'lop-zone', type: 'fill', source: 'lop', filter: ['==', ['get', 'closed'], true], paint: { 'fill-color': '#e63946', 'fill-opacity': 0.07 } });
  // The asset: solid tint plus diagonal hatching (the drawing convention for what is protected),
  // with a contrasting casing under a bright outline so it reads on light, dark and satellite maps.
  map.addImage('asset-hatch', hatchImage(ASSET_COLOUR), { pixelRatio: 2 });
  map.addLayer({ id: 'asset-fill', type: 'fill', source: 'asset', paint: { 'fill-color': ASSET_COLOUR, 'fill-opacity': ['case', ['get', 'sel'], 0.3, 0.16] } });
  map.addLayer({ id: 'asset-hatch', type: 'fill', source: 'asset', paint: { 'fill-pattern': 'asset-hatch', 'fill-opacity': 0.9 } });
  map.addLayer({ id: 'asset-casing', type: 'line', source: 'asset', layout: { 'line-join': 'round' }, paint: { 'line-color': casingColour(), 'line-width': ['case', ['get', 'sel'], 7, 5], 'line-opacity': 0.85 } });
  map.addLayer({ id: 'asset-line', type: 'line', source: 'asset', layout: { 'line-join': 'round' }, paint: { 'line-color': ASSET_COLOUR, 'line-width': ['case', ['get', 'sel'], 3.5, 2.5] } });
  map.addLayer({ id: 'raw', type: 'line', source: 'raw', paint: { 'line-color': '#555', 'line-width': 1.5, 'line-dasharray': [2, 2], 'line-opacity': 0.8 } });
  map.addLayer({ id: 'path-casing', type: 'line', source: 'path', filter: ['!=', ['get', 'status'], 'rejected'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': casingColour(), 'line-width': ['case', ['get', 'sel'], 9, 6] } });
  map.addLayer({ id: 'path', type: 'line', source: 'path', filter: ['==', ['get', 'status'], 'firm'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'colour'], 'line-width': ['case', ['get', 'sel'], 6, 3.5] } });
  map.addLayer({ id: 'path-sugg', type: 'line', source: 'path', filter: ['==', ['get', 'status'], 'suggested'], layout: { 'line-join': 'round' }, paint: { 'line-color': ['get', 'colour'], 'line-width': ['case', ['get', 'sel'], 6, 3.5], 'line-dasharray': [1.5, 1] } });
  // The selected route, coloured by the speed reached at each point along it.
  map.addLayer({ id: 'speed', type: 'line', source: 'speed', layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': ['get', 'colour'], 'line-width': 6 } });
  map.addImage('arrow', arrowImage(), { pixelRatio: 2 });
  map.addLayer({ id: 'path-arrow', type: 'symbol', source: 'path', filter: ['!=', ['get', 'status'], 'rejected'], layout: { 'symbol-placement': 'line', 'symbol-spacing': 110, 'icon-image': 'arrow', 'icon-allow-overlap': true, 'icon-size': ['case', ['get', 'sel'], 1, 0.75] } });
  map.addLayer({ id: 'path-rej', type: 'line', source: 'path', filter: ['==', ['get', 'status'], 'rejected'], paint: { 'line-color': '#888', 'line-width': 2, 'line-opacity': 0.5, 'line-dasharray': [1, 2] } });
  map.addLayer({ id: 'lop-line', type: 'line', source: 'lop', filter: ['==', '$type', 'LineString'], paint: { 'line-color': '#e63946', 'line-width': ['case', ['get', 'sel'], 7, 5] } });
  map.addLayer({ id: 'lop-req', type: 'line', source: 'req', paint: { 'line-color': ['get', 'colour'], 'line-width': 7 } });
  map.addLayer({ id: 'lop-dash', type: 'line', source: 'lop', filter: ['==', '$type', 'LineString'], paint: { 'line-color': '#fff', 'line-width': 2, 'line-dasharray': [1, 1.5] } });
  map.addLayer({ id: 'temp-line', type: 'line', source: 'temp', filter: ['==', '$type', 'LineString'], paint: { 'line-color': '#e0a100', 'line-width': 2.5, 'line-dasharray': [2, 1] } });
  map.addLayer({ id: 'temp-pts', type: 'circle', source: 'temp', filter: ['==', '$type', 'Point'], paint: { 'circle-radius': 4, 'circle-color': '#e0a100', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });
  map.addLayer({ id: 'mids', type: 'circle', source: 'mids', paint: { 'circle-radius': ['case', ['get', 'coarse'], 7, 4], 'circle-color': '#1d3557', 'circle-opacity': 0.6, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });
  map.addLayer({ id: 'handles', type: 'circle', source: 'handles', paint: { 'circle-radius': ['case', ['get', 'coarse'], 10, 6], 'circle-color': ['case', ['get', 'sel'], '#e0a100', '#fff'], 'circle-stroke-color': '#1d3557', 'circle-stroke-width': 2.5 } });
  map.addLayer({ id: 'snap', type: 'circle', source: 'snap', paint: { 'circle-radius': 9, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#e0a100', 'circle-stroke-width': 3 } });
  map.addLayer({ id: 'picks', type: 'circle', source: 'picks', paint: { 'circle-radius': 6, 'circle-color': ['get', 'colour'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  setBasemap(project.basemap || 'streets');
  setBuildingSource();
  restorePlan().then(renderAll);
});

// ---------- asset styling ----------
const ASSET_COLOUR = '#3b82f6';
const casingColour = () => (document.documentElement.dataset.theme === 'light' ? '#ffffff' : '#0b1220');
function hatchImage(colour) {
  const n = 24, c = document.createElement('canvas'); c.width = c.height = n;
  const g = c.getContext('2d');
  g.strokeStyle = colour; g.lineWidth = 2.5; g.globalAlpha = 0.75;
  for (const o of [-n, 0, n]) { g.beginPath(); g.moveTo(o, n); g.lineTo(o + n, 0); g.stroke(); }
  return g.getImageData(0, 0, n, n);
}

// A small chevron pointing along the route, so its direction is plain.
function arrowImage() {
  const n = 28, c = document.createElement('canvas'); c.width = c.height = n;
  const g = c.getContext('2d'); g.lineCap = g.lineJoin = 'round';
  for (const [w, col] of [[9, '#000'], [4.5, '#fff']]) { g.strokeStyle = col; g.lineWidth = w; g.beginPath(); g.moveTo(10, 7); g.lineTo(18, 14); g.lineTo(10, 21); g.stroke(); }
  return g.getImageData(0, 0, n, n);
}

// ---------- messages on the map ----------
// Status lines live in the panel beside their buttons. When that line cannot be seen (another
// step is open, the panel is hidden, or a phone is showing the details sheet) it shows here too.
let toastTimer;
function toast(text) {
  const el = $('toast'); clearTimeout(toastTimer);
  el.textContent = text; el.hidden = !text;
  if (text && !text.endsWith('…')) toastTimer = setTimeout(() => { el.hidden = true; }, 6000);
}
const noSignal = () => toast('No connection. The map picture, place search and building look-up are off. Drawing, saving and reports still work.');
if (!navigator.onLine) noSignal();
addEventListener('offline', noSignal);
const canSee = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && el.contains(document.elementFromPoint(b.left + 8, b.top + 6)); };
for (const id of ['osm-status', 'ag-status', 'plan-status', 'vec-clear-status', 'proj-status']) {
  new MutationObserver(() => { if (canSee($(id))) $('toast').hidden = true; else toast($(id).textContent); }).observe($(id), { childList: true, characterData: true, subtree: true });
}

// ---------- plan overlay ----------
const planCorners = () => {
  const { w, h, placement: T } = project.plan;
  return [{ u: 0, v: 0 }, { u: w, v: 0 }, { u: w, v: h }, { u: 0, v: h }].map((p) => toLL(planToLocal(T, p)));
};
function showPlan() {
  if (map.getLayer('plan')) map.removeLayer('plan');
  if (map.getSource('plan')) map.removeSource('plan');
  if (!project.plan || !planURL) return;
  map.addSource('plan', { type: 'image', url: planURL, coordinates: planCorners() });
  map.addLayer({ id: 'plan', type: 'raster', source: 'plan', paint: { 'raster-opacity': project.plan.opacity ?? 0.7, 'raster-fade-duration': 0 } }, 'lop-zone');
}
function updatePlanCoords() { const s = map.getSource('plan'); if (s) s.setCoordinates(planCorners()); }
async function restorePlan() {
  if (!project.plan) return;
  const blob = await getBlob(`plan:${project.id}`);
  if (!blob) { project.plan = null; save(); return; }
  planURL = URL.createObjectURL(blob);
  showPlan();
}
$('plan-file').addEventListener('change', async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  if (guard()) return;
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) { await openPdf(file); return; }
  usePlanImage(file, file.name);
});
function usePlanImage(blob, name, source = null) {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.onload = async () => {
    ensureFrame(map.getCenter());
    const c = toLocal(map.getCenter());
    const b = map.getBounds();
    const viewW = Math.abs(toLocal(b.getNorthEast()).x - toLocal(b.getSouthWest()).x);
    const s0 = (viewW * 0.6) / img.naturalWidth; // first guess only; the plan is "not scaled" until set
    const T = { s: s0, theta: 0, tx: 0, ty: 0 };
    const mid = planToLocal(T, { u: img.naturalWidth / 2, v: img.naturalHeight / 2 });
    T.tx = c.x - mid.x; T.ty = c.y - mid.y;
    if (planURL) URL.revokeObjectURL(planURL);
    planURL = url;
    project.plan = { name, source, w: img.naturalWidth, h: img.naturalHeight, placement: T, opacity: 0.7, scale: null, check: null, align: null };
    await putBlob(`plan:${project.id}`, blob);
    $('plan-status').textContent = 'Plan placed in the middle of the map. Next: set its scale, then align it to the map.';
    save(); showPlan(); renderAll();
  };
  img.onerror = () => { $('plan-status').textContent = 'That file could not be read as an image.'; };
  img.src = url;
}

// PDF plans: rendered page by page with PDF.js (loaded only when needed).
let pdfDoc = null, pdfName = '';
async function loadPdfJs() {
  if (window.pdfjsLib) return window.pdfjsLib;
  await new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/pdfjs-3.11.174/pdf.min.js'; s.onload = resolve; s.onerror = () => reject(new Error('Could not load the PDF reader'));
    document.head.appendChild(s);
  });
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs-3.11.174/pdf.worker.min.js';
  return window.pdfjsLib;
}
async function openPdf(file) {
  $('plan-status').textContent = 'Reading the PDF…';
  try {
    const lib = await loadPdfJs();
    pdfDoc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    pdfName = file.name;
    if (pdfDoc.numPages === 1) { await usePdfPage(1); return; }
    $('pdf-page').innerHTML = Array.from({ length: pdfDoc.numPages }, (_, i) => `<option value="${i + 1}">${i + 1} of ${pdfDoc.numPages}</option>`).join('');
    $('pdf-pick').hidden = false;
    $('plan-status').textContent = `The PDF has ${pdfDoc.numPages} pages. Choose the site plan page.`;
  } catch (err) { $('plan-status').textContent = `Could not read that PDF: ${err.message}`; }
}
$('pdf-use').addEventListener('click', () => usePdfPage(+$('pdf-page').value));
async function usePdfPage(n) {
  $('plan-status').textContent = `Rendering page ${n}…`;
  try {
    const page = await pdfDoc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    // Sharp enough to read drawing detail, within what phones can hold in a canvas.
    const scale = Math.min(4, 4096 / Math.max(base.width, base.height));
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    $('pdf-pick').hidden = true;
    usePlanImage(blob, `${pdfName}, page ${n}`, { pdf: pdfName, page: n, pointsWide: base.width, pointsHigh: base.height });
  } catch (err) { $('plan-status').textContent = `Could not render that page: ${err.message}`; }
}
$('plan-opacity').addEventListener('input', (e) => {
  project.plan.opacity = +e.target.value; save();
  if (map.getLayer('plan')) map.setPaintProperty('plan', 'raster-opacity', project.plan.opacity);
});
$('plan-remove').addEventListener('click', async () => {
  await deleteBlob(`plan:${project.id}`); project.plan = null; save(); showPlan(); renderAll();
});
$('plan-scale').addEventListener('click', () => startPick('scale'));
$('plan-check').addEventListener('click', () => startPick('check'));
$('plan-align').addEventListener('click', () => startPick('align'));

function renderPlanFacts() {
  const p = project.plan;
  $('plan-tools').hidden = !p;
  if (!p) return;
  $('plan-opacity').value = p.opacity ?? 0.7;
  const rows = [['File', esc(p.name)]];
  rows.push(['Scale', p.scale ? `${(p.placement.s * 1000).toFixed(2)} mm per pixel (${p.scale.metres} m between two points)` : '<span class="bad">Not set: distances are guesses</span>']);
  if (p.check) {
    const e = p.check.errPct, cls = Math.abs(e) > 5 ? 'bad' : Math.abs(e) > 2 ? 'bad' : 'ok';
    rows.push(['Check', `<span class="${cls}">${p.check.measured.toFixed(2)} m measured vs ${p.check.known} m known (${e > 0 ? '+' : ''}${e.toFixed(1)} %)${Math.abs(e) > 5 ? ' – too large for a report' : Math.abs(e) > 2 ? ' – over 2 %' : ''}</span>`]);
  } else rows.push(['Check', p.scale ? 'Not checked yet' : '–']);
  if (p.align) {
    const worst = Math.max(...p.align.residuals);
    rows.push(['Aligned', `${p.align.residuals.length} control points, worst residual ${worst.toFixed(2)} m${p.align.scaleDiffPct != null ? `; map implies a scale ${p.align.scaleDiffPct > 0 ? '+' : ''}${p.align.scaleDiffPct.toFixed(1)} % from yours` : ''}`]);
  }
  $('plan-facts').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
}

// ---------- picking (calibration) ----------
const PICK_TEXT = {
  scale: ['Click the first end of a known distance on the plan.', 'Click the other end.', 'Enter the real distance between the two points.'],
  check: ['Click the first end of a second known distance.', 'Click the other end.', 'Enter its real length to check the scale.'],
  align: ['Click a feature on the plan.', 'Now click where that feature really is on the map.', 'Click a second feature on the plan, far from the first.', 'Click where it really is on the map.', 'Apply the alignment, or click another feature on the plan to add a pair.'],
};
function startPick(purpose) {
  if (!project.plan) return;
  cancelMode();
  mode = { kind: 'pick', purpose, picks: [] };
  document.body.classList.add('drawing');
  renderPick();
}
function renderPick() {
  const box = $('pick-box');
  box.hidden = !(mode && mode.kind === 'pick');
  if (box.hidden) { setData('picks', EMPTY); return; }
  const { purpose, picks } = mode;
  const steps = PICK_TEXT[purpose];
  const n = picks.length;
  const step = purpose !== 'align' ? Math.min(n, 2) : n < 4 ? n : n % 2 === 0 ? 4 : 1;
  $('pick-msg').textContent = steps[step];
  const needDist = purpose !== 'align' && picks.length === 2;
  $('pick-form').hidden = !(needDist || (purpose === 'align' && picks.length >= 4 && picks.length % 2 === 0));
  $('pick-dist').hidden = !needDist;
  $('pick-form').querySelector('button').textContent = needDist ? 'Apply' : 'Apply alignment';
  if (needDist) setTimeout(() => $('pick-dist').focus(), 0);
  setData('picks', { type: 'FeatureCollection', features: picks.map((p, i) => ({ type: 'Feature', properties: { colour: purpose === 'align' && i % 2 ? '#2a9d8f' : '#e0a100' }, geometry: { type: 'Point', coordinates: toLL(p.local) } })) });
}
function pickClick(ll) {
  const local = toLocal(ll);
  mode.picks.push({ local, plan: localToPlan(project.plan.placement, local) });
  if (mode.purpose !== 'align' && mode.picks.length > 2) mode.picks.length = 2;
  renderPick();
}
$('pick-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const p = project.plan, picks = mode.picks;
  try {
    if (mode.purpose === 'scale') {
      const metres = +$('pick-dist').value;
      const s = scaleFromTwoPoints(picks[0].plan, picks[1].plan, metres);
      const pivot = { u: (picks[0].plan.u + picks[1].plan.u) / 2, v: (picks[0].plan.v + picks[1].plan.v) / 2 };
      p.placement = rescale(p.placement, s, pivot);
      p.scale = { a: picks[0].plan, b: picks[1].plan, metres, at: new Date().toISOString() };
      p.check = null;
    } else if (mode.purpose === 'check') {
      const known = +$('pick-dist').value;
      if (!(known > 0)) throw new Error('Enter a distance above 0');
      const measured = measureOnPlan(p.placement, picks[0].plan, picks[1].plan);
      p.check = { a: picks[0].plan, b: picks[1].plan, known, measured, errPct: checkError(measured, known), at: new Date().toISOString() };
    } else {
      const pairs = [];
      for (let i = 0; i + 1 < picks.length; i += 2) pairs.push({ plan: picks[i].plan, local: picks[i + 1].local });
      const fit = fitSimilarity(pairs, { fixedScale: p.scale ? p.placement.s : undefined });
      p.placement = fit.placement;
      p.align = { pairs, residuals: fit.residuals, scaleDiffPct: p.scale ? (fit.fittedScale / p.placement.s - 1) * 100 : null, at: new Date().toISOString() };
    }
  } catch (err) { $('pick-msg').textContent = err.message; return; }
  $('pick-dist').value = '';
  cancelMode(); save(); updatePlanCoords(); renderAll();
});
$('pick-cancel').addEventListener('click', cancelMode);

// ---------- history (undo) ----------
const history = [], future = [];
const snapshot = () => JSON.stringify({ assets: project.assets, lops: project.lops, vectors: project.vectors, obstacles: project.obstacles, osmExcluded: project.osmExcluded, vectorCounter: project.vectorCounter });
function pushHistory() {
  history.push(snapshot()); future.length = 0;
  if (history.length > 50) history.shift();
}
function stepHistory(from, to) {
  if (guard()) return;
  const snap = from.pop();
  if (!snap) return;
  to.push(snapshot());
  Object.assign(project, JSON.parse(snap));
  if (!findItem(selected)) selected = null; // keep the selection when the shape still exists
  selectedVertex = null; save(); renderAll();
}
function undo() {
  if (mode?.points?.length) { mode.points.pop(); renderTemp(); return; }
  stepHistory(history, future);
}
const redo = () => { if (!mode) stepHistory(future, history); };
$('redo').addEventListener('click', redo);
$('undo').addEventListener('click', undo);

// ---------- tools ----------
const TOOLS = {
  'asset-tap': { kind: 'tap', title: 'Tap the building to protect', hint: 'Zoom in close enough to see the building, then tap inside it. Its outline comes from the map data; check it afterwards and drag its points if needed.' },
  'asset-draw': { kind: 'draw', what: 'asset', min: 3, closed: true, title: 'Draw the asset outline', hint: 'Tap each corner. Finish when the outline is complete.' },
  'asset-rect': { kind: 'draw', what: 'asset', min: 3, max: 3, rect: true, closed: true, title: 'Draw a rectangle', hint: 'Tap two corners along one side, then tap how deep it goes.' },
  'lop-draw': { kind: 'draw', what: 'lop', min: 2, title: 'Draw the line of protection', hint: 'Tap along the line where vehicles must be stopped.' },
  'lop-loop': { kind: 'draw', what: 'lop', min: 3, closed: true, title: 'Draw a closed line of protection', hint: 'Tap round the protected area. The loop closes itself when you finish.' },
  'obstacle-draw': { kind: 'draw', what: 'obstacle', min: 3, closed: true, title: 'Draw an obstacle', hint: 'Something a vehicle cannot pass through: a wall, an existing rated barrier, water.' },
  'measure': { kind: 'draw', what: 'measure', min: 2, title: 'Measure', hint: 'Tap points on the map. Tap back near the first point to measure an area.' },
  'vector-draw': { kind: 'draw', what: 'vector', min: 2, title: 'Draw an attack vector', hint: 'Start where the attack could begin and finish across the line of protection.' },
};
document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => startTool(b.dataset.tool, b)));
function startTool(name, button = document.querySelector(`[data-tool="${name}"]`)) {
  if (name !== 'measure' && guard()) return;
  const again = mode?.tool === name; cancelMode();
  if (again) return; // pressing the tool again puts it down
  selected = null; selectedVertex = null; renderAll();
  const t = TOOLS[name];
  mode = { ...t, tool: name, points: [] };
  document.body.classList.add('drawing');
  map.doubleClickZoom.disable();
  button?.classList.add('on');
  $('drawbar').hidden = false;
  $('db-title').textContent = t.title;
  $('db-hint').textContent = t.hint;
  $('db-undo').hidden = $('db-finish').hidden = t.kind === 'tap' || !!t.rect;
  $('db-finish').hidden ||= name === 'measure'; $('db-cancel').textContent = name === 'measure' ? 'Done' : 'Cancel';
  if (t.kind === 'tap' && !project.osm && !map.getLayer('mt-building')) loadOSM(map.getCenter());
  renderTemp();
}
function cancelMode() {
  mode = null;
  document.body.classList.remove('drawing');
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.remove('on'));
  map.doubleClickZoom.enable();
  $('pick-box').hidden = true;
  $('drawbar').hidden = true;
  setData('picks', EMPTY); setData('temp', EMPTY); setData('snap', EMPTY);
}
$('db-cancel').addEventListener('click', cancelMode);
$('db-finish').addEventListener('click', () => finishDraw());
$('db-undo').addEventListener('click', () => { if (mode?.points) { mode.points.pop(); renderTemp(); } });

// ---------- snapping ----------
const SNAP_PX = () => (matchMedia('(pointer: coarse)').matches ? 16 : 10);
const metresPerPixel = () => (40075016.686 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
function snapShapes(exclude) {
  const out = [];
  const add2 = (kind, id, pts, closed) => { if (!(exclude && exclude.kind === kind && exclude.id === id)) out.push({ pts, closed }); };
  project.assets.forEach((a) => add2('asset', a.id, a.points, true));
  project.lops.forEach((l) => add2('lop', l.id, l.points, !!l.closed));
  (project.obstacles || []).forEach((o) => add2('obstacle', o.id, o.points, true));
  for (const b of osmBuildings()) out.push({ pts: b.points, closed: true });
  return out;
}
// Returns {p, how} with p in local metres.
function snap(lngLat, exclude) {
  const p = toLocal(lngLat);
  if (!$('snap').checked) return { p, how: null };
  const tol = SNAP_PX() * metresPerPixel();
  let best = null;
  const shapes = snapShapes(exclude);
  if (mode?.points?.length) shapes.push({ pts: mode.points, closed: false });
  for (const s of shapes) for (const q of s.pts) { const d = dist(p, q); if (d < tol && (!best || d < best.d)) best = { p: q, d, how: 'point' }; }
  if (best) return best;
  for (const s of shapes) {
    if (s.pts.length < 2) continue;
    const r = nearestOnPolyline(p, s.pts, s.closed);
    if (r.d < tol * 0.8 && (!best || r.d < best.d)) best = { p: r.point, d: r.d, how: 'edge' };
  }
  return best || { p, how: null };
}
function showSnap(s) {
  setData('snap', s && s.how ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { how: s.how }, geometry: { type: 'Point', coordinates: toLL(s.p) } }] } : EMPTY);
}

// ---------- drawing ----------
function drawClick(e) {
  if (mode.done) { mode.points = []; mode.closed = mode.done = false; } // a finished area: start another
  const pts = mode.points;
  if (!pts.length) ensureFrame(e.lngLat); // never re-anchor mid-drawing: earlier points use the frame
  const s = snap(e.lngLat);
  if (pts.length) {
    const last = map.project(toLL(pts[pts.length - 1]));
    if (Math.hypot(last.x - e.point.x, last.y - e.point.y) < 4) return; // second click of a double-click
    // Tapping the first point closes a shape.
    const first = map.project(toLL(pts[0]));
    if (mode.what === 'measure' && pts.length >= 3 && Math.hypot(first.x - e.point.x, first.y - e.point.y) < SNAP_PX()) { mode.closed = mode.done = true; renderTemp(); return; }
    if (mode.closed && pts.length >= mode.min && Math.hypot(first.x - e.point.x, first.y - e.point.y) < SNAP_PX()) { finishDraw(); return; }
  }
  pts.push(s.p);
  if (mode.max && pts.length >= mode.max) { finishDraw(); return; }
  renderTemp();
}
function finishDraw() {
  if (!mode || mode.kind !== 'draw' || mode.what === 'measure') return;
  const { what, min } = mode;
  let points = mode.points;
  if (points.length < min) { $('db-hint').textContent = `Add at least ${min} points first, or cancel.`; return; }
  if (mode.rect) points = rectangleFrom(points[0], points[1], points[2]);
  pushHistory();
  if (what === 'asset') { const a = { id: uid('ast'), name: `Asset ${project.assets.length + 1}`, points }; project.assets.push(a); selected = { kind: 'asset', id: a.id }; }
  if (what === 'lop') { const l = { id: uid('lop'), name: `Line ${project.lops.length + 1}`, points, closed: !!mode.closed }; project.lops.push(l); selected = { kind: 'lop', id: l.id }; }
  if (what === 'obstacle') { project.obstacles = project.obstacles || []; const o = { id: uid('obs'), name: `Obstacle ${project.obstacles.length + 1}`, points }; project.obstacles.push(o); selected = { kind: 'obstacle', id: o.id }; }
  if (what === 'vector') {
    const v = newVector({ name: `V${project.vectorCounter++}`, source: 'drawn', status: 'drawn', points, vertexOptions: [] });
    project.vectors.push(v); selected = { kind: 'vector', id: v.id };
  }
  selectedVertex = null;
  cancelMode(); save(); renderAll(); revealDetail();
}
let mouseLL = null;
function renderTemp() {
  if (!mode || mode.kind !== 'draw') { setData('temp', EMPTY); if (mode?.kind === 'tap') $('db-measure').textContent = ''; return; }
  let pts = mode.points.slice();
  const cursor = mouseLL && !mode.done && !matchMedia('(pointer: coarse)').matches ? snap(mouseLL).p : null;
  if (cursor && !(pts.length && dist(cursor, pts[pts.length - 1]) < 0.05)) pts.push(cursor);
  if (mode.rect && pts.length === 3) pts = rectangleFrom(pts[0], pts[1], pts[2]);
  const coords = pts.map(toLL);
  const ring = mode.closed && coords.length > 2 ? [...coords, coords[0]] : coords;
  setData('temp', { type: 'FeatureCollection', features: [
    ...(ring.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ring } }] : []),
    ...mode.points.map((p) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: toLL(p) } })),
  ] });
  // Live measurements.
  const parts = [];
  if (pts.length >= 2) parts.push(`segment ${dist(pts[pts.length - 2], pts[pts.length - 1]).toFixed(1)} m`);
  if (pts.length >= 3 && mode.closed) parts.push(`area ${Math.round(area(pts)).toLocaleString()} m²`);
  if (pts.length >= 2) parts.push(`${mode.closed && pts.length > 2 ? 'perimeter' : 'length'} ${(mode.closed && pts.length > 2 ? perimeter(pts) : polylineLength(pts)).toFixed(1)} m`);
  $('db-measure').textContent = parts.join(' · ');
}

// ---------- tap a building ----------
// Where the outline comes from, in order: map data already loaded for the site; MapTiler's
// building tiles (quick, and they work wherever the basemap works); OpenStreetMap's Overpass
// service, asked for just the building at that point.
async function tapBuilding(lngLat) {
  ensureFrame(lngLat);
  const p = toLocal(lngLat);
  let outline = null, note = '';
  let osmId;
  if (project.osm && dist(p, project.osm.centre) < project.osm.radius - 50) {
    const b = osmBuildings(true).find((x) => !x.wall && !x.water && pointInPolygon(p, x.points));
    if (b) { outline = b.points; osmId = b.id; }
  }
  if (!outline) {
    const tile = tileBuildingAt(lngLat);
    if (tile?.pieces.length === 1) outline = tile.pieces[0];
    else {
      if (map.getZoom() < 15 && !tile) { $('db-hint').textContent = 'Zoom in closer to the building, then tap inside it.'; return; }
      $('db-hint').textContent = 'Looking up the building outline…';
      try {
        const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 12000);
        const found = await fetchBuildingAt({ lat: lngLat.lat, lng: lngLat.lng }, ctl.signal).finally(() => clearTimeout(timer));
        outline = found.map((b) => b.ll.map(toLocal)).find((ring) => pointInPolygon(p, ring)) || null;
      } catch (e) { note = e.name === 'AbortError' ? 'The map data service did not answer in time.' : e.message; }
      if (!outline && tile) {
        // The building is split across map tiles and the full outline could not be fetched: join the pieces.
        outline = convexHull(tile.pieces.flat());
        note = 'The outline was joined from map tiles and may be simplified: check it and drag its points if needed.';
      }
    }
  }
  if (!outline) {
    $('db-hint').textContent = note
      ? `Could not find the building outline (${note}). Try again, or use Draw outline or Rectangle instead.`
      : 'No building outline there. Zoom in and tap inside a building, or use Draw outline or Rectangle instead.';
    return;
  }
  pushHistory();
  const a = { id: uid('ast'), name: `Asset ${project.assets.length + 1}`, points: outline.map((q) => ({ x: q.x, y: q.y })), ...(osmId != null ? { osmId } : {}) };
  project.assets.push(a);
  selected = { kind: 'asset', id: a.id };
  cancelMode(); save(); renderAll(); revealDetail();
  if (note) $('osm-status').textContent = note;
  if ($('quick').checked && !project.lops.length) await findRoutes(); // adds the line, then searches
}
try { $('quick').checked = localStorage.getItem('vda-quick') !== '0'; } catch { /* ignore */ }
$('quick').addEventListener('change', (e) => { try { localStorage.setItem('vda-quick', e.target.checked ? '1' : '0'); } catch { /* ignore */ } });

// The tile building under a point: its outline pieces (more than one if the tiles split it).
function tileBuildingAt(lngLat) {
  if (!map.getLayer('mt-building') || map.getZoom() < 13) return null;
  const pt = map.project(lngLat), p = toLocal(lngLat);
  const ringsOf = (f) => (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [])
    .map((poly) => { const r = poly[0].map(([lng, lat]) => toLocal({ lng, lat })); if (r.length > 3 && dist(r[0], r[r.length - 1]) < 1e-6) r.pop(); return r; })
    .filter((r) => r.length >= 3);
  const hit = map.queryRenderedFeatures([[pt.x - 2, pt.y - 2], [pt.x + 2, pt.y + 2]], { layers: ['mt-building'] })
    .find((f) => ringsOf(f).some((r) => pointInPolygon(p, r)));
  if (!hit) return null;
  const mine = ringsOf(hit).find((r) => pointInPolygon(p, r));
  let pieces = [mine];
  if (hit.id != null) {
    // Other pieces of the same building in neighbouring tiles.
    const box = (r) => r.reduce((b, q) => [Math.min(b[0], q.x), Math.min(b[1], q.y), Math.max(b[2], q.x), Math.max(b[3], q.y)], [Infinity, Infinity, -Infinity, -Infinity]);
    const same = (r1, r2) => box(r1).every((v, i) => Math.abs(v - box(r2)[i]) < 0.5);
    for (const f of map.querySourceFeatures('mt-vec', { sourceLayer: 'building', filter: ['==', ['id'], hit.id] })) {
      for (const r of ringsOf(f)) if (!pieces.some((q) => same(q, r))) pieces.push(r);
    }
  }
  pieces = pieces.map((r) => simplify([...r, r[0]], 0.2).slice(0, -1)).filter((r) => r.length >= 3);
  return { pieces };
}

// ---------- OpenStreetMap buildings and roads ----------
const osmBuildings = (includeExcluded) => (project.osm?.buildings || []).filter((b) => includeExcluded || !(project.osmExcluded || []).includes(b.id));
let osmLoading = null, osmError = '';
async function loadOSM(centreLL, minRadius = 0) {
  if (osmLoading) return osmLoading;
  ensureFrame(centreLL);
  const radius = Math.round(Math.max(500, (+$('ag-radius').value || 440) + 100, minRadius));
  $('osm-status').textContent = 'Loading buildings and roads from OpenStreetMap…';
  osmLoading = fetchOSM({ lat: centreLL.lat, lng: centreLL.lng }, radius).then((d) => {
    project.osm = {
      centre: toLocal(centreLL), radius, at: new Date().toISOString(), v: 2, // v2: includes water
      buildings: [
        ...d.buildings.map((b) => ({ id: b.id, points: b.ll.map(toLocal) })),
        ...(d.walls || []).map((w) => ({ id: w.id, wall: w.kind, points: bufferLine(w.ll.map(toLocal), 0.3) })),
        ...(d.water || []).map((w) => ({ id: w.id, water: 'water', points: w.ll.map(toLocal) })),
        ...(d.waterways || []).map((w) => ({ id: w.id, water: w.kind, points: bufferLine(w.ll.map(toLocal), w.width / 2) })),
      ],
      roads: d.roads.map((r) => ({ id: r.id, kind: r.kind, points: r.ll.map(toLocal) })),
    };
    const nWater = (d.water || []).length + (d.waterways || []).length;
    $('osm-status').textContent = `${d.buildings.length} buildings, ${(d.walls || []).length} walls and barriers, ${nWater} lakes, ponds and watercourses, and ${d.roads.length} roads loaded within ${radius} m. Tap one to see it or mark it as not an obstacle.`;
    save(); renderAll();
    return true;
  }).catch((e) => { $('osm-status').textContent = `Could not load map data: ${e.message}`; osmError = e.message; return false; }).finally(() => { osmLoading = null; });
  return osmLoading;
}
$('osm-load').addEventListener('click', () => {
  const a = project.assets[0];
  loadOSM(a && frame ? (() => { const c = centroid(a.points), ll = toLL(c); return { lng: ll[0], lat: ll[1] }; })() : map.getCenter());
});

// ---------- line of protection around the asset ----------
$('lop-auto').addEventListener('click', () => {
  if (guard()) return;
  const a = findItem(selected?.kind === 'asset' ? selected : null) || project.assets[project.assets.length - 1];
  if (!a) { $('osm-status').textContent = 'Add an asset first: tap a building or draw one.'; return; }
  const d = parseFloat($('standoff').value);
  if (!(d > 0)) { $('osm-status').textContent = 'Enter a standoff above 0 m.'; return; }
  pushHistory();
  const l = makeStandoffLop(a, d);
  project.lops.push(l);
  selected = { kind: 'lop', id: l.id }; selectedVertex = null;
  save(); renderAll(); revealDetail();
});

// A closed line of protection at the standoff round an asset.
function makeStandoffLop(a, d) {
  // Smooth out tiny notches in mapped outlines first, so the standoff line has no kinks or loops.
  const ring = simplify([...a.points, a.points[0]], Math.min(0.5, d / 10)).slice(0, -1);
  return { id: uid('lop'), name: `Line ${project.lops.length + 1} (${d} m round ${a.name})`, points: simplify(offsetPolygon(ring.length >= 3 ? ring : a.points, d, 30, true), 0.05), closed: true, standoff: d, assetId: a.id };
}

// ---------- map interaction ----------
map.on('click', (e) => {
  if (drag?.moved) return;
  if (mode?.kind === 'draw') return drawClick(e);
  if (mode?.kind === 'tap') return tapBuilding(e.lngLat);
  if (mode?.kind === 'cap') return placeCap(e);
  if (mode?.kind === 'pick') return pickClick(e.lngLat);
  const box = [[e.point.x - 5, e.point.y - 5], [e.point.x + 5, e.point.y + 5]];
  const h = map.queryRenderedFeatures(box, { layers: ['handles'] })[0];
  if (h) { selectedVertex = h.properties.idx; renderAll(); return; }
  const f = map.queryRenderedFeatures(box, { layers: ['path', 'path-sugg', 'path-rej', 'raw', 'lop-line', 'asset-fill', 'obstacle-fill', 'osm-fill', 'lop-zone'] })[0];
  selected = f ? { kind: f.properties.kind, id: f.properties.id } : null;
  selectedVertex = null;
  renderAll();
  revealDetail();
});
map.on('dblclick', (e) => {
  if (mode?.kind === 'draw') { e.preventDefault(); finishDraw(); return; }
  const h = map.queryRenderedFeatures([[e.point.x - 5, e.point.y - 5], [e.point.x + 5, e.point.y + 5]], { layers: ['handles'] })[0];
  if (h) { e.preventDefault(); selectedVertex = h.properties.idx; deleteVertex(); }
});
function pointerMove(lngLat) {
  mouseLL = lngLat;
  if (!frame && mode?.kind === 'draw') ensureFrame(lngLat); // a new project has no map frame until first use
  if (mode?.kind === 'draw') { renderTemp(); showSnap(snap(lngLat)); }
  if (drag) {
    drag.moved = true;
    const item = findItem(drag);
    const s = snap(lngLat, drag);
    item.points[drag.idx] = s.p;
    showSnap(s);
    renderAll(true);
  }
}
map.on('mousemove', (e) => pointerMove(e.lngLat));
map.on('touchmove', (e) => { if (drag) { e.preventDefault(); pointerMove(e.lngLat); } });
for (const layer of ['handles', 'mids']) {
  map.on('mouseenter', layer, () => { if (!mode) map.getCanvas().style.cursor = 'move'; });
  map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; });
}
function beginDrag(e, layer) {
  if (mode || drag || project.locked) return;
  // A real point always wins over an "add point" dot drawn underneath or beside it.
  if (layer === 'mids' && map.queryRenderedFeatures(e.point, { layers: ['handles'] }).length) return;
  e.preventDefault();
  const p = e.features[0].properties;
  if (layer === 'mids') {
    const item = findItem({ kind: p.kind, id: p.id });
    pushHistory();
    item.points.splice(p.idx + 1, 0, toLocal(e.lngLat));
    drag = { kind: p.kind, id: p.id, idx: p.idx + 1, moved: true, pushed: true };
  } else drag = { kind: p.kind, id: p.id, idx: p.idx, moved: false };
  selectedVertex = drag.idx;
  map.dragPan.disable();
}
map.on('mousedown', 'handles', (e) => beginDrag(e, 'handles'));
map.on('mousedown', 'mids', (e) => beginDrag(e, 'mids'));
map.on('touchstart', 'handles', (e) => beginDrag(e, 'handles'));
map.on('touchstart', 'mids', (e) => beginDrag(e, 'mids'));
function endDrag() {
  if (!drag) return;
  map.dragPan.enable();
  const d = drag;
  setTimeout(() => { drag = null; }, 0);
  showSnap(null);
  if (d.moved) {
    if (!d.pushed) { // record the state from before the drag so undo puts the point back
      const item = findItem(d), now = item.points[d.idx];
      item.points[d.idx] = d.from || now; pushHistory(); item.points[d.idx] = now;
    }
    save(); renderAll();
  } else renderAll(); // a tap on a point selects it
}
map.on('mouseup', endDrag);
map.on('touchend', endDrag);
map.on('mousedown', 'handles', () => { if (drag && !drag.from) { const it = findItem(drag); drag.from = { ...it.points[drag.idx] }; } });
map.on('touchstart', 'handles', () => { if (drag && !drag.from) { const it = findItem(drag); drag.from = { ...it.points[drag.idx] }; } });

document.addEventListener('keydown', (e) => {
  const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); redo(); return; }
  if (mode?.kind === 'draw' && !typing) {
    if (e.key === 'Enter') { e.preventDefault(); finishDraw(); }
    if (e.key === 'Escape') cancelMode();
    if (e.key === 'Backspace') { e.preventDefault(); mode.points.pop(); renderTemp(); }
  } else if ((mode?.kind === 'pick' || mode?.kind === 'tap' || mode?.kind === 'cap') && e.key === 'Escape') cancelMode();
  else if (!mode && !typing && selected && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); if (selectedVertex != null) deleteVertex(); else deleteSelected(); }
  else if (!mode && selected && e.key === 'Escape') { selected = null; selectedVertex = null; renderAll(); }
  else if (!mode && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const k = e.key.toLowerCase(), v = selected?.kind === 'vector' ? findItem(selected) : null;
    if (k === 'f') fitSite();
    else if (k === 'm') startTool('measure');
    else if (v && (k === 'arrowleft' || k === 'arrowright')) { e.preventDefault(); stepVector(k === 'arrowright' ? 1 : -1); }
    else if (v && k === 'a' && v.source === 'generated' && v.status !== 'accepted') review(v, 'accepted');
    else if (v && k === 'r' && v.source === 'generated' && v.status !== 'rejected') { e.preventDefault(); $('d-reject')?.click(); }
  }
});

const MIN_POINTS = { asset: 3, obstacle: 3, lop: 2, vector: 2 };
const listOf = (kind) => (kind === 'vector' ? project.vectors : kind === 'lop' ? project.lops : kind === 'obstacle' ? (project.obstacles = project.obstacles || []) : kind === 'osm' ? osmBuildings(true) : project.assets);
const findItem = (ref) => ref && listOf(ref.kind).find((x) => String(x.id) === String(ref.id));
function deleteVertex() {
  if (guard()) return;
  const item = findItem(selected);
  if (!item || selectedVertex == null || selected.kind === 'osm') return;
  const min = (selected.kind === 'lop' && item.closed) ? 3 : MIN_POINTS[selected.kind];
  if (item.points.length <= min) { $('osm-status').textContent = `A ${selected.kind === 'lop' ? 'line' : selected.kind} needs at least ${min} points.`; return; }
  pushHistory();
  item.points.splice(selectedVertex, 1);
  selectedVertex = null; save(); renderAll();
}
function deleteSelected() {
  if (!selected || selected.kind === 'osm' || guard()) return;
  pushHistory();
  const list = listOf(selected.kind);
  const i = list.findIndex((x) => x.id === selected.id);
  if (i >= 0) list.splice(i, 1);
  if (selected.kind === 'lop') project.vectors.forEach((v) => { if (v.lopId === selected.id) v.lopId = null; });
  selected = null; selectedVertex = null; save(); renderAll();
}

// ---------- results ----------
const conv = (kph) => (project.settings.unit === 'MPH' ? kph / KPH_PER_MPH : kph);
const unitName = () => (project.settings.unit === 'MPH' ? 'mph' : 'km/h');
function compute(v) {
  const r = resolveVector(project, v);
  if (!project.lops.length) r.errors = ['Draw a line of protection for this vector to cross', ...r.errors];
  if (r.errors.length || !r.sections.length) return { ...r, speeds: null };
  const rows = buildRouteSpeeds(r.sections, startArg(v.start, v.entryKph));
  const speeds = Object.fromEntries(VEHICLES.map((c) => [c.id, rows[0].exitSpeeds.get(c.id).speed]));
  const worst = Math.max(...Object.values(speeds));
  return { ...r, speeds, worst, runUp: pathLength(r.crossing.points) };
}

function sampleArc(p) {
  const a0 = Math.atan2(p.from.y - p.centre.y, p.from.x - p.centre.x);
  const sweep = (p.side === 'LEFT' ? 1 : -1) * p.angle;
  const n = Math.max(4, Math.ceil(Math.abs(sweep) / (Math.PI / 36)));
  return Array.from({ length: n + 1 }, (_, k) => ({ x: p.centre.x + Math.cos(a0 + (sweep * k) / n) * p.radius, y: p.centre.y + Math.sin(a0 + (sweep * k) / n) * p.radius }));
}
function pathCoords(pieces) {
  const out = [];
  for (const p of pieces) {
    const pts = p.kind === 'line' ? [p.from, p.to] : sampleArc(p);
    for (const q of pts) out.push(toLL(q));
  }
  return out;
}

let tags = [], segTags = [], assetTags = [], secTags = [], capTags = [];
let sections = [];
let profile = null; // the selected route's shape and speeds, for the map colours and the chart
// A point well inside the polygon for its label: the point furthest from every edge (searched on
// a coarse grid, then refined), so L- and U-shaped buildings get a label in their widest part.
function labelPoint(poly) {
  const xs = poly.map((p) => p.x), ys = poly.map((p) => p.y);
  let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  let best = centroid(poly), bestD = pointInPolygon(best, poly) ? nearestOnPolyline(best, poly, true).d : -1;
  for (let round = 0; round < 3; round++) {
    const n = 12, dx = (x1 - x0) / n, dy = (y1 - y0) / n;
    for (let i = 0; i <= n; i++) for (let k = 0; k <= n; k++) {
      const q = { x: x0 + dx * i, y: y0 + dy * k };
      if (!pointInPolygon(q, poly)) continue;
      const d = nearestOnPolyline(q, poly, true).d;
      if (d > bestD) { bestD = d; best = q; }
    }
    x0 = best.x - dx; x1 = best.x + dx; y0 = best.y - dy; y1 = best.y + dy; // zoom in round the best
  }
  return best;
}
function renderAll(fast) {
  if (!map.getSource('path')) return;
  results = new Map(project.vectors.map((v) => [v.id, compute(v)]));
  if (selected?.kind === 'vector') map.keyboard.disable(); else map.keyboard.enable(); // arrow keys then step through the routes
  $('undo').disabled = !history.length; $('redo').disabled = !future.length;
  $('vec-clear-sugg').disabled = !project.vectors.some((v) => v.status === 'suggested');
  $('vec-clear-all').disabled = !project.vectors.length;
  sections = requiredProtection(project.lops, project.vectors.map((v) => ({ vector: v, result: results.get(v.id) })));
  const sel = (kind, id) => !!selected && selected.kind === kind && selected.id === id;
  const line = (coords, props) => ({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coords } });
  setData('asset', { type: 'FeatureCollection', features: frame ? project.assets.map((a) => ({ type: 'Feature', properties: { kind: 'asset', id: a.id, sel: sel('asset', a.id) }, geometry: { type: 'Polygon', coordinates: [[...a.points.map(toLL), toLL(a.points[0])]] } })) : [] });
  setData('lop', { type: 'FeatureCollection', features: frame ? project.lops.flatMap((l) => [
    line((l.closed ? [...l.points, l.points[0]] : l.points).map(toLL), { kind: 'lop', id: l.id, sel: sel('lop', l.id) }),
    ...(l.closed && l.points.length >= 3 ? [{ type: 'Feature', properties: { kind: 'lop', id: l.id, closed: true }, geometry: { type: 'Polygon', coordinates: [[...l.points.map(toLL), toLL(l.points[0])]] } }] : []),
  ]) : [] });
  const poly = (pts, props) => ({ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [[...pts.map(toLL), toLL(pts[0])]] } });
  setData('obstacle', { type: 'FeatureCollection', features: frame ? project.obstacles.map((o) => poly(o.points, { kind: 'obstacle', id: o.id, sel: sel('obstacle', o.id) })) : [] });
  const assetOsm = new Set(project.assets.map((a) => a.osmId).filter(Boolean));
  setData('osm', { type: 'FeatureCollection', features: frame ? osmBuildings(true).filter((b) => !assetOsm.has(b.id)).map((b) => poly(b.points, { kind: 'osm', id: b.id, sel: sel('osm', b.id), excluded: project.osmExcluded.includes(b.id), water: !!b.water })) : [] });
  $('obs-count').textContent = `${osmBuildings().length + project.obstacles.length} obstacles`;
  const raw = [], path = [];
  for (const v of project.vectors) {
    const r = results.get(v.id);
    raw.push(line(v.points.map(toLL), { kind: 'vector', id: v.id }));
    const status = v.status === 'suggested' || v.status === 'rejected' ? v.status : 'firm';
    if (r.speeds && r.pieces?.length) path.push(line(pathCoords(r.pieces), { kind: 'vector', id: v.id, sel: sel('vector', v.id), colour: bandColour(r.worst), status }));
  }
  setData('raw', { type: 'FeatureCollection', features: raw });
  setData('path', { type: 'FeatureCollection', features: path });
  // The selected route shows the speed building along it.
  const sv = selected?.kind === 'vector' ? results.get(selected.id) : null;
  profile = null;
  if (sv?.speeds && sv.pieces?.length) {
    const v = findItem(selected), route = routePoints(sv.pieces), rows = speedProfile(sv.sections, startArg(v.start, v.entryKph));
    profile = { route, rows, total: rows[rows.length - 1].at };
  }
  setData('speed', { type: 'FeatureCollection', features: profile ? colourRuns(profile.route, profile.rows, bandColour).map((q) => line(q.points.map(toLL), { colour: q.colour })) : [] });
  const item = findItem(selected);
  const coarse = matchMedia('(pointer: coarse)').matches;
  const editable = item && selected.kind !== 'osm';
  // Thin out handles that would sit on top of each other on screen; zoom in to reach the rest.
  const gapM = (coarse ? 28 : 16) * metresPerPixel();
  let lastShown = null;
  const shown = editable ? item.points.map((p, idx) => ({ p, idx })).filter(({ p, idx }) => {
    if (idx === selectedVertex || !lastShown || dist(p, lastShown) >= gapM) { lastShown = p; return true; }
    return false;
  }) : [];
  setData('handles', { type: 'FeatureCollection', features: shown.map(({ p, idx }) => ({ type: 'Feature', properties: { kind: selected.kind, id: item.id, idx, coarse, sel: idx === selectedVertex }, geometry: { type: 'Point', coordinates: toLL(p) } })) });
  const closedItem = editable && (selected.kind === 'asset' || selected.kind === 'obstacle' || (selected.kind === 'lop' && item.closed));
  const edges = editable ? item.points.map((p, i) => [p, item.points[i + 1] ?? (closedItem ? item.points[0] : null), i]).filter((e) => e[1]) : [];
  // Only offer "add point" dots on edges long enough on screen to tap without hitting a point.
  const minPx = coarse ? 56 : 32, mpp = metresPerPixel();
  setData('mids', { type: 'FeatureCollection', features: edges.filter(([a, b]) => dist(a, b) / mpp > minPx).map(([a, b, idx]) => ({ type: 'Feature', properties: { kind: selected.kind, id: item.id, idx, coarse }, geometry: { type: 'Point', coordinates: toLL({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }) } })) });
  // Edge lengths on the selected shape.
  segTags.forEach((t) => t.remove()); segTags = [];
  if (item && selected.kind !== 'vector') {
    const allEdges = item.points.map((p, i) => [p, item.points[i + 1] ?? (selected.kind !== 'lop' || item.closed ? item.points[0] : null)]).filter((e) => e[1]);
    if (allEdges.length <= 40) for (const [a, b] of allEdges) {
      const L = dist(a, b), mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (L < 2 || L / mpp < 70) continue; // only where the label fits on screen
      if (sections.some((x) => dist(midpointOf(x.points), mid) / mpp < 44)) continue; // a section's own label is here
      const el = document.createElement('div'); el.className = 'seg-tag'; el.textContent = `${L.toFixed(1)} m`;
      segTags.push(new maplibregl.Marker({ element: el }).setLngLat(toLL({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })).addTo(map));
    }
  }
  // Speed tags at each LoP crossing.
  tags.forEach((t) => t.remove()); tags = [];
  for (const v of project.vectors) {
    const r = results.get(v.id);
    if (!r.speeds || v.status === 'rejected') continue;
    // One label when a route is open, and none for suggestions otherwise: keeps the map readable.
    if (selected?.kind === 'vector' ? selected.id !== v.id : v.status === 'suggested') continue;
    const el = document.createElement('div');
    el.className = 'speed-tag'; el.style.setProperty('--c', bandColour(r.worst));
    el.textContent = `${v.name} · ${Math.round(conv(r.worst))}`;
    el.title = `${v.name}: up to ${Math.round(conv(r.worst))} ${unitName()} at the line of protection`;
    el.addEventListener('click', (ev) => { ev.stopPropagation(); selected = { kind: 'vector', id: v.id }; renderAll(); });
    tags.push(new maplibregl.Marker({ element: el, anchor: 'bottom', offset: [0, -13] }).setLngLat(toLL(r.crossing.point)).addTo(map));
  }
  // Required protection: each LoP section coloured by the impact speed it must resist.
  setData('req', { type: 'FeatureCollection', features: frame ? sections.filter((x) => x.worst != null).map((x) => line(x.points.map(toLL), { colour: bandColour(x.worst) })) : [] });
  secTags.forEach((t) => t.remove()); secTags = [];
  if (frame) for (const x of sections) {
    const el = document.createElement('div');
    el.className = 'sec-tag'; el.style.setProperty('--c', x.worst != null ? bandColour(x.worst) : '#888');
    el.textContent = x.worst != null ? `${x.label} · ${Math.round(conv(x.worst))}` : x.label;
    el.title = x.worst != null ? `Section ${x.label}: up to ${Math.round(conv(x.worst))} ${unitName()} (${x.governing.name})` : `Section ${x.label}: no accepted vector yet`;
    el.addEventListener('click', (ev) => { ev.stopPropagation(); if (mode) return; selected = { kind: 'lop', id: x.lopId }; selectedVertex = null; renderAll(); goTo('sec-req'); });
    secTags.push(new maplibregl.Marker({ element: el, offset: [0, 0] }).setLngLat(toLL(midpointOf(x.points))).addTo(map));
  }
  // Speed-limiting features on vectors.
  capTags.forEach((t) => t.remove()); capTags = [];
  if (frame) for (const v of project.vectors) {
    if (v.status === 'rejected') continue;
    for (const c of v.caps || []) {
      const el = document.createElement('div'); el.className = 'cap-tag';
      el.textContent = c.kph > 0 ? `${CAP_TYPES[c.type] || 'Limit'} ≤${Math.round(conv(c.kph))}` : 'STOP';
      capTags.push(new maplibregl.Marker({ element: el }).setLngLat(toLL(c.point)).addTo(map));
    }
  }
  // Asset name labels.
  assetTags.forEach((t) => t.remove()); assetTags = [];
  if (frame) for (const a of project.assets) {
    const el = document.createElement('div');
    el.className = `asset-tag${sel('asset', a.id) ? ' sel' : ''}`;
    el.textContent = a.name;
    el.title = `${a.name}: the asset being protected`;
    el.addEventListener('click', (ev) => { ev.stopPropagation(); if (mode) return; selected = { kind: 'asset', id: a.id }; selectedVertex = null; renderAll(); revealDetail(); });
    assetTags.push(new maplibregl.Marker({ element: el }).setLngLat(toLL(labelPoint(a.points))).addTo(map));
  }
  if (fast) { renderDetail(); return; }
  renderPlanFacts(); renderList(); renderDetail(); renderProject(); renderReq(); renderProducts(); renderChecklist(); renderLock();
}
function setData(id, data) { const s = map.getSource(id); if (s) s.setData(data); }

function renderList() {
  $('vec-count').textContent = project.vectors.length ? `${project.vectors.length}` : '';
  $('unit').value = project.settings.unit;
  const waiting = pendingVectors();
  $('review-bar').hidden = !waiting.length || project.locked;
  $('review-count').textContent = `${waiting.length} to review`;
  const row = (v) => {
    const r = results.get(v.id), sec = sectionOf(r);
    const val = r?.speeds ? `${Math.round(conv(r.worst))}` : '–';
    const badge = v.status === 'suggested' ? '<span class="badge sugg">to review</span>' : v.status === 'rejected' ? '<span class="badge rej">rejected</span>' : '';
    const sub = r?.speeds ? [sec ? `Section ${sec.label}` : '', `${Math.round(r.runUp)} m run-up`, `${Math.round(r.crossing.angle)}°`].filter(Boolean).join(' · ') : r?.errors?.[0] || '';
    return `<li class="${v.status === 'rejected' ? 'rejected' : ''}"><button data-vec="${v.id}" class="${selected?.kind === 'vector' && selected.id === v.id ? 'sel' : ''}"><span class="sw" style="background:${r?.speeds ? bandColour(r.worst) : '#777'}"></span><span><b>${esc(v.name)}</b>${badge}<small>${esc(sub)}</small></span><span class="v"><b>${val}</b> ${unitName()}</span></button></li>`;
  };
  $('vec-list').innerHTML = listed().map(row).join('') || '<li class="hint">No routes yet.</li>';
}
// The order routes are listed and stepped through: fastest first, rejected last.
const listed = () => { const last = (v) => (v.status === 'rejected' ? 1 : 0); return [...project.vectors].sort((a, b) => last(a) - last(b) || (results.get(b.id)?.worst || 0) - (results.get(a.id)?.worst || 0)); };
const pendingVectors = () => listed().filter((v) => v.status === 'suggested');
const sectionOf = (r) => (r?.crossing ? sections.find((x) => x.lopId === r.crossing.lopId && x.edges.includes(r.crossing.lopSegment)) : null);
function openVector(v) {
  selected = { kind: 'vector', id: v.id }; selectedVertex = null; renderAll();
  $('detail-box').scrollTop = 0;
  const site = project.lops.find((l) => l.id === results.get(v.id)?.crossing?.lopId);
  showPoints([...routeOf(v), ...(site?.points || [])], true);
}
function stepVector(by) {
  const all = listed(), i = all.findIndex((v) => v.id === selected?.id);
  if (all.length) openVector(all[(i + by + all.length) % all.length]);
}
// Accept or reject a suggestion, then open the next one waiting.
function review(v, status, reason = '') {
  if (guard()) return;
  const order = pendingVectors(), at = order.findIndex((x) => x.id === v.id);
  pushHistory(); v.status = status; v.statusReason = reason; save();
  const next = at >= 0 ? order[at + 1] || order[at - 1] : null;
  if (next) { openVector(next); return; }
  if (at >= 0) { selected = null; renderAll(); fitAll = true; fitSite(); showStep('results'); toast('All routes reviewed. This is what each section must stop.'); return; }
  renderAll();
}
$('review-go').addEventListener('click', () => { const v = pendingVectors()[0]; if (v) openVector(v); });
$('review-all').addEventListener('click', () => {
  if (guard()) return;
  const all = pendingVectors(); if (!all.length) return;
  pushHistory(); all.forEach((v) => { v.status = 'accepted'; v.statusReason = ''; });
  if (selected?.kind === 'vector') selected = null;
  save(); renderAll();
  $('vec-clear-status').textContent = `Accepted ${all.length} route${all.length === 1 ? '' : 's'}. Undo takes it back.`;
});
$('vec-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-vec]'), v = b && project.vectors.find((x) => x.id === b.dataset.vec);
  if (v) openVector(v);
});
// The details of what is selected float over the map (a sheet at the bottom on phones).
// If the card would cover the shape it describes, the map moves over.
function revealDetail() {
  const item = findItem(selected);
  if (!item || selected.kind === 'osm' || innerWidth <= 760) return;
  const m = $('map').getBoundingClientRect(), c = $('detail-box').getBoundingClientRect();
  const q = item.points.map((p) => map.project(toLL(p)));
  if (q.some((p) => p.x + m.left < c.right + 10 && p.y + m.top < c.bottom + 10)) showPoints(item.points, true);
}
$('detail-close').addEventListener('click', () => { selected = null; selectedVertex = null; renderAll(); });
initPanel({ layout: () => map.resize() });
$('unit').addEventListener('change', (e) => { project.settings.unit = e.target.value; save(); renderAll(); });

const openFolds = new Set(); // which parts of the vector card are open, kept from one route to the next
const REASONS = ['Existing barrier stops this', 'Not drivable', 'Too narrow', 'Same as another route'];
// Speed against distance for the selected route. Moving over it shows the place on the map.
function drawChart() {
  const el = $('d-chart'); if (!el || !profile) return;
  const W = 340, H = 104, L = 30, B = 18, top = Math.max(20, ...profile.rows.map((q) => conv(q.top))) * 1.08;
  const X = (at) => L + ((W - L - 4) * at) / (profile.total || 1), Y = (kph) => H - B - ((H - B - 6) * conv(kph)) / top;
  const step = [10, 20, 25, 50, 100].find((q) => top / q <= 4) || 100, ticks = []; for (let t = 0; t < top; t += step) ticks.push(t);
  const dstep = [10, 20, 50, 100, 200, 250, 500].find((q) => profile.total / q <= 5) || 1000, dt = []; for (let t = 0; t <= profile.total; t += dstep) dt.push(t);
  const raw = (kph) => Y(kph).toFixed(1);
  const others = VEHICLES.map((c) => `<polyline class="o" points="${profile.rows.map((q) => `${X(q.at).toFixed(1)},${raw(q.speeds[c.id])}`).join(' ')}"/>`).join('');
  const runs = []; for (let i = 1; i < profile.rows.length; i++) { const c = bandColour(profile.rows[i].top), a = profile.rows[i - 1], b = profile.rows[i], last = runs[runs.length - 1]; const pt = `${X(b.at).toFixed(1)},${raw(b.top)}`; if (last?.c === c) last.p.push(pt); else runs.push({ c, p: [`${X(a.at).toFixed(1)},${raw(a.top)}`, pt] }); }
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Speed along the route">${ticks.map((t) => `<line class="g" x1="${L}" x2="${W - 4}" y1="${H - B - ((H - B - 6) * t) / top}" y2="${H - B - ((H - B - 6) * t) / top}"/><text x="${L - 5}" y="${H - B - ((H - B - 6) * t) / top + 3}" text-anchor="end">${t}</text>`).join('')}${dt.map((t) => `<text x="${X(t)}" y="${H - 5}" text-anchor="middle">${t}${t === dt[dt.length - 1] ? ' m' : ''}</text>`).join('')}${others}${runs.map((q) => `<polyline class="t" stroke="${q.c}" points="${q.p.join(' ')}"/>`).join('')}<line class="c" y1="4" y2="${H - B}" hidden/></svg><p class="hint" id="d-read">Speed along the route in ${unitName()}: fastest vehicle in colour, the others in grey.</p>`;
  const svg = el.firstElementChild, cur = svg.querySelector('.c'), rest = $('d-read').textContent;
  svg.onpointermove = (e) => {
    const b = svg.getBoundingClientRect(), at = Math.min(profile.total, Math.max(0, (((e.clientX - b.left) * W) / b.width - L) / (W - L - 4) * profile.total));
    const q = profile.rows.reduce((m, x) => (Math.abs(x.at - at) < Math.abs(m.at - at) ? x : m));
    cur.removeAttribute('hidden'); cur.setAttribute('x1', X(at)); cur.setAttribute('x2', X(at));
    $('d-read').textContent = `${Math.round(at)} m along: ${Math.round(conv(q.top))} ${unitName()}, ${Math.round(profile.total - at)} m to the line`;
    setData('snap', { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: toLL(pointAt(profile.route, at)) } }] });
  };
  svg.onpointerleave = () => { cur.setAttribute('hidden', ''); $('d-read').textContent = rest; setData('snap', EMPTY); };
}

function renderDetail() {
  const box = $('vec-detail');
  const item = findItem(selected);
  if (!item) { box.innerHTML = ''; return; }
  if (selected.kind !== 'vector') { renderShapeDetail(box, item); lockDetail(box); return; }
  const v = item, r = results.get(v.id);
  const all = listed(), at = all.indexOf(v), sec = sectionOf(r);
  const fastest = r.speeds ? VEHICLES.reduce((m, c) => (r.speeds[c.id] > r.speeds[m.id] ? c : m)) : null;
  const fold = (id, title, body) => `<details data-fold="${id}"${openFolds.has(id) ? ' open' : ''}><summary>${title}</summary><div>${body}</div></details>`;
  let html = `<div class="vhead"><button id="d-prev" class="icon" title="Previous route (←)" aria-label="Previous route">‹</button><h3>${esc(v.name)}</h3><button id="d-next" class="icon" title="Next route (→)" aria-label="Next route">›</button><span class="hint">${at + 1} of ${all.length}</span></div>`;
  if (r.speeds) html += `<div class="vtop"><b style="--c:${bandColour(r.worst)}">${Math.round(conv(r.worst))}<small> ${unitName()}</small></b><span>${sec ? `at section ${sec.label}, ` : ''}${r.crossing.angle.toFixed(0)}° impact<br>${Math.round(r.runUp)} m run-up · ${esc(fastest.name.replace(/ \(.*/, ''))}</span></div>`;
  if (v.source === 'generated') {
    html += `<div class="review">${v.status === 'suggested' ? '' : `<p class="hint">${v.status === 'rejected' ? `<b>Rejected:</b> ${esc(v.statusReason || '')}` : '<b class="ok">Accepted</b>'}</p>`}
      <div class="btnrow">${v.status !== 'accepted' ? '<button id="d-accept" class="primary" title="Accept (A)">Accept</button>' : ''}${v.status !== 'rejected' ? '<button id="d-reject" title="Reject (R)">Reject…</button>' : ''}</div>
      <form id="d-reject-form" hidden><p class="hint">Why?</p><div class="btnrow">${REASONS.map((x) => `<button type="button" data-why="${x}">${x}</button>`).join('')}</div><div class="inline"><input id="d-reason" placeholder="Or type a reason" aria-label="Reason for rejecting"><button>Reject</button></div></form>
      <p class="hint">${esc(v.note || '')}</p></div>`;
  }
  html += r.errors.map((m) => `<p class="err">${esc(m)}</p>`).join('');
  html += (r.warnings || []).map((m) => `<p class="wrn">${esc(m)}</p>`).join('');
  if (r.speeds) {
    html += `<div id="d-chart"></div>
    <table><thead><tr><th>Vehicle</th><th>${unitName()}</th><th>kJ</th><th>Test speed</th></tr></thead><tbody>${VEHICLES.map((c) => {
      const s = r.speeds[c.id], ke = 0.5 * MASS_KG[c.id] * (s / 3.6) ** 2 / 1000, t = nextTestSpeed(s, c.id);
      return `<tr><td>${esc(c.name)}</td><td>${Math.round(conv(s))}</td><td>${Math.round(ke).toLocaleString()}</td><td>${t ? `${t} km/h` : `<span class="bad" title="No ISO 22343-1 test exists above ${MAX_TEST_SPEED_KPH[c.id]} km/h for this vehicle class">above ${MAX_TEST_SPEED_KPH[c.id]}</span>`}</td></tr>`;
    }).join('')}</tbody></table>`;
  }
  const startName = { STANDING: 'from rest', ENTRY: `at ${v.entryKph ? Math.round(conv(v.entryKph)) : 0} ${unitName()}`, ROLLING: 'already at top speed' }[v.start];
  html += fold('start', `Start <span class="pill">${startName}</span>`, `<label>How the vehicle passes the start point <select id="d-start">
      <option value="STANDING"${v.start === 'STANDING' ? ' selected' : ''}>Standing start (from rest)</option>
      <option value="ENTRY"${v.start === 'ENTRY' ? ' selected' : ''}>Entry speed (already moving)</option>
      <option value="ROLLING"${v.start === 'ROLLING' ? ' selected' : ''}>Rolling start (already at top speed)</option></select></label>
    ${v.start === 'ENTRY' ? `<div class="entry">Entry speed <input id="d-entry" type="number" min="0" step="any" value="${v.entryKph ? +conv(v.entryKph).toFixed(1) : ''}" aria-label="Entry speed"> ${unitName()}</div>` : ''}
    <p class="hint">${v.start === 'STANDING' ? 'Start the vector where a vehicle can be stationary: a parking bay, loading area, queue, stop line or gate.' : v.start === 'ROLLING' ? 'Assumes an unlimited run-up before the start point. Most conservative; better to extend the vector back to a real stopping place and use a standing start.' : 'Use the speed a vehicle can reach on the road leading to the start point.'}</p>`);
  const capsHtml = (v.caps || []).map((c, i) => `<div class="cap-row"><select data-cap-type="${i}" aria-label="Feature type">${Object.entries(CAP_TYPES).map(([k, t]) => `<option value="${k}"${c.type === k ? ' selected' : ''}>${t}</option>`).join('')}</select><input type="number" min="0" step="any" data-cap-kph="${i}" value="${+conv(c.kph).toFixed(1)}" aria-label="Speed limit at this point" ${c.type === 'stop' ? 'disabled' : ''}><button data-cap-del="${i}" title="Remove" aria-label="Remove">✕</button></div>`).join('');
  html += fold('caps', `Slow it down <span class="pill">${v.caps?.length || 'nothing added'}</span>`, `<div class="caps">${capsHtml || '<p class="hint">Add a gate, chicane, speed table or forced stop to see its effect.</p>'}</div>
    ${v.caps?.length ? `<p class="hint">Speeds in ${unitName()}. A forced stop restarts vehicles from rest; a limit caps the speed at that point and vehicles accelerate again after it.</p>` : ''}
    <button id="d-addcap">Add a gate, chicane or stop…</button>`);
  const bends = (r.vertices || []);
  if (bends.length) {
    html += fold('bends', `Bends <span class="pill">${bends.length}</span>`, bends.map((b) => {
      const opt = v.vertexOptions?.[b.point], deg = (b.theta * 180 / Math.PI).toFixed(0);
      const info = b.turnsRound ? 'turns round, so stops here' : b.straight ? `${b.side.toLowerCase()} ${deg}°, too gentle to slow a vehicle` : `${b.side.toLowerCase()} ${deg}°, r ${b.radius.toFixed(1)} m${b.mode === 'max' ? ' (largest that fits)' : b.clamped ? ' (reduced to fit)' : ''}`;
      return `<div class="bend"><span>Point ${b.point + 1}: ${info}</span><input type="number" min="0" step="any" data-bend="${b.point}" placeholder="Largest fit" aria-label="Fixed radius at point ${b.point + 1} in metres" value="${opt?.mode === 'fixed' ? +opt.radius.toFixed(1) : ''}"></div>`;
    }).join('') + '<p class="hint">Leave a radius blank for the largest that fits (worst case). Type a radius to fix it.</p>');
  }
  html += fold('more', 'Name, copy and delete', `<label>Name <input id="d-name" value="${esc(v.name)}" maxlength="40"></label>
    <div class="btnrow"><button id="d-copy">Copy results for report</button><button id="d-hovva" title="Copies this vector's sections starting at the asset, the order NPSA HOVVA uses">Copy for HOVVA</button><button id="d-calc">Open in route calculator</button><button id="d-del" class="quiet">Delete vector</button></div><p class="hint" id="d-calc-msg"></p>
    <p class="hint">Test speed is the lowest ISO 22343-1 impact test speed at or above the impact speed that exists for the class (trucks up to 80, flatbeds up to 96, cars and pick-ups up to 112 km/h).</p>`);
  const focusId = document.activeElement?.id || document.activeElement?.dataset?.bend;
  box.innerHTML = html;
  if (focusId) (document.getElementById(focusId) || box.querySelector(`[data-bend="${focusId}"]`))?.focus();
  $('d-name').onchange = (e) => { v.name = e.target.value.trim() || v.name; save(); renderAll(); };
  box.querySelectorAll('[data-fold]').forEach((d) => { d.ontoggle = () => { if (d.open) openFolds.add(d.dataset.fold); else openFolds.delete(d.dataset.fold); }; });
  $('d-prev').onclick = () => stepVector(-1); $('d-next').onclick = () => stepVector(1);
  $('d-prev').hidden = $('d-next').hidden = all.length < 2;
  drawChart();
  if ($('d-accept')) $('d-accept').onclick = () => review(v, 'accepted');
  box.querySelectorAll('[data-why]').forEach((q) => { q.onclick = () => review(v, 'rejected', q.dataset.why); });
  if ($('d-reject')) $('d-reject').onclick = () => { $('d-reject-form').hidden = !$('d-reject-form').hidden; };
  if ($('d-reject-form')) $('d-reject-form').onsubmit = (e) => {
    e.preventDefault();
    const why = $('d-reason').value.trim();
    if (!why) { $('d-reason').placeholder = 'A reason is needed to reject'; $('d-reason').focus(); return; }
    review(v, 'rejected', why);
  };
  $('d-start').onchange = (e) => { v.start = e.target.value; save(); renderAll(); };
  if ($('d-entry')) $('d-entry').onchange = (e) => { const x = parseFloat(e.target.value); v.entryKph = x > 0 ? (project.settings.unit === 'MPH' ? x * KPH_PER_MPH : x) : 0; save(); renderAll(); };
  $('d-addcap').onclick = () => startCapMode(v);
  box.querySelectorAll('[data-cap-type]').forEach((el) => { el.onchange = () => { if (guard()) return; pushHistory(); const c = v.caps[+el.dataset.capType]; c.type = el.value; if (c.type === 'stop') c.kph = 0; else if (!c.kph) c.kph = CAP_DEFAULT[c.type] || 20; save(); renderAll(); }; });
  box.querySelectorAll('[data-cap-kph]').forEach((el) => { el.onchange = () => { if (guard()) return; pushHistory(); const x = parseFloat(el.value); v.caps[+el.dataset.capKph].kph = x > 0 ? (project.settings.unit === 'MPH' ? x * KPH_PER_MPH : x) : 0; save(); renderAll(); }; });
  box.querySelectorAll('[data-cap-del]').forEach((el) => { el.onclick = () => { if (guard()) return; pushHistory(); v.caps.splice(+el.dataset.capDel, 1); save(); renderAll(); }; });
  $('d-hovva').onclick = async (e) => {
    if (!r.sections?.length || r.errors.length) { flash(e.target, false, '', 'Fix the problems above first'); return; }
    flash(e.target, await copyRich(hovvaTable(r.sections, `${project.title ? project.title + ' – ' : ''}${v.name}`)));
  };
  $('d-copy').onclick = async (e) => {
    if (!r.speeds) { flash(e.target, false, '', 'Nothing to copy yet'); return; }
    flash(e.target, await copyRich(vectorTable(v, r)));
  };
  box.querySelectorAll('[data-bend]').forEach((inp) => { inp.onchange = () => {
    const i = +inp.dataset.bend, val = parseFloat(inp.value);
    v.vertexOptions = v.vertexOptions || [];
    v.vertexOptions[i] = val > 0 ? { mode: 'fixed', radius: val } : { mode: 'max' };
    save(); renderAll();
  }; });
  $('d-del').onclick = deleteSelected;
  lockDetail(box);
  let armed = false;
  $('d-calc').onclick = () => {
    if (!r.speeds) { $('d-calc-msg').textContent = 'Fix the problems above first.'; return; }
    if (!armed) { armed = true; $('d-calc-msg').textContent = 'This replaces the route currently in the calculator. Click again to continue.'; $('d-calc').textContent = 'Replace and open'; return; }
    let n = 1;
    const sections = r.sections.map((s) => ({ id: n++, sType: s.sType, sLength: Math.round(s.sLength * 1000) / 1000, radius: s.sType === 'STRAIGHT' ? 150 : Math.round(s.radius * 1000) / 1000, ...(s.capAfter != null ? { capAfter: s.capAfter } : {}), description: [s.vertex != null ? `Bend at point ${s.vertex + 1}` : '', s.capAfter === 0 ? 'vehicle stops at the end of this section' : s.capAfter > 0 ? `slowed to ${Math.round(conv(s.capAfter))} ${unitName()} at the end of this section` : ''].filter(Boolean).join('; ') }));
    const prev = loadJSON(KEY_CALC) || {};
    saveJSON(KEY_CALC, { ...prev, sections, counter: n, start: v.start, entryKph: v.entryKph || 0, order: 'FROM_START', unit: project.settings.unit, title: `${project.title ? project.title + ' – ' : ''}${v.name}`.slice(0, 55) });
    location.href = 'index.html';
  };
}

// ---------- search ----------
// Matches show as you type. On a project marked above OFFICIAL nothing is sent until Enter.
let searchTimer, searchCtl, found = [], foundOn = -1;
const COORDS = /^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/;
function showFound() {
  $('search-list').hidden = !found.length;
  $('search-list').innerHTML = found.map((f, i) => `<li><button type="button" data-f="${i}" class="${i === foundOn ? 'on' : ''}">${esc(f.place_name || f.text || '')}</button></li>`).join('');
}
async function lookUp(q) {
  searchCtl?.abort(); const ctl = searchCtl = new AbortController();
  const c = map.getCenter(), near = map.getZoom() > 8 ? `&proximity=${c.lng.toFixed(2)},${c.lat.toFixed(2)}` : '';
  const res = await fetch(`https://api.maptiler.com/geocoding/${encodeURIComponent(q)}.json?key=${encodeURIComponent(mtKey)}&limit=5${near}`, { signal: ctl.signal });
  if (!res.ok) throw new Error(res.status === 403 ? 'The map key was refused.' : `The search failed (${res.status}).`);
  return (await res.json()).features || [];
}
function goToPlace(f) {
  clearTimeout(searchTimer); searchCtl?.abort(); found = []; foundOn = -1; showFound(); $('search').value = f.place_name || $('search').value; $('search').blur();
  if (f.bbox && f.bbox[0] !== f.bbox[2]) map.fitBounds([[f.bbox[0], f.bbox[1]], [f.bbox[2], f.bbox[3]]], { maxZoom: 18, duration: 900 }); else map.flyTo({ center: f.center, zoom: 18, duration: 900 });
}
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer); found = []; foundOn = -1; showFound();
  const q = $('search').value.trim();
  if (q.length < 3 || COORDS.test(q) || !mtKey || (project.marking && project.marking !== 'OFFICIAL')) return;
  searchTimer = setTimeout(() => lookUp(q).then((f) => { found = f; foundOn = -1; showFound(); }).catch(() => { /* Enter reports problems */ }), 250);
});
$('search').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { found = []; showFound(); $('search').blur(); }
  if (!found.length || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
  e.preventDefault(); foundOn = (foundOn + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length; showFound();
});
$('search-list').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (b) goToPlace(found[+b.dataset.f]); });
document.addEventListener('pointerdown', (e) => { if (!$('search-form').contains(e.target) && found.length) { found = []; showFound(); } });
$('search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('search').value.trim(); if (!q) return;
  const m = COORDS.exec(q);
  if (m) {
    if (Math.abs(+m[1]) > 90 || Math.abs(+m[2]) > 180) { toast('Those are not map coordinates. Type latitude first, e.g. 51.5072, -0.1276.'); return; }
    goToPlace({ center: [+m[2], +m[1]] }); return;
  }
  if (found.length) { goToPlace(found[Math.max(0, foundOn)]); return; }
  if (!mtKey) { toast('Address search needs a map key (Site step). Coordinates work without one, e.g. 51.5072, -0.1276.'); return; }
  clearTimeout(searchTimer);
  try { const f = await lookUp(q); if (f[0]) goToPlace(f[0]); else toast('Nothing found. Try a postcode, or a town as well as the street.'); } catch (err) { if (err.name !== 'AbortError') toast(err instanceof TypeError ? 'The search could not be reached. Check the connection.' : err.message); }
});

// ---------- moving the map to what matters ----------
// Leaves room for the search bar and the details card (a sheet below the map on phones).
function showPoints(pts, withCard) {
  if (!pts.length || !frame) return;
  const ll = pts.map(toLL), xs = ll.map((q) => q[0]), ys = ll.map((q) => q[1]);
  const box = $('map').getBoundingClientRect(), phone = innerWidth <= 760, top = $('topbar').getBoundingClientRect().bottom - box.top + 24;
  const card = withCard && !phone ? Math.min($('detail-box').offsetWidth + 40, box.width / 2) : 50;
  map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: { top, bottom: 50, left: phone ? 36 : card, right: phone ? 50 : 70 }, maxZoom: 19, duration: 600 });
}
const routeOf = (v) => results.get(v.id)?.crossing?.points || v.points;
let fitAll = false;
function fitSite() {
  const site = [...project.assets, ...project.lops].flatMap((q) => q.points), routes = project.vectors.filter((v) => v.status !== 'rejected').flatMap(routeOf);
  if (!site.length && !routes.length) {
    if (project.plan && frame) showPoints([[0, 0], [project.plan.w, 0], [project.plan.w, project.plan.h], [0, project.plan.h]].map(([u, v]) => planToLocal(project.plan.placement, { u, v })));
    else toast('Nothing to show yet. Find the site, then tap the building.');
    return;
  }
  fitAll = routes.length > 0 && (!site.length || !fitAll);
  showPoints(fitAll && site.length ? [...site, ...routes] : site.length ? site : routes, !!selected);
}
$('fit').addEventListener('click', fitSite);
$('basemap').addEventListener('click', (e) => { const k = e.target.dataset?.base; if (k) setBasemap(k); });
$('key-form').addEventListener('submit', (e) => {
  e.preventDefault();
  ownKey = $('key').value.trim(); $('key').value = '';
  try { if (ownKey) localStorage.setItem(KEY_MAPTILER, ownKey); else localStorage.removeItem(KEY_MAPTILER); } catch { /* ignore */ }
  mtKey = ownKey || SITE_KEY;
  renderKey(); setBasemap(project.basemap || 'streets');
});
function renderKey() {
  $('key-state').textContent = ownKey ? 'this browser' : SITE_KEY ? 'set for the site' : 'not set';
  $('key-hint').textContent = SITE_KEY
    ? 'A key is set for the whole site, so maps work on every device. Paste a different key here only to override it in this browser; save an empty box to go back to the site key.'
    : 'No site-wide key yet. Add MAPTILER_KEY in the Vercel project settings (Environment Variables) and redeploy to make maps work on every device, or paste a key here for this browser only. Without a key, streets come from OpenStreetMap and satellite and address search are off.';
}

// ---------- project ----------
function renderProject() {
  $('title').value = project.title || '';
  const custom = project.marking && !['OFFICIAL', 'OFFICIAL-SENSITIVE'].includes(project.marking);
  $('marking').value = !project.marking ? '' : custom ? 'CUSTOM' : project.marking;
  $('marking-custom').hidden = !custom && $('marking').value !== 'CUSTOM';
  if (custom) $('marking-custom').value = project.marking;
  $('egress-warn').hidden = !project.marking || project.marking === 'OFFICIAL';
  renderDetailsForm();
}
$('title').addEventListener('change', (e) => { if (guard()) return; project.title = e.target.value; save(); renderChecklist(); });
$('marking').addEventListener('change', (e) => {
  if (e.target.value === 'CUSTOM') { $('marking-custom').hidden = false; $('marking-custom').focus(); project.marking = $('marking-custom').value.trim() || null; }
  else project.marking = e.target.value || null;
  save(); renderProject(); renderChecklist();
});
$('marking-custom').addEventListener('change', (e) => { project.marking = e.target.value.trim() || null; save(); renderProject(); renderChecklist(); });
$('proj-save').addEventListener('click', async () => {
  const out = { ...project, planImage: null };
  if (project.plan) { const b = await getBlob(`plan:${project.id}`); if (b) out.planImage = await blobToDataURL(b); }
  const blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(project.title || 'vda-project').replace(/[^\w.-]+/g, '-')}.vda.json`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('proj-open').addEventListener('change', async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.vectors) || !Array.isArray(data.lops)) throw new Error('not a project');
    const img = data.planImage; delete data.planImage;
    project = { ...blankProject(), ...data };
    if (project.searchGround) $('ag-ground').value = project.searchGround;
    frame = project.anchor ? makeFrame(project.anchor) : null;
    if (planURL) { URL.revokeObjectURL(planURL); planURL = null; }
    if (img && project.plan) { const b = await dataURLToBlob(img); await putBlob(`plan:${project.id}`, b); planURL = URL.createObjectURL(b); } else project.plan = null;
    selected = null; selectedVertex = null; history.length = future.length = 0; save(); showPlan();
    if (project.view) map.jumpTo({ center: project.view.center, zoom: project.view.zoom });
    renderAll(); $('proj-status').textContent = `Opened ${file.name}.`;
  } catch { $('proj-status').textContent = 'That file is not a VDA project.'; }
});
let clearArmed = false;
$('proj-clear').addEventListener('click', async () => {
  if (!clearArmed) { clearArmed = true; $('proj-status').textContent = 'This deletes everything on the map. Download the project first if you want to keep it. Click "New project" again to continue.'; return; }
  clearArmed = false;
  await deleteBlob(`plan:${project.id}`);
  const view = project.view, basemap = project.basemap;
  project = { ...blankProject(), view, basemap }; $('ag-ground').value = 'roads'; frame = null; selected = null; selectedVertex = null; history.length = future.length = 0;
  if (planURL) { URL.revokeObjectURL(planURL); planURL = null; }
  save(); showPlan(); renderAll(); $('proj-status').textContent = 'Started a new project.';
});

// ---------- legend ----------
$('legend').innerHTML = `<div class="key"><span><i class="k-asset"></i>Asset</span><span><i class="k-lop"></i>Line of protection</span><span><i class="k-obs"></i>Obstacle</span></div>` + '<b>Worst-case impact speed <em class="short">(km/h)</em></b>' + TEST_SPEEDS_KPH.map((t, i) => `<span><i style="background:${BAND_COLOURS[i]}"></i><em class="full">≤ ${t} km/h</em><em class="short">${t}</em></span>`).join('') + `<span><i style="background:${BAND_COLOURS[7]}"></i><em class="full">&gt; 112 km/h</em><em class="short">&gt;112</em></span>`;

// ---------- copy for report ----------
const startText = (v) => (v.start === 'STANDING' ? 'standing start (from rest)' : v.start === 'ENTRY' ? (v.entryKph > 0 ? `entry speed ${Math.round(conv(v.entryKph))} ${unitName()}` : 'entry speed not set, so treated as a standing start') : 'rolling start (already at top speed)');
const titled = (t) => (project.title ? `${project.title} – ${t}` : t);
function vectorTable(v, r) {
  return reportTable({
    title: titled(`Vector ${v.name}: impact at the line of protection`), numericFrom: 1,
    headers: ['Vehicle', `Impact speed (${unitName()})`, 'Impact energy (kJ)', 'Next test speed (km/h)'],
    rows: VEHICLES.map((c) => { const sp = r.speeds[c.id]; return [c.name, Math.round(conv(sp)), Math.round(0.5 * MASS_KG[c.id] * (sp / 3.6) ** 2 / 1000), testSpeedText(sp, c.id)]; }),
    notes: [`Run-up ${r.runUp.toFixed(1)} m; impact angle ${r.crossing.angle.toFixed(0)}° (90° = head-on); ${startText(v)}.`, ...(project.marking ? [project.marking] : [])],
  });
}
$('copy-all').addEventListener('click', async (e) => {
  const ok = project.vectors.filter((v) => v.status !== 'suggested' && v.status !== 'rejected').map((v) => [v, results.get(v.id)]).filter(([, r]) => r?.speeds);
  if (!ok.length) { flash(e.target, false, '', 'No vectors with results yet'); return; }
  const t = reportTable({
    title: titled('Impact speeds at the line of protection'), numericFrom: 1,
    headers: ['Vector', 'Run-up (m)', 'Angle (°)', 'Start', 'Speed-limiting features', ...VEHICLES.map((c) => `${c.name} (${unitName()})`)],
    rows: ok.map(([v, r]) => [v.name, r.runUp.toFixed(0), r.crossing.angle.toFixed(0), v.start === 'ENTRY' ? `Entry ${Math.round(conv(v.entryKph || 0))}` : v.start === 'STANDING' ? 'Standing' : 'Rolling', capsText(v), ...VEHICLES.map((c) => Math.round(conv(r.speeds[c.id])))]),
    notes: ['Maximum achievable speeds on a flat, level, dry surface; worst-case bend radii unless fixed by the assessor.', ...(project.marking ? [project.marking] : [])],
  });
  flash(e.target, await copyRich(t));
});
$('version').textContent = `v${VERSION}`;
mountThemeToggle($('theme'));
const bgColour = () => (document.documentElement.dataset.theme === 'light' ? '#eef0f2' : '#0a0a0b');
const applyMapTheme = () => {
  if (map.getLayer('bg')) map.setPaintProperty('bg', 'background-color', bgColour());
  for (const l of ['asset-casing', 'path-casing']) if (map.getLayer(l)) map.setPaintProperty(l, 'line-color', casingColour());
};
document.addEventListener('themechange', applyMapTheme);
map.on('load', applyMapTheme);

// ---------- shape details ----------
function renderShapeDetail(box, item) {
  const k = selected.kind;
  const facts = [];
  let buttons = '';
  if (k === 'asset' || k === 'obstacle' || k === 'osm') {
    facts.push(['Area', `${Math.round(area(item.points)).toLocaleString()} m²`], ['Perimeter', `${perimeter(item.points).toFixed(1)} m`]);
  }
  if (k === 'asset' && project.lops.length) {
    const d = Math.min(...project.lops.map((l) => minDistance(item.points, true, l.points, !!l.closed)));
    facts.push(['Standoff to nearest line of protection', `${d.toFixed(1)} m`]);
  }
  if (k === 'lop') {
    facts.push(['Length', `${(item.closed ? perimeter(item.points) : polylineLength(item.points)).toFixed(1)} m${item.closed ? ' (closed loop)' : ''}`]);
    if (project.assets.length) {
      const d = Math.min(...project.assets.map((a) => minDistance(item.points, !!item.closed, a.points, true)));
      facts.push(['Nearest standoff to an asset', `${d.toFixed(1)} m`]);
    }
  }
  facts.push(['Points', item.points.length]);
  const title = k === 'osm' ? (item.wall ? `Wall or barrier (${esc(item.wall.replace('_', ' '))}, OpenStreetMap)` : item.water ? `${item.water === 'water' ? 'Lake or pond' : `Watercourse (${esc(item.water)})`} (OpenStreetMap)` : 'Building (OpenStreetMap)') : esc(item.name);
  if (k === 'lop' && item.standoff && project.assets.some((a) => a.id === item.assetId)) buttons += `<label class="inl">Standoff <input id="s-standoff" type="number" min="0.5" step="any" value="${item.standoff}"> m</label>`;
  if (k === 'asset') buttons += '<button id="s-lop">Line of protection round this asset</button>';
  if (k === 'lop') buttons += `<label class="chk"><input type="checkbox" id="s-closed"${item.closed ? ' checked' : ''}> Closed loop</label>`;
  if (k === 'osm') {
    const ex = project.osmExcluded.includes(item.id);
    buttons += `<button id="s-exclude">${ex ? 'Count it as an obstacle' : 'Not an obstacle'}</button>${item.wall || item.water ? '' : '<button id="s-asset">Make it the asset</button>'}`;
  }
  if (k !== 'osm' && selectedVertex != null) buttons += `<button id="s-delpt">Delete point ${selectedVertex + 1}</button>`;
  if (k !== 'osm') buttons += `<button id="s-del" class="quiet">Delete ${k === 'lop' ? 'line' : k}</button>`;
  box.innerHTML = `<h3>${title}</h3>
    ${k !== 'osm' ? `<label>Name <input id="s-name" value="${esc(item.name)}" maxlength="60"></label>` : `<p class="hint">${project.osmExcluded.includes(item.id) ? 'Marked as not an obstacle: vehicles may drive through it.' : 'Counts as an obstacle: vehicles cannot drive through it.'}</p>`}
    <dl class="facts">${facts.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl>
    ${k !== 'osm' ? '<p class="hint">Drag a point to move it, drag a small dot between points to add one, tap a point then Delete point to remove it.</p>' : ''}
    <div class="btnrow">${buttons}</div>`;
  if ($('s-name')) $('s-name').onchange = (e) => { pushHistory(); item.name = e.target.value.trim() || item.name; save(); renderAll(); };
  if ($('s-standoff')) $('s-standoff').onchange = (e) => {
    const d = parseFloat(e.target.value), a = project.assets.find((q) => q.id === item.assetId);
    if (!(d > 0)) { e.target.value = item.standoff; return; }
    pushHistory(); const l = makeStandoffLop(a, d);
    Object.assign(item, { points: l.points, standoff: d, name: item.name.replace(/\([\d.]+ m round /, `(${d} m round `) });
    selectedVertex = null; save(); renderAll();
  };
  if ($('s-lop')) $('s-lop').onclick = () => $('lop-auto').click();
  if ($('s-closed')) $('s-closed').onchange = (e) => { if (e.target.checked && item.points.length < 3) { e.target.checked = false; return; } pushHistory(); item.closed = e.target.checked; save(); renderAll(); };
  if ($('s-exclude')) $('s-exclude').onclick = () => { pushHistory(); const i = project.osmExcluded.indexOf(item.id); if (i >= 0) project.osmExcluded.splice(i, 1); else project.osmExcluded.push(item.id); save(); renderAll(); };
  if ($('s-asset')) $('s-asset').onclick = () => { pushHistory(); const a = { id: uid('ast'), name: `Asset ${project.assets.length + 1}`, points: item.points.map((q) => ({ ...q })), osmId: item.id }; project.assets.push(a); selected = { kind: 'asset', id: a.id }; save(); renderAll(); };
  if ($('s-delpt')) $('s-delpt').onclick = deleteVertex;
  if ($('s-del')) $('s-del').onclick = deleteSelected;
}

// ---------- find attack vectors ----------
$('ag-run').addEventListener('click', () => findRoutes());
async function findRoutes() {
  if (guard() || $('ag-run').disabled) return;
  let made = '';
  if (!project.lops.length) {
    // No line yet: put one at the standoff round each asset, as "Create around the asset" would.
    if (!project.assets.length) { $('ag-status').textContent = 'Tap the building to protect first.'; startTool('asset-tap'); return; }
    const d = parseFloat($('standoff').value) > 0 ? parseFloat($('standoff').value) : 10;
    pushHistory();
    for (const a of project.assets) project.lops.push(makeStandoffLop(a, d));
    made = `Added a line of protection ${d} m round ${project.assets.length === 1 ? project.assets[0].name : 'each asset'}. `;
    save(); renderAll();
  }
  const radius = Math.min(1000, Math.max(50, +$('ag-radius').value || 440));
  const keep = Math.min(50, Math.max(1, +$('ag-max').value || 10));
  const btn = $('ag-run'); btn.disabled = true;
  try {
    // Map data must cover every line of protection plus the study radius.
    const pts = project.lops.flatMap((l) => l.points);
    const c = { x: (Math.min(...pts.map((q) => q.x)) + Math.max(...pts.map((q) => q.x))) / 2, y: (Math.min(...pts.map((q) => q.y)) + Math.max(...pts.map((q) => q.y))) / 2 };
    const reach = Math.max(...pts.map((q) => dist(q, c))) + radius + 20;
    if (!project.osm || project.osm.v !== 2 || dist(c, project.osm.centre) + reach > project.osm.radius) {
      $('ag-status').textContent = `${made}Loading buildings and roads for the study area…`;
      const ll = toLL(c);
      $('ag-radius').dataset.reach = String(Math.round(reach));
      const ok = await loadOSM({ lng: ll[0], lat: ll[1] }, reach);
      if (!ok || !project.osm) {
        // Without buildings, water and roads every approach looks open: do not search blind.
        $('ag-status').textContent = `${made}Buildings and roads could not be loaded (${osmError || 'no answer from the map data service'}), so the search did not run: without them every approach would look clear. Press Find attack vectors again in a minute, or draw obstacles and vectors yourself.`;
        return;
      }
      if (dist(c, project.osm.centre) + reach > project.osm.radius) $('ag-status').textContent = `${made}Map data covers only part of the study area, so results near its edge may miss buildings.`;
    }
    $('ag-status').textContent = `${made}Searching…`;
    await new Promise((r) => setTimeout(r, 30));
    const t0 = performance.now();
    const res = await runSearch({
      lops: project.lops, assets: project.assets,
      obstacles: [...osmBuildings().map((b) => b.points), ...project.obstacles.map((o) => o.points)],
      roads: (project.osm?.roads || []).map((r) => r.points),
      radius, maxResults: keep, openGround: $('ag-ground').value === 'open',
    });
    pushHistory();
    project.searchGround = $('ag-ground').value;
    project.vectors = project.vectors.filter((v) => v.status !== 'suggested');
    let n = 0;
    for (const c of res.candidates) {
      n++;
      project.vectors.push(newVector({ name: `G${project.vectorCounter++}`, source: 'generated', status: 'suggested', start: c.start, points: c.points, vertexOptions: c.vertexOptions, note: c.note, kind: c.kind }));
    }
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    if (!n) { $('ag-status').textContent = `${made}No approaches found. ${project.searchGround === 'open' ? '' : (project.osm?.roads || []).length ? 'No road comes within 60 m of the line: try "Roads and open ground". ' : 'No roads were found near the site: try "Roads and open ground". '}`; selected = null; save(); renderAll(); return; }
    selected = null; save(); renderAll();
    const bare = sections.filter((x) => !x.pending && !x.governing).map((x) => x.label);
    showStep('vectors'); fitAll = false; fitSite();
    $('ag-status').textContent = `${made}${n} route${n === 1 ? '' : 's'} to review, the fastest of ${res.stats.samples.toLocaleString()} (${secs} s).${bare.length ? ` None found for section${bare.length === 1 ? '' : 's'} ${bare.join(', ')}.` : ''}`;
  } catch (e) {
    $('ag-status').textContent = `The search failed: ${e.message}`;
  } finally { btn.disabled = false; }
}

// ---------- clear the map ----------
// Removes everything drawn (assets, lines, obstacles, vectors) but keeps the project details, the
// site plan and the loaded map data, so people can try things out and start again. Needs a second
// press; Undo brings it all back.
let clearMapArmed = false;
$('map-clear').addEventListener('click', () => {
  if (guard()) return;
  cancelMode();
  const n = project.assets.length + project.lops.length + project.obstacles.length + project.vectors.length;
  if (!n) { $('osm-status').textContent = 'The map is already clear.'; return; }
  if (!clearMapArmed) {
    clearMapArmed = true;
    $('osm-status').textContent = `This removes ${[[project.assets.length, 'asset'], [project.lops.length, 'line of protection', 'lines of protection'], [project.obstacles.length, 'obstacle'], [project.vectors.length, 'vector']].filter(([k]) => k).map(([k, one, many]) => `${k} ${k === 1 ? one : many || one + 's'}`).join(', ')}. Press "Clear map" again to continue (Undo brings it back).`;
    setTimeout(() => { clearMapArmed = false; }, 8000);
    return;
  }
  clearMapArmed = false;
  pushHistory();
  Object.assign(project, { assets: [], lops: [], obstacles: [], vectors: [], vectorCounter: 1 });
  selected = null; selectedVertex = null;
  $('osm-status').textContent = 'Map cleared. Project details, the site plan and loaded map data are kept. Undo brings the drawing back; "New project" starts again from nothing.';
  save(); renderAll();
});

// ---------- clear vectors ----------
// Suggestions go straight away (Undo brings them back). Clearing accepted or drawn vectors as well
// needs a second press, since those are the assessor's work.
let clearVecArmed = false;
$('vec-clear-sugg').addEventListener('click', () => {
  if (guard()) return;
  const n = project.vectors.filter((v) => v.status === 'suggested').length;
  if (!n) return;
  pushHistory();
  project.vectors = project.vectors.filter((v) => v.status !== 'suggested');
  if (selected?.kind === 'vector' && !findItem(selected)) selected = null;
  $('vec-clear-status').textContent = `Cleared ${n} suggestion${n === 1 ? '' : 's'}. Accepted, rejected and drawn vectors are kept. Undo brings them back.`;
  save(); renderAll();
});
$('vec-clear-all').addEventListener('click', () => {
  if (guard()) return;
  const n = project.vectors.length;
  if (!n) return;
  const kept = project.vectors.filter((v) => v.status !== 'suggested').length;
  if (kept && !clearVecArmed) {
    clearVecArmed = true;
    $('vec-clear-status').textContent = `This also deletes ${kept} accepted, rejected or drawn vector${kept === 1 ? '' : 's'}. Press "Clear all vectors" again to continue.`;
    setTimeout(() => { clearVecArmed = false; }, 8000);
    return;
  }
  clearVecArmed = false;
  pushHistory();
  project.vectors = [];
  if (selected?.kind === 'vector') selected = null;
  $('vec-clear-status').textContent = `Cleared ${n} vector${n === 1 ? '' : 's'}. Undo brings them back.`;
  save(); renderAll();
});

// Run the search in a worker where possible, so the page stays responsive on slower devices.
function runSearch(params) {
  return new Promise((resolve, reject) => {
    let w;
    try { w = new Worker(new URL('./autogen-worker.js', import.meta.url), { type: 'module' }); } catch { resolve(generateVectors(params)); return; }
    const fallback = () => { w.terminate(); try { resolve(generateVectors(params)); } catch (e) { reject(e); } };
    w.onmessage = (e) => { w.terminate(); if (e.data.ok) resolve(e.data); else reject(new Error(e.data.error)); };
    w.onerror = (e) => { e.preventDefault(); fallback(); };
    w.postMessage(params);
  });
}

// Test hook: only with ?debug in the address, so automated checks can find points on screen.
if (new URLSearchParams(location.search).has('debug')) window.__vda = { map, project: () => project, toLL };

// ---------- speed-limiting features ----------
const CAP_TYPES = { stop: 'Forced stop', gate: 'Gate or barrier arm', chicane: 'Chicane', hump: 'Speed table or hump', other: 'Other limit' };
const CAP_DEFAULT = { gate: 5, chicane: 20, hump: 25, other: 20 };
function startCapMode(v) {
  if (guard()) return;
  cancelMode();
  mode = { kind: 'cap', vectorId: v.id };
  document.body.classList.add('drawing');
  $('drawbar').hidden = false;
  $('db-title').textContent = 'Tap the route where vehicles are slowed or stopped';
  $('db-hint').textContent = 'For example a gate, a chicane, a speed table or a point where vehicles must stop.';
  $('db-measure').textContent = '';
  $('db-undo').hidden = $('db-finish').hidden = true; $('db-cancel').textContent = 'Cancel';
}
function placeCap(e) {
  const v = project.vectors.find((x) => x.id === mode.vectorId), r = results.get(v?.id);
  if (!v || !r?.pieces) { cancelMode(); return; }
  // Snap the tap onto the route itself.
  const tap = toLocal(e.lngLat);
  const pts = r.pieces.flatMap((q) => (q.kind === 'line' ? [q.from, q.to] : sampleArc(q)));
  let best = null;
  for (let i = 0; i < pts.length - 1; i++) { const q = nearestOnPolyline(tap, [pts[i], pts[i + 1]]); if (!best || q.d < best.d) best = q; }
  if (!best || best.d / metresPerPixel() > 30) { $('db-hint').textContent = 'Tap on the route line itself.'; return; }
  pushHistory();
  v.caps = v.caps || [];
  v.caps.push({ id: uid('cap'), point: best.point, kph: 0, type: 'stop' });
  cancelMode(); save(); renderAll();
}

// ---------- locking (issued versions) ----------
function guard() {
  if (!project.locked) return false;
  const b = $('lock-banner'); b.hidden = false; b.classList.remove('pulse'); void b.offsetWidth; b.classList.add('pulse');
  return true;
}
function lockDetail(box) {
  if (!project.locked) return;
  box.querySelectorAll('input, select, textarea, button').forEach((el) => { if (!/^(d-copy|d-hovva|d-calc|d-prev|d-next)$/.test(el.id)) el.disabled = true; });
}
function renderLock() {
  document.body.classList.toggle('locked', !!project.locked);
  const last = project.issues[project.issues.length - 1];
  $('lock-banner').hidden = !project.locked;
  if (project.locked && last) $('lock-banner').textContent = `Issued as version ${last.n} on ${last.date}. It is locked; choose "Unlock to revise" under Project and report to make changes.`;
  $('issue').hidden = !!project.locked; $('unlock').hidden = !project.locked;
  $('issues').innerHTML = project.issues.length ? project.issues.map((x) => `<div>Version ${x.n} – ${esc(x.date)}${x.by ? ` – ${esc(x.by)}` : ''}${x.reopened ? ' (since revised)' : ''}</div>`).join('') : '<div>Not issued yet. Issuing locks the assessment and records the version on the report.</div>';
}
let issueArmed = false;
$('issue').addEventListener('click', () => {
  const open = checklistItems().filter((c) => c.state !== 'ok' && c.required);
  if (open.length && !issueArmed) { issueArmed = true; $('proj-status').textContent = `${open.length} checklist item${open.length === 1 ? ' is' : 's are'} not complete. Click "Issue this version" again to issue anyway.`; return; }
  issueArmed = false;
  pushHistory();
  project.issues.push({ n: project.issues.length + 1, date: new Date().toISOString().slice(0, 10), at: new Date().toISOString(), by: project.details.assessor || '' });
  project.locked = true;
  $('proj-status').textContent = `Issued as version ${project.issues.length}.`;
  save(); renderAll();
});
$('unlock').addEventListener('click', () => {
  project.locked = false;
  const last = project.issues[project.issues.length - 1]; if (last) last.reopened = true;
  $('proj-status').textContent = `Unlocked. Changes now form a draft of version ${project.issues.length + 1}.`;
  save(); renderAll();
});

// ---------- project details ----------
const DETAIL_FIELDS = { 'p-site': 'site', 'p-client': 'client', 'p-assessor': 'assessor', 'p-reviewer': 'reviewer', 'p-date': 'date', 'p-handling': 'handling', 'p-notes': 'notes' };
for (const [id, key] of Object.entries(DETAIL_FIELDS)) {
  $(id).addEventListener('change', (e) => { if (guard()) { renderDetailsForm(); return; } project.details[key] = e.target.value.trim(); save(); renderChecklist(); });
}
function renderDetailsForm() {
  for (const [id, key] of Object.entries(DETAIL_FIELDS)) if (document.activeElement !== $(id)) $(id).value = project.details[key] || '';
  for (const id of [...Object.keys(DETAIL_FIELDS), 'title', 'marking', 'marking-custom']) $(id).disabled = !!project.locked;
}

// ---------- required protection table ----------
function renderReq() {
  $('req-count').textContent = sections.length ? `${sections.length} section${sections.length === 1 ? '' : 's'}` : '';
  if (!sections.length) { $('req-table').innerHTML = '<p class="hint">Add a line of protection to see what each section of it must resist.</p>'; return; }
  const sel = selected?.kind === 'lop' ? selected.id : null;
  $('req-table').innerHTML = `<table><thead><tr><th>Section</th><th>Governing vector</th>${VEHICLES.map((v) => `<th title="${esc(v.name)}">${esc(v.name.split(' ')[0])}</th>`).join('')}</tr></thead><tbody>${sections.map((x) => `<tr data-sec="${x.label}" class="${x.lopId === sel ? 'sel' : ''}"><td><b>${x.label}</b> <small>${Math.round(x.length)} m</small></td><td>${x.governing ? `${esc(x.governing.name)} <small>${Math.round(x.governing.angle)}°</small>` : `<small>none yet</small>`}${x.pending ? ` <small class="bad" title="Suggestions crossing this section still need reviewing">${x.pending} to review</small>` : ''}</td>${VEHICLES.map((v) => `<td>${x.speeds[v.id] == null ? '–' : `${Math.round(conv(x.speeds[v.id]))}<br><small>${x.tests[v.id] ? `test ${x.tests[v.id]}` : `<span class="bad">above ${MAX_TEST_SPEED_KPH[v.id]}</span>`}</small>`}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <p class="hint">Impact speeds in ${unitName()}; "test" is the lowest standard impact test speed (km/h) at or above it. Angles are the governing vector's impact angle (90° = head-on).</p>`;
  $('req-table').querySelectorAll('tr[data-sec]').forEach((tr) => { tr.onclick = () => { const x = sections.find((q) => q.label === tr.dataset.sec); selected = { kind: 'lop', id: x.lopId }; selectedVertex = null; const ll = toLL(midpointOf(x.points)); map.easeTo({ center: ll }); renderAll(); }; });
}
$('copy-req').addEventListener('click', async (e) => {
  if (!sections.length) { flash(e.target, false, '', 'Nothing to copy yet'); return; }
  flash(e.target, await copyRich(reqTable()));
});
function reqTable() {
  return reportTable({
    title: `${project.title ? project.title + ' – ' : ''}Required protection by section`, numericFrom: 2,
    headers: ['Section', 'Line of protection', 'Length (m)', 'Governing vector', 'Impact angle (°)', ...VEHICLES.map((v) => `${v.name}: impact ${unitName()} (test km/h)`)],
    rows: sections.map((x) => [x.label, x.lopName, Math.round(x.length), x.governing ? x.governing.name : 'none', x.governing ? Math.round(x.governing.angle) : '', ...VEHICLES.map((v) => (x.speeds[v.id] == null ? '' : `${Math.round(conv(x.speeds[v.id]))} (${x.tests[v.id] ?? `above ${MAX_TEST_SPEED_KPH[v.id]}`})`))]),
    notes: ['Figures come from the fastest accepted or drawn vector crossing each section. Test speed is the lowest standard impact test speed at or above the impact speed.', ...(project.marking ? [project.marking] : [])],
  });
}
// ---------- tested products ----------
// What each section needs, for the vehicles the assessor says it must stop, and the products picked.
let catalogue = null, finderKey = null, redrawFinder = null;
const specStore = () => (project.spec ??= { threat: [], sections: {} });
const shortName = (v) => v.name.replace(/\s*\(.*/, '').replace(' axle', '-axle');
function setSection(key, change) { const all = specStore().sections; all[key] = { ...all[key], ...change }; save(); renderProducts(); }
const sectionSpec = (x) => { const n = sectionNeeds(x, project); return { label: x.label, length: x.length, ...n, type: n.own.type || '', picks: n.own.picks || [], locked: project.locked }; };
const picksOf = (s) => s.picks.map((id) => catalogue?.byId.get(id)).filter(Boolean).map((q) => judgeProduct(q, s.needs)).filter(Boolean);
function renderProducts() {
  const spec = specOf(project);
  $('threat').innerHTML = `<span>Must stop</span>${VEHICLES.map((v) => `<button type="button" data-v="${v.id}" aria-pressed="${spec.threat.includes(v.id)}" title="${esc(v.name)}">${esc(shortName(v))}</button>`).join('')}`;
  $('threat').querySelectorAll('button').forEach((b) => { b.disabled = project.locked; b.onclick = () => { const st = specStore(); st.threat = st.threat.includes(b.dataset.v) ? st.threat.filter((x) => x !== b.dataset.v) : [...st.threat, b.dataset.v]; save(); renderProducts(); }; });
  const rows = sections.filter((x) => x.governing);
  $('copy-spec').hidden = !rows.length || !spec.threat.length;
  $('prod-count').textContent = '';
  if (!rows.length) { $('prod-list').innerHTML = '<p class="hint">Products appear once a vector crosses the line.</p>'; return; }
  if (!spec.threat.length) { $('prod-list').innerHTML = '<p class="hint">Choose the vehicles the barrier must stop.</p>'; return; }
  if (!catalogue) { $('prod-list').innerHTML = '<p class="hint">Loading products…</p>'; loadCatalogue().then((c) => { catalogue = c; renderProducts(); }).catch((e) => { $('prod-list').innerHTML = `<p class="warn">${esc(e.message)}. Check your connection, then choose a vehicle again.</p>`; }); return; }
  let done = 0;
  $('prod-list').innerHTML = rows.map((x) => {
    const s = sectionSpec(x), found = s.tooFast.length ? [] : findProducts(catalogue, s.needs, { type: s.type }), same = found.filter((f) => f.level === 'same').length, picks = picksOf(s);
    if (picks.length) done++;
    return `<button type="button" class="prow" data-sec="${x.label}"><b>${x.label}</b><span>${s.needs.map((n) => esc(isoDesignation(n.classId, n.test))).join('<br>')}${s.tooFast.length ? `<span class="bad">${s.needs.length ? '<br>' : ''}${s.tooFast.map((t) => esc(`${ISO_CLASS[t.classId].name}: too fast for any test`)).join('<br>')}</span>` : ''}<small>${s.room == null ? 'room not known' : `${s.room.toFixed(1)} m to stop in`}</small>${picks.length ? `<em>${picks.map((p) => esc(p.product.name)).join(', ')}</em>` : ''}</span><span class="n">${s.tooFast.length ? '–' : same}<small>${same === 1 ? 'match' : 'matches'}</small></span></button>`;
  }).join('');
  $('prod-count').textContent = done ? `${done} of ${rows.length} chosen` : '';
  $('prod-list').querySelectorAll('.prow').forEach((b) => { b.onclick = () => openFinder(b.dataset.sec); });
}
function openFinder(label) {
  const find = () => sections.find((q) => q.label === label), x = find();
  if (!x || !catalogue) return;
  finderKey = sectionKey(x);
  const head = () => { const s = sectionSpec(find()); $('fd-title').textContent = `Section ${s.label} · ${Math.round(s.length)} m`; $('fd-need').textContent = needText(s.needs).join(' and ') || 'Too fast for any test'; $('fd-room').value = s.room == null ? '' : s.room.toFixed(1); $('fd-room').disabled = project.locked; $('fd-roomnote').textContent = s.own.room == null ? (s.room == null ? 'no asset drawn' : 'to the asset') : 'set by you'; };
  redrawFinder = mountFinder($('fd-body'), {
    cat: catalogue, get: () => sectionSpec(find()), set: (c) => setSection(finderKey, c),
    extra: project.locked || sections.filter((q) => q.governing).length < 2 ? [] : [{ text: 'Use for every section', run: (b) => {
      const from = sectionSpec(find()); let n = 0;
      for (const q of sections) { if (!q.governing) continue; const s = sectionSpec(q), ok = from.picks.filter((id) => { const p = catalogue.byId.get(id); return p && !s.tooFast.length && judgeProduct(p, s.needs); }); if (ok.length) { n++; setSection(sectionKey(q), { type: from.type, picks: ok }); } }
      flash(b, from.picks.length > 0, `Used on ${n}`, 'Tick a product first');
    } }],
  });
  $('fd-room').onchange = () => { const v = parseFloat($('fd-room').value); setSection(finderKey, { room: Number.isFinite(v) && v >= 0 ? v : null }); head(); redrawFinder(); };
  head(); $('finder').showModal();
}
$('fd-close').addEventListener('click', () => $('finder').close());
$('finder').addEventListener('click', (e) => { if (e.target === $('finder')) $('finder').close(); });
$('copy-spec').addEventListener('click', async (e) => {
  const paras = sections.filter((x) => x.governing).flatMap((x) => { const s = sectionSpec(x); return specText(s, picksOf(s)); });
  flash(e.target, await copySpec(paras));
});
const midpointOf = (pts) => {
  const total = polylineLength(pts); let run = 0;
  for (let i = 0; i < pts.length - 1; i++) { const L = dist(pts[i], pts[i + 1]); if (run + L >= total / 2) { const f = (total / 2 - run) / (L || 1); return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * f, y: pts[i].y + (pts[i + 1].y - pts[i].y) * f }; } run += L; }
  return pts[0];
};

// ---------- checklist ----------
function checklistItems() {
  const firm = project.vectors.filter((v) => v.status !== 'suggested' && v.status !== 'rejected' && results.get(v.id)?.speeds);
  const pending = project.vectors.filter((v) => v.status === 'suggested').length;
  const uncovered = sections.filter((x) => !x.governing).map((x) => x.label);
  const d = project.details, p = project.plan;
  const items = [
    { required: true, state: project.assets.length ? 'ok' : 'todo', text: project.assets.length ? `Asset: ${project.assets.map((a) => a.name).join(', ')}` : 'Add the asset (tap its building or draw it)', go: 'sec-draw' },
    { required: true, state: project.lops.length ? 'ok' : 'todo', text: project.lops.length ? `Line of protection: ${sections.length} section${sections.length === 1 ? '' : 's'}` : 'Add a line of protection', go: 'sec-draw' },
    { required: false, state: project.osm || project.obstacles.length ? 'ok' : 'todo', text: project.osm ? 'Buildings, walls and roads loaded' : project.obstacles.length ? 'Obstacles drawn' : 'Load buildings and roads, or draw obstacles', go: 'sec-draw' },
  ];
  if (p) items.push({ required: true, state: !p.scale ? 'todo' : !p.check ? 'warn' : Math.abs(p.check.errPct) > 2 ? 'warn' : 'ok', text: !p.scale ? 'Set the site plan\'s scale' : !p.check ? 'Check the plan scale with a second measurement' : `Plan scale checked (${p.check.errPct > 0 ? '+' : ''}${p.check.errPct.toFixed(1)} %)`, go: 'sec-plan' });
  items.push(
    { required: true, state: firm.length ? 'ok' : 'todo', text: firm.length ? `${firm.length} vector${firm.length === 1 ? '' : 's'} accepted or drawn` : 'Find attack vectors or draw them', go: 'sec-vectors' },
    { required: true, state: pending ? 'warn' : 'ok', text: pending ? `${pending} suggestion${pending === 1 ? '' : 's'} still to accept or reject` : 'All suggestions reviewed', go: 'sec-vectors' },
    { required: true, state: !sections.length ? 'todo' : uncovered.length ? 'warn' : 'ok', text: !sections.length ? 'Every section covered by a vector' : uncovered.length ? `No accepted vector crosses section${uncovered.length === 1 ? '' : 's'} ${uncovered.join(', ')}` : 'Every section of the line has a governing vector', go: 'sec-req' },
    { required: true, state: project.title && d.site && d.client && d.assessor ? 'ok' : 'todo', text: project.title && d.site && d.client && d.assessor ? 'Project details complete' : 'Fill in title, site, client and assessor', go: 'sec-project' },
    { required: true, state: project.marking ? 'ok' : 'todo', text: project.marking ? `Marking: ${project.marking}` : 'Choose a protective marking', go: 'sec-project' },
    { required: false, state: d.reviewer ? 'ok' : 'todo', text: d.reviewer ? `Reviewer: ${d.reviewer}` : 'Name a reviewer', go: 'sec-project' },
    { required: false, state: project.locked ? 'ok' : 'todo', text: project.locked ? `Issued as version ${project.issues.length}` : 'Issue the version when it is final', go: 'sec-project' },
  );
  return items;
}
function renderChecklist() {
  const items = checklistItems();
  const done = items.filter((c) => c.state === 'ok').length;
  $('ck-score').textContent = `${done} of ${items.length}`;
  $('check-items').innerHTML = items.map((c, i) => `<li class="${c.state === 'ok' ? 'ok' : c.state === 'warn' ? 'warn2' : 'todo'}"><span aria-hidden="true">${c.state === 'ok' ? '✓' : c.state === 'warn' ? '!' : '○'}</span><button data-go="${c.go}" data-i="${i}">${esc(c.text)}</button></li>`).join('');
  $('check-items').querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => goTo(b.dataset.go); });
  $('ck-fill').style.width = `${Math.round((100 * done) / items.length)}%`;
  // A dot on each step: green when its required items are done, amber when one needs attention.
  const states = {};
  for (const c of items) {
    const st = STEP_OF[c.go]; if (!st) continue;
    const now = c.state === 'warn' ? 'warn' : c.state === 'ok' ? 'ok' : c.required ? 'todo' : 'ok';
    const rank = { ok: 0, todo: 1, warn: 2 };
    if (!states[st] || rank[now] > rank[states[st]]) states[st] = now;
  }
  setStepStates(states);
}

const capsText = (v) => (v.caps || []).map((c) => (c.type === 'stop' ? 'forced stop' : `${(CAP_TYPES[c.type] || 'limit').toLowerCase()} ≤${Math.round(conv(c.kph))} ${unitName()}`)).join('; ');

// ---------- report ----------
// Frames the site, takes a clean snapshot of the map with labels drawn in, stores it, then opens
// the report page, which builds the report from the saved project.
$('report').addEventListener('click', async () => {
  if (!frame || (!project.assets.length && !project.lops.length)) { $('proj-status').textContent = 'Add an asset and a line of protection first.'; return; }
  const btn = $('report'); btn.disabled = true; $('proj-status').textContent = 'Preparing the map for the report…';
  try {
    const blob = await captureMap('all');
    if (blob) await putBlob(`report-map:${project.id}`, blob); else await deleteBlob(`report-map:${project.id}`);
    const site = await captureMap('site');
    if (site) await putBlob(`report-map-site:${project.id}`, site); else await deleteBlob(`report-map-site:${project.id}`);
    saveJSON(KEY_PROJECT, project);
    location.href = 'report.html';
  } catch (e) {
    $('proj-status').textContent = `Could not prepare the map image (${e.message}). Opening the report without it.`;
    saveJSON(KEY_PROJECT, project);
    setTimeout(() => { location.href = 'report.html'; }, 1200);
  } finally { btn.disabled = false; }
});
async function captureMap(focus) {
  const firm = project.vectors.filter((v) => v.status !== 'suggested' && v.status !== 'rejected');
  const sitePts = [...project.assets.flatMap((a) => a.points), ...project.lops.flatMap((l) => l.points)];
  // 'site' is a close-up of the asset and its lines of protection, with a 30 m margin.
  const pad = focus === 'site' && sitePts.length ? [{ x: Math.min(...sitePts.map((q) => q.x)) - 30, y: Math.min(...sitePts.map((q) => q.y)) - 30 }, { x: Math.max(...sitePts.map((q) => q.x)) + 30, y: Math.max(...sitePts.map((q) => q.y)) + 30 }] : [];
  const pts = focus === 'site' ? [...sitePts, ...pad] : [...sitePts, ...firm.flatMap((v) => results.get(v.id)?.crossing?.points || v.points)];
  if (!pts.length) return null;
  const lls = pts.map(toLL);
  const bounds = [[Math.min(...lls.map((p) => p[0])), Math.min(...lls.map((p) => p[1]))], [Math.max(...lls.map((p) => p[0])), Math.max(...lls.map((p) => p[1]))]];
  const prevSel = selected, prevView = { center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing() };
  selected = null; selectedVertex = null; renderAll();
  const hide = ['path-sugg', 'path-rej', 'path-arrow', 'raw', 'handles', 'mids', 'snap', 'temp-line', 'temp-pts', 'picks'];
  hide.forEach((l) => map.getLayer(l) && map.setLayoutProperty(l, 'visibility', 'none'));
  // Reports are printed: use the light map style and draw casings only for firm vectors.
  const casingFilter = map.getFilter('path-casing');
  map.setFilter('path-casing', ['==', ['get', 'status'], 'firm']);
  map.setPaintProperty('bg', 'background-color', '#f3f4f6');
  map.setPaintProperty('asset-casing', 'line-color', '#ffffff'); map.setPaintProperty('path-casing', 'line-color', '#ffffff');
  map.fitBounds(bounds, { padding: 70, duration: 0, maxZoom: 19, bearing: 0 });
  await Promise.race([new Promise((r) => map.once('idle', r)), new Promise((r) => setTimeout(r, 8000))]);
  const shot = await new Promise((resolve) => { map.once('render', () => { try { resolve(map.getCanvas().toDataURL('image/png')); } catch { resolve(null); } }); map.triggerRepaint(); });
  // Compose: map image plus labels, scale bar and north arrow (HTML labels are not in the canvas).
  const canvas = map.getCanvas(), W = canvas.width, H = canvas.height, k = W / canvas.clientWidth;
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const g = out.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
  if (shot) { const img = new Image(); await new Promise((r, j) => { img.onload = r; img.onerror = j; img.src = shot; }); g.drawImage(img, 0, 0); }
  const tag = (ll, text, colour, fg = '#111', fill = '#fff') => {
    const q = map.project(ll); g.font = `bold ${12 * k}px system-ui, sans-serif`;
    const w = g.measureText(text).width + 10 * k, h = 18 * k, x = q.x * k - w / 2, y = q.y * k - h / 2;
    g.fillStyle = fill; g.strokeStyle = colour; g.lineWidth = 2 * k; g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, 4 * k) : g.rect(x, y, w, h); g.fill(); g.stroke();
    g.fillStyle = fg; g.textBaseline = 'middle'; g.fillText(text, x + 5 * k, y + h / 2);
  };
  for (const a of project.assets) tag(toLL(labelPoint(a.points)), a.name, ASSET_COLOUR, '#fff', ASSET_COLOUR);
  for (const x of sections) tag(toLL(midpointOf(x.points)), x.worst != null ? `${x.label} · ${Math.round(conv(x.worst))}` : x.label, x.worst != null ? bandColour(x.worst) : '#888');
  for (const v of firm) { const r = results.get(v.id); if (r?.speeds) tag(toLL(r.crossing.points[0]), v.name, bandColour(r.worst)); }
  for (const v of firm) for (const c of v.caps || []) tag(toLL(c.point), c.type === 'stop' ? 'STOP' : `≤${Math.round(conv(c.kph))}`, '#fbbf24', '#fff', '#111827');
  // Scale bar (a round number of metres about a fifth of the width) and north arrow.
  const mpp = metresPerPixel() / k, target = (W / 5) * mpp, pow = 10 ** Math.floor(Math.log10(target));
  const len = [1, 2, 5, 10].map((m) => m * pow).filter((m) => m <= target).pop() || pow, px = len / mpp;
  g.fillStyle = '#fff'; g.fillRect(16 * k, H - 44 * k, px + 24 * k, 30 * k);
  g.fillStyle = '#111'; g.fillRect(28 * k, H - 24 * k, px, 4 * k);
  g.font = `${12 * k}px system-ui, sans-serif`; g.fillText(`${len} m`, 28 * k, H - 32 * k);
  const nx = W - 36 * k, ny = 22 * k;
  g.fillStyle = '#ffffffdd'; g.beginPath(); g.arc(nx, ny + 18 * k, 26 * k, 0, 2 * Math.PI); g.fill(); g.fillStyle = '#111';
  g.beginPath(); g.moveTo(nx, ny); g.lineTo(nx - 9 * k, ny + 26 * k); g.lineTo(nx, ny + 20 * k); g.lineTo(nx + 9 * k, ny + 26 * k); g.closePath(); g.fill();
  g.font = `bold ${12 * k}px system-ui, sans-serif`; g.fillText('N', nx - 4 * k, ny + 40 * k);
  hide.forEach((l) => map.getLayer(l) && map.setLayoutProperty(l, 'visibility', 'visible'));
  map.setFilter('path-casing', casingFilter); applyMapTheme();
  map.jumpTo(prevView); selected = prevSel; renderAll();
  return new Promise((r) => out.toBlob(r, 'image/png'));
}

// First render of the side panel, once everything above is defined.
renderKey(); renderProject(); renderLock();
