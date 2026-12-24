// How speed builds along a route, and where on the map each point of it is. Distances run from
// the start of the route to the line of protection.
import { chartSeries } from './maths.js';
import { arcPoints } from './model.js';

// [{ at, speeds: {classId: km/h}, top }] from the start of the route to its end.
export function speedProfile(sections, start) {
  const rows = chartSeries(sections, start), total = rows[rows.length - 1].distance;
  return rows.slice().reverse().map((r) => ({ at: total - r.distance, speeds: r.speeds, top: Math.max(...Object.values(r.speeds)) }));
}

// The route's shape as points with their distance from the start.
export function routePoints(pieces) {
  const out = []; let run = 0;
  for (const q of pieces) {
    const n = q.kind === 'line' ? 1 : Math.max(4, Math.ceil(q.angle / (Math.PI / 36)));
    const pts = q.kind === 'line' ? [q.from, q.to] : arcPoints(q, n);
    pts.forEach((p, k) => { if (k || !out.length) out.push({ x: p.x, y: p.y, at: run + (q.length * k) / n }); });
    run += q.length;
  }
  return out;
}

export function pointAt(route, at) {
  if (at <= route[0].at) return route[0];
  for (let i = 1; i < route.length; i++) if (at <= route[i].at) {
    const a = route[i - 1], b = route[i], f = (at - a.at) / (b.at - a.at || 1);
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, at };
  }
  return route[route.length - 1];
}

// Cut the route into runs of one colour: [{ colour, points }]. `colourOf` turns km/h into a colour.
export function colourRuns(route, profile, colourOf) {
  const runs = [];
  for (let i = 1; i < profile.length; i++) {
    const colour = colourOf(profile[i].top), last = runs[runs.length - 1];
    if (last && last.colour === colour) last.to = profile[i].at; else runs.push({ colour, from: profile[i - 1].at, to: profile[i].at });
  }
  return runs.map(({ colour, from, to }) => ({ colour, points: [pointAt(route, from), ...route.filter((p) => p.at > from + 1e-6 && p.at < to - 1e-6), pointAt(route, to)] }));
}
