import { VEHICLES, KPH_PER_MPH, MAX_RADIUS, buildRouteSpeeds, chartSeries, validateSection, startArg } from './maths.js';
import { VERSION } from './version.js';
import { mountThemeToggle } from './theme.js';
import { reportTable, copyRich, svgToPng, copyImage, flash, hovvaTable, sourceLine } from './copy.js';
import { buildSketch } from './sketch.js';
import { parseQuickEntry } from './quickentry.js';
import { readRouteHash, routeHash } from './routelink.js';

const KEY = 'vda-tool-state-v1';
const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// state.sections is always stored nearest-asset first (index 0). `order` only changes how it is
// displayed, numbered and extended: FROM_START shows the start of the route first, asset last.
let state = { sections: [], counter: 1, start: 'ROLLING', unit: 'KPH', order: 'FROM_START', title: '' };
try { Object.assign(state, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { /* ignore */ }
// Opened from a link that carries a route (a saved note): show that route, and keep the one that was here to put back.
let before = null;
function openRoute() {
  const linked = readRouteHash(location.hash);
  if (!linked) return false;
  const had = JSON.stringify(state);
  const same = state.sections.length && routeHash(state) === routeHash(linked);
  history.replaceState(null, '', location.pathname + location.search);
  if (same) return false;
  before = state.sections.some((s) => s.sLength > 0) ? had : null;
  let id = 1;
  state = { ...state, ...linked, sections: linked.sections.map((s) => ({ id: id++, radius: MAX_RADIUS, ...s })), counter: id };
  return true;
}
const opened = openRoute();
state.order = 'FROM_START'; // entry order is always start of route → asset
if (!['ROLLING', 'STANDING', 'ENTRY'].includes(state.start)) state.start = 'ROLLING';
const START = () => startArg(state.start, state.entryKph);
const START_TEXT = () => (state.start === 'STANDING' ? 'standing start (from rest)'
  : state.start === 'ENTRY' ? (state.entryKph > 0 ? `entry speed ${Math.round(conv(state.entryKph))} ${unitName()}` : 'entry speed not set, so treated as a standing start') : 'rolling start (already at top speed)');
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ignore */ } };

const newSection = (o = {}) => ({ id: state.counter++, sType: 'STRAIGHT', sLength: 0, radius: MAX_RADIUS, description: '', ...o });
if (!state.sections.length) state.sections.push(newSection());

const fromStart = () => state.order === 'FROM_START';
const n = () => state.sections.length;
const vis = (k) => (fromStart() ? n() - 1 - k : k); // visual position <-> array index (self-inverse)
const secNo = (i) => (fromStart() ? n() - i : i + 1); // section number in entry order
const lastIndex = () => (fromStart() ? 0 : n() - 1); // where a newly added row lands (visual bottom)
const blank = (x) => x == null || Number.isNaN(x) || x === 0; // not filled in yet: asked for, but not an error
const addSection = (o) => { const s = newSection(o); if (fromStart()) state.sections.unshift(s); else state.sections.push(s); return lastIndex(); };
const isBlank = () => n() === 1 && state.sections[0].sType === 'STRAIGHT' && !state.sections[0].sLength && !state.sections[0].description;

const isCurve = (s) => s.sType !== 'STRAIGHT';
const conv = (kph) => (state.unit === 'MPH' ? kph / KPH_PER_MPH : kph);
const unitName = () => (state.unit === 'MPH' ? 'mph' : 'km/h');
const fmtDist = (d) => (Math.round(d * 10) / 10).toString();
const TYPE_NAME = { STRAIGHT: 'Straight', CURVE_LEFT: 'Left bend', CURVE_RIGHT: 'Right bend' };

let active = -1;
const describe = (s, i) => `Section ${secNo(i)}: ${s.description ? s.description + ' – ' : ''}${TYPE_NAME[s.sType].toLowerCase()}, ${s.sLength} m${isCurve(s) ? `, radius ${s.radius} m` : ''}`;
function setActive(i) {
  active = i;
  document.querySelectorAll('#rows .row').forEach((r) => r.classList.toggle('active', +r.dataset.i === i));
  document.querySelectorAll('#sketch g[data-i] .seg').forEach((p) => p.classList.toggle('active', +p.parentNode.dataset.i === i));
  $('caption').textContent = i >= 0 && state.sections[i] ? describe(state.sections[i], i) : ' ';
}
$('rows').addEventListener('focusin', (e) => { const r = e.target.closest('.row'); if (r) setActive(+r.dataset.i); });
$('rows').addEventListener('mouseover', (e) => { const r = e.target.closest('.row'); if (r && +r.dataset.i !== active) setActive(+r.dataset.i); });

// ---------- data entry ----------
function renderRows(focus) {
  $('m-top').textContent = fromStart() ? '▼ Start of approach route' : '▼ End of approach route (at asset)';
  $('m-bottom').textContent = fromStart() ? '▲ End of approach route (at asset)' : '▲ Start of approach route';
  let html = '';
  for (let k = 0; k < n(); k++) {
    const i = vis(k), s = state.sections[i], box = (f, name, unit, v) => `<label class="f"><span>${name}</span><input data-f="${f}" type="number" min="0" step="any" inputmode="decimal"${f === 'radius' ? ` max="${MAX_RADIUS}"` : ''} value="${blank(v) ? '' : v}"><i>${unit}</i></label>`;
    html += `
    <div class="row" data-i="${i}">
      <span class="num">${secNo(i)}</span>
      <select data-f="sType" aria-label="Section ${secNo(i)} type">
        <option value="STRAIGHT"${s.sType === 'STRAIGHT' ? ' selected' : ''}>Straight</option>
        <option value="CURVE_LEFT"${s.sType === 'CURVE_LEFT' ? ' selected' : ''}>Left bend</option>
        <option value="CURVE_RIGHT"${s.sType === 'CURVE_RIGHT' ? ' selected' : ''}>Right bend</option></select>
      <span class="fs">${isCurve(s) ? box('radius', 'Radius', 'm', s.radius) + box('turn', 'Turn', '°', turnOf(s)) : ''}${box('sLength', isCurve(s) ? 'Length round it' : 'Length', 'm', s.sLength)}</span>
      <input data-f="description" placeholder="Name (optional)" aria-label="Section ${secNo(i)} name" value="${esc(s.description)}">
      <span class="btns">
        <button data-a="up" title="Move up" aria-label="Move up"${k ? '' : ' disabled'}>↑</button><button data-a="down" title="Move down" aria-label="Move down"${k < n() - 1 ? '' : ' disabled'}>↓</button>
        <button data-a="del" title="Remove" aria-label="Remove">✕</button></span>
     <div class="err" hidden></div>
    </div>`;
  }
  $('rows').innerHTML = html;
  state.sections.forEach((_, i) => showErrors(i));
  if (focus) $('rows').querySelector(`.row[data-i="${focus.i}"] [data-f="${focus.f}"]`)?.focus();
  setActive(active < n() ? active : -1);
}

// The angle a bend turns through. Length, radius and turn go together: length = radius x turn (in radians).
const turnOf = (s) => s.turn ?? (blank(s.radius) || blank(s.sLength) ? null : Math.round((s.sLength / s.radius) * 1800 / Math.PI) / 10);
// Typing the turn works out the length; typing the length works out the turn.
function fitBend(i, f) {
  const s = state.sections[i];
  if (!isCurve(s) || f === 'description') return;
  if (f === 'sLength') delete s.turn;
  if (s.turn > 0 && s.radius > 0) s.sLength = Math.round(s.radius * s.turn * Math.PI / 1.8) / 100;
  for (const [k, v] of [['sLength', s.sLength], ['turn', turnOf(s)]]) if (k !== f) $('rows').querySelector(`.row[data-i="${i}"] [data-f="${k}"]`).value = blank(v) ? '' : v;
}

function showErrors(i) {
  const row = $('rows').querySelector(`.row[data-i="${i}"]`);
  if (!row) return;
  const s = state.sections[i], errs = validateSection(s);
  for (const f in errs) if (blank(s[f])) delete errs[f];
  row.querySelectorAll('input').forEach((inp) => inp.classList.toggle('invalid', !!errs[inp.dataset.f]));
  const e = row.querySelector('.err');
  e.textContent = Object.values(errs).join('. ');
  e.hidden = !e.textContent;
}

function move(i, dir) { // dir is visual: -1 = up the list
  const j = vis(vis(i) + dir);
  if (vis(i) + dir < 0 || vis(i) + dir >= n()) return -1;
  [state.sections[i], state.sections[j]] = [state.sections[j], state.sections[i]];
  return j;
}
function remove(i) {
  state.sections.splice(i, 1);
  if (!n()) state.sections.push(newSection());
}

$('rows').addEventListener('input', (e) => {
  const f = e.target.dataset.f;
  if (!f || f === 'sType') return;
  const i = +e.target.closest('.row').dataset.i;
  state.sections[i][f] = f === 'description' ? e.target.value : e.target.value === '' ? null : +e.target.value;
  fitBend(i, f); showErrors(i); update();
});
$('rows').addEventListener('change', (e) => {
  if (e.target.dataset.f !== 'sType') return;
  const i = +e.target.closest('.row').dataset.i;
  const s = state.sections[i];
  if (!isCurve(s)) s.radius = null; // a straight carries no radius worth keeping
  s.sType = e.target.value;
  if (!isCurve(s)) { s.radius = MAX_RADIUS; delete s.turn; }
  renderRows({ i, f: 'sType' }); update();
});
$('rows').addEventListener('click', (e) => {
  const a = e.target.dataset.a;
  if (!a) return;
  const i = +e.target.closest('.row').dataset.i;
  if (a === 'up') move(i, -1); else if (a === 'down') move(i, 1); else remove(i);
  renderRows(); update();
});
$('rows').addEventListener('keydown', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  const i = +row.dataset.i, f = e.target.dataset.f;
  if (e.key === 'Enter' && f !== 'sType') {
    e.preventDefault();
    if (Object.keys(validateSection(state.sections[i])).length) return;
    if (vis(i) === n() - 1) { const ni = addSection(); renderRows({ i: ni, f: 'sLength' }); update(); }
    else $('rows').querySelector(`.row[data-i="${vis(vis(i) + 1)}"] [data-f="sLength"]`).focus();
  } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    const j = move(i, e.key === 'ArrowUp' ? -1 : 1);
    if (j >= 0) { renderRows({ i: j, f }); update(); }
  } else if (e.altKey && e.key === 'Delete') {
    e.preventDefault(); remove(i); renderRows({ i: Math.min(i, n() - 1), f }); update();
  }
});
document.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => {
  const sType = b.dataset.add, curve = sType !== 'STRAIGHT';
  if (isBlank()) state.sections = [];
  const ni = addSection({ sType, radius: curve ? null : MAX_RADIUS });
  renderRows({ i: ni, f: curve ? 'radius' : 'sLength' }); update();
}; });
$('clear').onclick = () => {
  if (!isBlank() && !confirm('Clear the route and start again?')) return;
  state.sections = [newSection()]; renderRows({ i: 0, f: 'sLength' }); update();
};
$('example').onclick = () => {
  if (!isBlank() && !confirm('This replaces all current route sections with a random example. Continue?')) return;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const streets = ['High', 'Mill', 'Station', 'Church', 'Park', 'Bridge', 'King', 'Queen'];
  const kinds = ['Road', 'Street', 'Lane', 'Avenue', 'Way'];
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  state.sections = Array.from({ length: Math.floor(rnd(5, 21)) }, () => {
    const sType = pick(['STRAIGHT', 'CURVE_LEFT', 'CURVE_RIGHT']);
    const description = `${pick(streets)} ${pick(kinds)}`;
    if (sType === 'STRAIGHT') return newSection({ sType, description, sLength: Math.round(rnd(10, 200)) });
    const radius = Math.round(rnd(8, MAX_RADIUS));
    return newSection({ sType, description, radius, sLength: Math.round(rnd(5, Math.min(200, radius * Math.PI / 2))) });
  });
  renderRows(); update();
};

// ---------- quick entry & CSV ----------
function quickAdd() {
  const text = $('qe').value;
  if (!text.trim()) return;
  const { sections, notes, errors } = parseQuickEntry(text);
  const status = $('qe-status');
  if (sections.length) {
    if (isBlank()) state.sections = [];
    sections.forEach((s) => addSection(s));
    renderRows(); update();
  }
  // Keep only the lines that failed, so they can be corrected and re-submitted.
  $('qe').value = errors.length ? text.split(/\r?\n/).filter((l, ln) => errors.some((e) => e.startsWith(`Line ${ln + 1}:`))).join('\n') : '';
  status.className = errors.length ? 'hint err' : 'hint ok';
  const summary = (x) => `${TYPE_NAME[x.sType].toLowerCase()} ${x.sLength} m${x.sType !== 'STRAIGHT' ? `, radius ${x.radius} m` : ''}`;
  const shown = sections.slice(0, 3).map(summary).join('; ') + (sections.length > 3 ? `; …` : '');
  status.textContent = [sections.length ? `Added ${sections.length}: ${shown}.` : '', ...notes, ...errors].filter(Boolean).join(' ');
  $('rows').lastElementChild?.scrollIntoView({ block: 'nearest' });
}
$('qe').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); quickAdd(); }
});
$('qe').addEventListener('paste', () => setTimeout(() => { if (/\n.*\S/.test($('qe').value.trim())) quickAdd(); }, 0));

// Cells starting with = + - @ would be run as formulas by Excel/Sheets, so neutralise them.
const csvCell = (v) => {
  let t = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
function download(name, rows) {
  const blob = new Blob([rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const entryOrder = () => (fromStart() ? [...state.sections].reverse() : state.sections);
$('export-sections').onclick = () => download('route-sections.csv', [['type', 'length_m', 'radius_m', 'description'],
  ...entryOrder().map((s) => [{ STRAIGHT: 's', CURVE_LEFT: 'l', CURVE_RIGHT: 'r' }[s.sType], s.sLength, isCurve(s) ? s.radius : '', s.description])]);
$('export-results').onclick = () => {
  const rows = tableRows();
  download('speeds.csv', [['Section', 'Description', 'Distance to asset (m)', ...VEHICLES.map((v) => `${v.name} (${unitName()})`)],
    ...rows.map((r) => [r.no, r.label, fmtDist(r.distance), ...VEHICLES.map((v) => Math.round(conv(r.speeds.get(v.id).speed)))])]);
};

// ---------- settings ----------
const KEYS = { unit: 'unit', start: 'start' };
document.querySelectorAll('input[name="unit"],input[name="start"]').forEach((r) => {
  r.checked = state[KEYS[r.name]] === r.value;
  r.onchange = () => { state[KEYS[r.name]] = r.value; showEntry(); update(); };
});
// Entry speed is stored in km/h and shown in the chosen unit.
function showEntry() {
  $('entry-unit').textContent = unitName();
  if (document.activeElement !== $('entry-speed')) $('entry-speed').value = state.entryKph ? +conv(state.entryKph).toFixed(1) : '';
}
$('entry-speed').addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  state.entryKph = v > 0 ? (state.unit === 'MPH' ? v * KPH_PER_MPH : v) : 0;
  if (state.start !== 'ENTRY') { state.start = 'ENTRY'; document.querySelector('input[name="start"][value="ENTRY"]').checked = true; }
  update();
});
showEntry();
$('version').textContent = `v${VERSION}`;
$('print-version').textContent = `VDA Tool v${VERSION}`;
mountThemeToggle($('theme'));
$('title').value = state.title;
function showState() {
  document.querySelectorAll('input[name="unit"],input[name="start"]').forEach((r) => { r.checked = state[KEYS[r.name]] === r.value; });
  $('title').value = state.title; showEntry(); renderRows(); update();
}
function showOpened() {
  $('opened').hidden = false;
  $('opened').querySelector('span').textContent = 'This is the route from the link you opened.';
  $('opened').querySelector('button').hidden = !before;
}
$('opened').querySelector('button').onclick = () => { state = JSON.parse(before); before = null; $('opened').hidden = true; showState(); };
if (opened) showOpened();
addEventListener('hashchange', () => { if (openRoute()) { showOpened(); showState(); } });
$('title').oninput = (e) => { state.title = e.target.value; update(); };
$('print').onclick = () => window.print();

// ---------- outputs ----------
const el = (name, attrs = {}, text) => {
  const node = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text != null) node.textContent = text;
  return node;
};

function renderSketch(sections) {
  const svg = $('sketch');
  svg.replaceChildren();
  const sk = buildSketch(sections);
  svg.setAttribute('viewBox', sk.viewBox);
  for (const seg of sk.segments) {
    const g = el('g', { 'data-i': seg.index });
    g.addEventListener('mouseenter', () => setActive(seg.index));
    g.appendChild(el('path', { d: seg.path, class: 'seg' }));
    g.appendChild(el('path', { d: seg.path, class: 'hit' }));
    g.firstChild.appendChild(el('title', {}, describe(sections[seg.index], seg.index)));
    svg.appendChild(g);
  }
  const f = sk.flag, a = sk.assetPoint, s = sk.startPoint;
  svg.appendChild(el('circle', { cx: s.x, cy: s.y, r: f / 2, fill: '#2a9d4b' }));
  svg.appendChild(el('text', { x: s.x, y: s.y - f * 0.65, 'text-anchor': 'middle', 'font-size': f * 0.8, fill: 'currentColor' }, 'Start'));
  const cell = f / 3;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    svg.appendChild(el('rect', { x: a.x - f / 2 + c * cell, y: a.y - f / 2 + r * cell, width: cell, height: cell, fill: (r + c) % 2 ? '#fff' : '#000', stroke: '#000', 'stroke-width': f * 0.02 }));
  }
  svg.appendChild(el('text', { x: a.x, y: a.y + f * 1.3, 'text-anchor': 'middle', 'font-size': f * 0.8, fill: 'currentColor' }, 'Asset'));
  setActive(active < sections.length ? active : -1);
}

function niceMax(v) {
  const step = v > 1000 ? 500 : v > 100 ? 50 : 10;
  return Math.max(step, Math.ceil(v / step) * step);
}

function renderChart(sections) {
  const pts = chartSeries(sections, START());
  const W = 800, H = 360, m = { l: 55, r: 15, t: 10, b: 45 };
  const maxD = niceMax(Math.max(...pts.map((p) => p.distance), 1));
  const maxS = niceMax(Math.max(...pts.flatMap((p) => VEHICLES.map((v) => conv(p.speeds[v.id])))));
  const x = (d) => m.l + (1 - d / maxD) * (W - m.l - m.r);
  const y = (s) => H - m.b - (s / maxS) * (H - m.t - m.b);
  let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Speed chart">`;
  for (let i = 0; i <= 5; i++) {
    const s = (maxS * i) / 5, d = (maxD * i) / 5;
    out += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(s)}" y2="${y(s)}" class="grid" stroke="#dddddd"/><text x="${m.l - 6}" y="${y(s) + 4}" text-anchor="end" font-size="11" fill="currentColor">${Math.round(s)}</text>`;
    out += `<text x="${x(d)}" y="${H - m.b + 16}" text-anchor="middle" font-size="11" fill="currentColor">${Math.round(d)}</text>`;
  }
  out += `<text x="${(W + m.l) / 2}" y="${H - 8}" text-anchor="middle" font-size="12" fill="currentColor">Distance to asset (m)</text>`;
  out += `<text transform="translate(14 ${H / 2}) rotate(-90)" text-anchor="middle" font-size="12" fill="currentColor">Speed (${unitName()})</text>`;
  for (const v of VEHICLES) {
    out += `<polyline fill="none" stroke="${v.colour}" stroke-width="2" points="${pts.map((p) => `${x(p.distance).toFixed(1)},${y(conv(p.speeds[v.id])).toFixed(1)}`).join(' ')}"/>`;
    for (const p of pts.filter((q) => q.major)) {
      const sp = conv(p.speeds[v.id]);
      const tip = `${fmtDist(p.distance)} m to asset\n${v.name}${p.section?.description ? '\n' + p.section.description : ''}\n${Math.round(sp)} ${unitName()}`;
      out += `<circle cx="${x(p.distance).toFixed(1)}" cy="${y(sp).toFixed(1)}" r="4" fill="${v.colour}"><title>${esc(tip)}</title></circle>`;
    }
  }
  out += '</svg><div class="legend">' + VEHICLES.map((v) => `<span><i style="background:${v.colour}"></i>${esc(v.name)}</span>`).join('') + '</div>';
  $('chart').innerHTML = out;
}

// Table rows in entry order: the start of the route first when entering from the start.
function tableRows() {
  const rows = buildRouteSpeeds(state.sections, START());
  const list = rows.map((r, i) => (r.section
    ? { no: secNo(i), label: r.section.description || TYPE_NAME[r.section.sType], distance: r.distanceToAsset, speeds: r.exitSpeeds }
    : { no: '', label: 'Start of route', distance: r.distanceToAsset, speeds: r.exitSpeeds }));
  return fromStart() ? list.reverse() : list;
}

function renderTable() {
  const body = tableRows().map((r) => `<tr><td>${fmtDist(r.distance)} m</td><td>${r.no ? r.no + '. ' : ''}${esc(r.label)}</td>${VEHICLES.map((v) => `<td>${Math.round(conv(r.speeds.get(v.id).speed))}</td>`).join('')}</tr>`).join('');
  $('table').innerHTML = `<table><thead><tr><th>Distance to asset</th><th>Section</th>${VEHICLES.map((v) => `<th>${esc(v.name)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>
    <p class="hint">Speeds in ${unitName()} at the asset-side end of each section; the first and last rows are the start of the route and the asset.</p>`;
}

function renderCards(sections) {
  const r = buildRouteSpeeds(sections, START())[0];
  $('cards').innerHTML = VEHICLES.map((v) => `<div class="card" style="--c:${v.colour}"><b>${Math.round(conv(r.exitSpeeds.get(v.id).speed))} ${unitName()}</b><span>${esc(v.name)}</span></div>`).join('');
  $('total').textContent = `Route length ${fmtDist(sections.reduce((t, s) => t + s.sLength, 0))} m · ${START_TEXT()}`;
  $('same').hidden = state.start !== 'ROLLING' || VEHICLES.some((v) => r.exitSpeeds.get(v.id).speed < v.plateau);
  const c = compareRows(sections);
  $('compare').innerHTML = `<table><thead><tr>${c.headers.map((h, i) => `<th class="${c.selCol === i ? 'sel' : ''}">${esc(h)}</th>`).join('')}</tr></thead><tbody>${c.rows.map((r) => `<tr>${r.map((v, i) => `<td class="${c.selCol === i ? 'sel' : ''}">${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <p class="hint">If the standing and rolling figures are close, the start condition hardly matters for this route. If they differ a lot, the result depends on where you put the start: extend the route back to a real stopping place if you can.</p>`;
}

// Speed at the asset for each start condition, in the chosen unit.
function compareRows(sections) {
  const cols = [['Standing start', 'STANDING']];
  if (state.entryKph > 0) cols.push([`Entry at ${Math.round(conv(state.entryKph))} ${unitName()}`, state.entryKph]);
  cols.push(['Rolling start', 'ROLLING']);
  const res = cols.map(([, a]) => buildRouteSpeeds(sections, a)[0].exitSpeeds);
  const selCol = 1 + cols.findIndex(([, a]) => (state.start === 'ENTRY' ? typeof a === 'number' : a === state.start));
  return {
    headers: ['Vehicle', ...cols.map(([h, a]) => (typeof a === 'number' ? h : `${h} (${unitName()})`))], selCol,
    rows: VEHICLES.map((v) => [v.name, ...res.map((m) => Math.round(conv(m.get(v.id).speed)))]),
  };
}

function update() {
  save();
  const wrong = state.sections.some((s) => Object.entries(validateSection(s)).some(([f]) => !blank(s[f])));
  const gaps = state.sections.some((s) => (isCurve(s) && (blank(s.sLength) || blank(s.radius))) || s.sLength == null);
  const ask = wrong ? 'Fix the box marked in red to see the speeds.' : gaps ? 'Fill in the empty boxes to see the speeds.'
    : !state.sections.some((s) => s.sLength > 0) ? 'Enter the length of the route to see the speeds.' : '';
  document.body.classList.toggle('waiting', !!ask);
  $('ask').textContent = ask; $('ask').hidden = !ask;
  $('print-title').textContent = state.title;
  $('print-summary').textContent = `Speeds in ${state.unit === 'MPH' ? 'miles per hour' : 'kilometres per hour'}; ${START_TEXT()}.`;
  showEntry();
  for (const id of ['copy-summary', 'save-note', 'print', 'export-sections', 'copy-hovva']) $(id).disabled = !!ask;
  if (ask) {
    for (const id of ['cards', 'compare', 'chart', 'table', 'sketch']) $(id).replaceChildren();
    $('total').textContent = ''; $('same').hidden = true;
    return;
  }
  renderCards(state.sections); renderSketch(state.sections); renderChart(state.sections); renderTable();
}

renderRows();
update();

// ---------- copy for report ----------
$('copy-hovva').onclick = async (e) => flash(e.target, await copyRich(hovvaTable(state.sections, state.title)));
const titled = (t) => (state.title ? `${state.title} – ${t}` : t);
$('copy-summary').onclick = async (e) => {
  const sections = state.sections, r = buildRouteSpeeds(sections, START())[0];
  const t = reportTable({
    title: titled('Maximum speed at the asset'),
    headers: ['Vehicle', `Speed (${unitName()})`],
    rows: VEHICLES.map((v) => [v.name, Math.round(conv(r.exitSpeeds.get(v.id).speed))]),
    notes: [`Route length ${fmtDist(sections.reduce((a, s) => a + s.sLength, 0))} m; ${START_TEXT()}. Flat, level, dry road; maximum achievable speeds.`],
  });
  flash(e.target, await copyRich(t));
};
$('save-note').onclick = () => {
  const r = buildRouteSpeeds(state.sections, START())[0];
  const text = [`Route length ${fmtDist(state.sections.reduce((a, s) => a + s.sLength, 0))} m; ${START_TEXT()}.`, 'Maximum speed at the asset:',
    ...VEHICLES.map((v) => `${v.name}: ${Math.round(conv(r.exitSpeeds.get(v.id).speed))} ${unitName()}`), sourceLine()].join('\n');
  const q = new URLSearchParams({ title: state.title ? `VDA: ${state.title}` : 'Vehicle dynamics assessment', url: `${location.origin}/${routeHash(state)}`, text });
  open(`https://jnote-omega.vercel.app/capture?${q}`, '_blank', 'noopener');
};
$('copy-table').onclick = async (e) => {
  const rows = tableRows();
  const t = reportTable({
    title: titled('Speeds along the route'), numericFrom: 2,
    headers: ['Distance to asset (m)', 'Section', ...VEHICLES.map((v) => `${v.name} (${unitName()})`)],
    rows: rows.map((r) => [fmtDist(r.distance), `${r.no ? r.no + '. ' : ''}${r.label}`, ...VEHICLES.map((v) => Math.round(conv(r.speeds.get(v.id).speed)))]),
    notes: [`Speeds at the asset-side end of each section, listed from the start of the route to the asset; ${START_TEXT()}.`],
  });
  flash(e.target, await copyRich(t));
};
async function copySvg(button, svg, prepare) {
  try { flash(button, await copyImage(svgToPng(svg, { prepare }))); } catch { flash(button, false); }
}
$('copy-chart').onclick = (e) => copySvg(e.target, $('chart').querySelector('svg'), (c) => c.querySelectorAll('.grid').forEach((n) => n.setAttribute('stroke', '#dddddd')));
$('copy-sketch').onclick = (e) => copySvg(e.target, $('sketch'), (c) => {
  c.querySelectorAll('path.hit').forEach((n) => n.remove());
  c.querySelectorAll('path.seg').forEach((n) => { n.setAttribute('fill', 'none'); n.setAttribute('stroke', '#1d3557'); n.setAttribute('stroke-width', '3'); n.setAttribute('vector-effect', 'non-scaling-stroke'); });
});
