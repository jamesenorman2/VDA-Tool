// Tested products page: find products from a vehicle and speed, without a map assessment.
// Links in may carry ?v=SEVENTRIGID,CAR&s=SEVENTRIGID:55,CAR:80&room=6 (speeds in km/h).
import { VEHICLES, KPH_PER_MPH, nextTestSpeed } from './maths.js';
import { VERSION } from './version.js';
import { mountThemeToggle } from './theme.js';
import { loadCatalogue } from './products.js';
import { mountFinder } from './finder.js';
import { loadJSON, saveJSON } from './store.js';

const $ = (id) => document.getElementById(id);
const KEY = 'vda-products-v1';
$('version').textContent = `v${VERSION}`; mountThemeToggle($('theme'));
const st = { v: [], s: {}, room: null, type: '', picks: [], unit: 'KPH', ...loadJSON(KEY) };
const q = new URLSearchParams(location.search);
if (q.has('s')) {
  st.s = Object.fromEntries(q.get('s').split(',').map((x) => x.split(':')).filter(([id, k]) => VEHICLES.some((v) => v.id === id) && +k > 0).map(([id, k]) => [id, +k]));
  st.unit = q.get('u') === 'MPH' ? 'MPH' : 'KPH'; st.picks = [];
  if (!st.v.some((id) => st.s[id])) st.v = [];
}
const conv = (k) => (st.unit === 'MPH' ? k / KPH_PER_MPH : k), back = (x) => (st.unit === 'MPH' ? x * KPH_PER_MPH : x);
let redraw = () => {};
const keep = () => { saveJSON(KEY, st); redraw(); };
const name = (v) => v.name.replace(/\s*\(.*/, '').replace(' axle', '-axle');

function draw() {
  $('threat').innerHTML = `<span>Must stop</span>${VEHICLES.map((v) => `<button type="button" data-v="${v.id}" aria-pressed="${st.v.includes(v.id)}">${name(v)}</button>`).join('')}`;
  $('threat').querySelectorAll('button').forEach((b) => { b.onclick = () => { const id = b.dataset.v; st.v = st.v.includes(id) ? st.v.filter((x) => x !== id) : [...st.v, id]; draw(); keep(); document.querySelector(`#s-${id}`)?.focus(); }; });
  const unit = st.unit === 'MPH' ? 'mph' : 'km/h';
  $('speeds').innerHTML = VEHICLES.filter((v) => st.v.includes(v.id)).map((v) => `<label>${name(v)} at <span><input id="s-${v.id}" data-v="${v.id}" type="number" min="1" step="any" inputmode="decimal" value="${st.s[v.id] ? +conv(st.s[v.id]).toFixed(0) : ''}"> ${unit}</span></label>`).join('')
    + (st.v.length ? `<label>Room to stop <span><input id="room" type="number" min="0" step="0.1" inputmode="decimal" value="${st.room ?? ''}"> m</span></label>` : '');
  $('speeds').querySelectorAll('input[data-v]').forEach((i) => { i.oninput = () => { const x = parseFloat(i.value); if (x > 0) st.s[i.dataset.v] = back(x); else delete st.s[i.dataset.v]; keep(); }; });
  if ($('room')) $('room').oninput = () => { const x = parseFloat($('room').value); st.room = x >= 0 ? x : null; keep(); };
}
function current() {
  const needs = [], tooFast = [];
  for (const id of st.v) if (st.s[id]) { const test = nextTestSpeed(st.s[id], id); (test ? needs : tooFast).push({ classId: id, test, room: st.room }); }
  return { label: null, needs, tooFast, room: st.room, type: st.type, picks: st.picks, locked: false };
}
draw();
loadCatalogue().then((cat) => { redraw = mountFinder($('finder-body'), { cat, get: current, set: (c) => { Object.assign(st, c); saveJSON(KEY, st); } }); })
  .catch((e) => { $('finder-body').innerHTML = `<p class="warn"></p>`; $('finder-body').firstChild.textContent = `${e.message}. Check your connection and reload the page.`; });
