// Tested products: reads the impact ratings in the catalogue, works out which products meet what a
// section of the line of protection must resist, and writes the specification wording.
//
// "same"    = tested to ISO 22343-1 or IWA 14-1 with the very test vehicle the tool rates that class
//             against, at or above the test speed needed, stopping within the room available.
// "compare" = a like-for-like or heavier vehicle at or above that speed, but another standard or
//             another test vehicle. ISO 22343-2 (9.1) asks for an engineer's assessment of these, so
//             they are always shown apart and never called equivalent.
import { VEHICLES, MASS_KG, MAX_TEST_SPEED_KPH } from './maths.js';
import { ISO_CLASS, isoDesignation } from './summary.js';
import { minDistance } from './geometry/polygon.js';

const num = (s) => { const v = parseFloat(String(s ?? '').replace(',', '.')); return Number.isFinite(v) ? v : null; };

export function standardOf(text) {
  const s = String(text || '');
  const year = (re) => s.match(re)?.[1] || null;
  if (/ISO\s*22343/i.test(s)) return { id: 'ISO', name: 'ISO 22343-1', year: year(/22343(?:-1)?\s*[:-]?\s*(20\d\d)/i) };
  if (/IWA\s*-?\s*14/i.test(s)) return { id: 'IWA', name: 'IWA 14-1', year: year(/14(?:-1)?\s*[:-]?\s*(20\d\d)/i) };
  if (/PAS\s*-?\s*68/i.test(s)) return { id: 'PAS', name: 'PAS 68', year: year(/68\s*[:-]?\s*(20\d\d)/i) };
  if (/ASTM|F\s*2656/i.test(s)) return { id: 'ASTM', name: 'ASTM F2656', year: null };
  return { id: 'OTHER', name: 'Other', year: null };
}

/**
 * Read a rating such as "V/7200[N2A]/48/90:2.6/5.0" (ISO 22343-1, IWA 14-1) or
 * "V/7500(N2)/80/90:0.0/12.5" (PAS 68).
 * @returns {{ method, mass, cls, speed, angle, penetration, debris }|null} null when it can't be read
 */
export function parseRating(text) {
  const m = String(text || '').replace(/\u00a0/g, ' ').match(/\b([VDP])\s*\/?\s*(\d[\d ,]{2,7})\s*(?:kg)?\s*[[({]\s*(M1|N1G|N[123]\s?[A-G]?)\s*[\])}]\s*\/\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*(?::\s*([^/\s]+)\s*(?:\/\s*([^\s/]+))?)?/i);
  if (!m) return null;
  const mass = num(m[2].replace(/[ ,]/g, ''));
  const r = { method: m[1].toUpperCase(), mass, cls: m[3].replace(/\s/g, '').toUpperCase(), speed: num(m[4]), angle: num(m[5]), penetration: num(m[6]), debris: num(m[7]) };
  return r.mass >= 1000 && r.mass <= 40000 && r.speed >= 10 && r.speed <= 130 && r.angle > 0 && r.angle <= 90 ? r : null;
}

const family = (cls) => (/^N[23]/.test(cls) ? 'LORRY' : cls);
const FAMILY = { CAR: 'M1', PICKUP: 'N1G', FLATBED: 'N1', SEVENTRIGID: 'LORRY', EIGHTEENTRIGID: 'LORRY', THIRTYTRIGID: 'LORRY' };

/**
 * How one tested rating stands against one vehicle requirement.
 * @param need { classId, test: km/h, room: metres|null }
 * @returns {{ level: 'same'|'compare', notes: string[] }|null}
 */
export function judge(rating, std, need) {
  if (!rating || !need?.test || rating.speed < need.test) return null;
  const iso = ISO_CLASS[need.classId], notes = [];
  const same = (std === 'ISO' || std === 'IWA') && rating.cls === iso.code && Math.abs(rating.mass - iso.mass) <= iso.mass * 0.02;
  if (!same) {
    if (family(rating.cls) !== FAMILY[need.classId] || rating.mass < Math.min(iso.mass, MASS_KG[need.classId]) * 0.96) return null;
    notes.push(`tested with ${rating.mass.toLocaleString('en-GB')} kg ${rating.cls}, not ${iso.mass.toLocaleString('en-GB')} kg ${iso.code}`);
  }
  if (rating.penetration == null) notes.push('penetration not given');
  else if (need.room != null && Math.max(rating.penetration, 0) >= need.room) return null;
  if (rating.debris != null && need.room != null && rating.debris >= need.room) notes.push(`major debris thrown ${rating.debris} m, further than the asset`);
  if (rating.angle !== 90) notes.push(`tested at ${rating.angle}°`);
  if (rating.method === 'D') notes.push('rated by the design method, not a crash test');
  return { level: same ? 'same' : 'compare', notes };
}

/** Does a product stop every vehicle asked for? Uses its best rating for each. */
export function judgeProduct(product, needs) {
  if (!needs.length) return null;
  let level = 'same'; const used = [], notes = new Set();
  for (const need of needs) {
    let best = null;
    for (const r of product.ratings) {
      const j = judge(r.parsed, r.std.id, need);
      if (!j) continue;
      const better = !best || (j.level === 'same') > (best.j.level === 'same') || (j.level === best.j.level && (j.notes.length < best.j.notes.length || (j.notes.length === best.j.notes.length && (r.parsed.penetration ?? 99) < (best.r.parsed.penetration ?? 99))));
      if (better) best = { r, j };
    }
    if (!best) return null;
    if (best.j.level === 'compare') level = 'compare';
    used.push(best.r); best.j.notes.forEach((n) => notes.add(n));
  }
  const pen = used.map((r) => r.parsed.penetration);
  return { product, level, ratings: [...new Set(used)], notes: [...notes], penetration: pen.includes(null) ? null : Math.max(...pen) };
}

export function findProducts(catalogue, needs, { type = '', text = '' } = {}) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return catalogue.items
    .filter((p) => (!type || p.type === type) && words.every((w) => p.search.includes(w)))
    .map((p) => judgeProduct(p, needs)).filter(Boolean)
    .sort((a, b) => (a.level === b.level ? 0 : a.level === 'same' ? -1 : 1) || (a.penetration ?? 99) - (b.penetration ?? 99) || a.product.name.localeCompare(b.product.name));
}

// Turn the stored catalogue into what the finder uses; anything unreadable is kept but never matched.
export function readCatalogue(raw) {
  const items = raw.items.map((p) => ({ ...p, ratings: p.ratings.map((r) => ({ text: r.text, std: standardOf(r.standard), standard: r.standard, parsed: parseRating(r.text) })), search: `${p.name} ${p.maker} ${p.type} ${p.ratings.map((r) => `${r.standard} ${r.text}`).join(' ')}`.toLowerCase() }));
  return { ...raw, items, byId: new Map(items.map((p) => [p.id, p])), types: [...new Set(items.map((p) => p.type))].sort() };
}
let loading = null;
export const loadCatalogue = () => (loading ??= fetch('catalogue/hvm.json').then((r) => { if (!r.ok) throw new Error(`Could not load the product list (${r.status})`); return r.json(); }).then(readCatalogue).catch((e) => { loading = null; throw e; }));

// ---------- what each section needs ----------
/** Metres between a section of the line and the nearest asset, or null with no asset. */
export function roomBehind(section, assets) {
  const d = (assets || []).map((a) => minDistance(section.points, false, a.points, true));
  return d.length ? Math.min(...d) : null;
}
export const sectionKey = (s) => `${s.lopId}#${Math.min(...s.edges)}`;
export const specOf = (project) => ({ threat: project.spec?.threat || [], sections: project.spec?.sections || {} });

/** The requirement for a section, for the vehicles chosen: needs[] plus any speed no test covers. */
export function sectionNeeds(section, project) {
  const spec = specOf(project), own = spec.sections[sectionKey(section)] || {};
  const room = own.room ?? roomBehind(section, project.assets);
  const threat = VEHICLES.filter((v) => spec.threat.includes(v.id));
  const needs = [], tooFast = [];
  if (section.governing) for (const v of threat) (section.tests[v.id] ? needs : tooFast).push({ classId: v.id, test: section.tests[v.id], room });
  return { needs, tooFast, room, own };
}

// ---------- wording ----------
const list = (a, word = 'and') => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} ${word} ${a[a.length - 1]}`);
export const needText = (needs) => needs.map((n) => isoDesignation(n.classId, n.test));
export const ratingText = (r) => `${r.std.name}${r.std.year ? `:${r.std.year}` : ''} ${r.text}`;

/**
 * Specification clause for one section, as paragraphs. No products = performance only; one = named
 * product; several = options. "or equal" always stays, as the tool cannot know procurement rules.
 */
export function specText({ label, length, type, needs, tooFast = [], room }, picks = []) {
  const out = [];
  const where = label ? `Section ${label}${length ? ` (${Math.round(length)} m)` : ''}: ` : '';
  const cap = (t) => (where ? where + t : t[0].toUpperCase() + t.slice(1));
  const what = type ? type.toLowerCase() : 'vehicle security barriers';
  if (needs.length) out.push(`${cap(what)} with a vehicle impact rating of at least ${list(needText(needs))} to ISO 22343-1.${room != null ? ` Vehicle penetration shall be less than ${room.toFixed(1)} m, the room between the line of protection and the asset, and major debris shall not reach the asset.` : ''} Clear gaps between elements, and to adjoining structures, shall be no more than 1,200 mm. Foundations and installation shall match the tested arrangement.`);
  if (tooFast.length) out.push(`${where}${list(tooFast.map((t) => `${ISO_CLASS[t.classId].name} arrives above ${MAX_TEST_SPEED_KPH[t.classId]} km/h`))}, faster than any rated test. Reduce the approach speed or move the line before specifying a product.`);
  const rows = picks.map((p) => `${p.product.name} by ${p.product.maker}, ${p.ratings.map(ratingText).join('; ')}${p.notes.length ? ` (${p.notes.join('; ')})` : ''}`);
  if (rows.length === 1) out.push(`Product: ${rows[0]}, or equal and approved.`);
  else if (rows.length) out.push(`Any of the following, or equal and approved:`, ...rows.map((r) => `• ${r}`));
  if (picks.some((p) => p.level === 'compare')) out.push('Products tested to another standard or with another test vehicle need an engineer\'s assessment against the rating above before they are accepted (ISO 22343-2, 9.1).');
  return out;
}
