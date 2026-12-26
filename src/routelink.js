// A route as an address: index.html#r=s,120,,High%20Street|r,20,15&s=ROLLING&u=KPH&t=Title
// Lets a note (or a colleague with access) reopen exactly this calculation. It sits after the "#", which browsers
// never send to a server, so the route stays on the device. Sections are listed from the start of the route to the asset.
const LETTER = { STRAIGHT: 's', CURVE_LEFT: 'l', CURVE_RIGHT: 'r' };
const TYPE = { s: 'STRAIGHT', l: 'CURVE_LEFT', r: 'CURVE_RIGHT' };
const STARTS = ['ROLLING', 'STANDING', 'ENTRY'];
const MAX_SECTIONS = 200;

/** @param {{sections:object[], start:string, entryKph?:number, unit:string, title?:string}} state sections nearest the asset first */
export function routeHash({ sections, start, entryKph, unit, title }) {
  const r = [...sections].reverse().map((s) => [LETTER[s.sType], s.sLength, s.sType === 'STRAIGHT' ? '' : s.radius, encodeURIComponent(s.description || '')].join(',').replace(/,+$/, '')).join('|');
  const q = new URLSearchParams({ r, s: start, u: unit });
  if (start === 'ENTRY' && entryKph > 0) q.set('e', String(+entryKph.toFixed(2)));
  if (title) q.set('t', title);
  return `#${q}`;
}

/** The state in an address, or null if there is none or any part of it is not a real route. */
export function readRouteHash(hash) {
  const q = new URLSearchParams(String(hash).replace(/^#/, ''));
  if (!q.get('r')) return null;
  const parts = q.get('r').split('|');
  if (parts.length > MAX_SECTIONS) return null;
  const sections = [];
  for (const p of parts) {
    const [t, len, rad, name = ''] = p.split(',');
    const sType = TYPE[t], sLength = Number(len), radius = Number(rad);
    if (!sType || !(sLength >= 0) || !Number.isFinite(sLength) || (sType !== 'STRAIGHT' && !(radius > 0 && Number.isFinite(radius)))) return null;
    let description;
    try { description = decodeURIComponent(name).slice(0, 200); } catch { return null; }
    sections.push({ sType, sLength, description, ...(sType === 'STRAIGHT' ? {} : { radius }) });
  }
  const entry = Number(q.get('e'));
  return {
    sections: sections.reverse(),
    start: STARTS.includes(q.get('s')) ? q.get('s') : 'ROLLING',
    unit: q.get('u') === 'MPH' ? 'MPH' : 'KPH',
    entryKph: entry > 0 && entry < 1000 ? entry : 0,
    title: (q.get('t') || '').slice(0, 55),
  };
}
