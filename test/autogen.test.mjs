import test from 'node:test';
import assert from 'node:assert/strict';
import { generateVectors, obstacleLimitedRadii, makeObstacleIndex, lopSamples } from '../src/autogen.js';
import { polylineToSections } from '../src/geometry/fillet.js';
import { offsetPolygon, pointInPolygon } from '../src/geometry/polygon.js';
import { VEHICLES } from '../src/maths.js';

const P = (x, y) => ({ x, y });
const box = (x0, y0, x1, y1) => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const CAR_TOP = VEHICLES.find((v) => v.id === 'CAR').plateau;

test('bend radii are limited so the arc clears a building on the inside of the corner', () => {
  const pts = [P(0, -100), P(0, 0), P(100, 0)]; // north then east: inside of the bend is south-east
  const building = box(4, -60, 60, -4);
  const index = makeObstacleIndex([building]);
  const free = polylineToSections(pts).vertices[0].radius;
  const vo = obstacleLimitedRadii(pts, index);
  assert.ok(vo[1] && vo[1].mode === 'fixed' && vo[1].radius < free, JSON.stringify(vo));
  const arc = polylineToSections(pts, vo).pieces.find((p) => p.kind === 'arc');
  for (let k = 0; k <= 20; k++) {
    const a = Math.atan2(arc.from.y - arc.centre.y, arc.from.x - arc.centre.x) - (arc.angle * k) / 20;
    assert.ok(!pointInPolygon({ x: arc.centre.x + Math.cos(a) * arc.radius, y: arc.centre.y + Math.sin(a) * arc.radius }, building));
  }
});

test('samples along a closed LoP point outward from the asset', () => {
  const asset = { points: box(-10, -10, 10, 10) };
  const lop = { id: 'L', closed: true, points: offsetPolygon(asset.points, 10) };
  for (const s of lopSamples(lop, [asset], 10)) assert.ok(s.n.x * s.p.x + s.n.y * s.p.y > 0);
});

test('open-ground search: a building limits the run-up on its side; open sides reach top speed', () => {
  const asset = { points: box(-10, -10, 10, 10) };
  const lop = { id: 'L', closed: true, points: offsetPolygon(asset.points, 10) };
  // A long building 60 m north of the asset, wide enough to block every northern ray.
  const r = generateVectors({ lops: [lop], assets: [asset], obstacles: [box(-2000, 60, 2000, 90)], binLength: 1, maxResults: 1000, distinct: false }); // one bin per sample
  const c = r.candidates;
  assert.ok(c.length > 4);
  for (let i = 1; i < c.length; i++) assert.ok(c[i - 1].worst >= c[i].worst - 0.5); // ties within 0.5 km/h go to the more head-on
  const north = c.filter((x) => x.kind === 'open' && x.points[1].y > 15 && Math.abs(x.points[1].x) < 8); // straight north edge only
  assert.ok(north.length && north.every((x) => x.start === 'STANDING' && x.worst < CAR_TOP), JSON.stringify(north.map((x) => x.worst)));
  const south = c.filter((x) => x.kind === 'open' && x.points[1].y < -15);
  assert.ok(south.some((x) => Math.abs(x.worst - CAR_TOP) < 0.01 && x.start === 'ROLLING'));
});

test('road search follows the network and leaves the road for the last leg', () => {
  const asset = { points: box(-10, -10, 10, 10) };
  const lop = { id: 'L', closed: false, points: [P(-30, 25), P(30, 25)] };
  // Buildings block open ground north of the line except along the road corridor.
  const obstacles = [box(-500, 35, -6, 400), box(6, 35, 500, 400)];
  const road = [P(0, 600), P(0, 60), P(0, 40)];
  const r = generateVectors({ lops: [lop], assets: [asset], obstacles, roads: [road], maxResults: 20 });
  const viaRoad = r.all.filter((x) => x.kind === 'road');
  assert.ok(viaRoad.length, JSON.stringify(r.stats));
  assert.ok(viaRoad.some((x) => x.start === 'ROLLING'));
});

test('round-the-corner approaches are found when a building blocks the straight run', () => {
  const asset = { points: box(-10, -10, 10, 10) };
  const lop = { id: 'L', closed: false, points: [P(-10, 20), P(10, 20)] };
  // A building right in front of the line and two flanking walls: straight runs are short.
  const obstacles = [box(-40, 40, 40, 80), box(-300, 20, -45, 400), box(45, 20, 300, 400)];
  const r = generateVectors({ lops: [lop], assets: [asset], obstacles, binLength: 1, maxResults: 1000, distinct: false });
  const corner = r.candidates.filter((x) => x.kind === 'corner');
  const open = r.candidates.filter((x) => x.kind === 'open');
  assert.ok(corner.length, JSON.stringify(r.stats));
  const index = makeObstacleIndex(obstacles);
  for (const c of corner) for (const q of c.points.slice(0, -1)) assert.ok(!index.inside(q));
  assert.ok(Math.max(...corner.map((x) => x.worst)) > Math.max(...open.map((x) => x.worst)));
});

test('with open ground off, every suggestion follows a road and only the last leg leaves it', () => {
  const asset = { points: box(-10, -10, 10, 10) };
  const lop = { id: 'L', closed: true, points: box(-20, -20, 20, 20) };
  const road = [P(-400, 50), P(-60, 50), P(60, 50), P(400, 50)]; // passes 30 m north of the line
  const open = generateVectors({ lops: [lop], assets: [asset], roads: [road], maxResults: 50 });
  assert.ok(open.candidates.some((c) => c.kind === 'open'));
  const r = generateVectors({ lops: [lop], assets: [asset], roads: [road], maxResults: 50, openGround: false });
  assert.ok(r.candidates.length);
  for (const c of r.candidates) {
    assert.equal(c.kind, 'road');
    // Every point but the last two (the line crossing and just past it) lies on the road.
    for (const q of c.points.slice(0, -2)) assert.ok(Math.abs(q.y - 50) < 1e-6, JSON.stringify(c.points));
  }
});

// A street grid with shared junction points, 120 m apart, round a 40 m square site at the middle.
const grid = () => { const at = [-540, -420, -300, -180, -60, 60, 180, 300, 420, 540]; return [...at.map((y) => at.map((x) => P(x, y))), ...at.map((x) => at.map((y) => P(x, y)))]; };
const site = () => ({ asset: { points: box(-10, -10, 10, 10) }, lop: { id: 'L', closed: true, points: box(-20, -20, 20, 20) } });
const turns = (pts) => pts.slice(1, -1).map((q, i) => { const a = { x: q.x - pts[i].x, y: q.y - pts[i].y }, b = { x: pts[i + 2].x - q.x, y: pts[i + 2].y - q.y }; return (Math.abs(Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y)) * 180) / Math.PI; });

test('road routes never drive past the site and turn round on the spot', () => {
  const { asset, lop } = site();
  const r = generateVectors({ lops: [lop], assets: [asset], roads: grid(), maxResults: 20, openGround: false });
  assert.ok(r.all.length);
  for (const c of r.all) assert.ok(Math.max(0, ...turns(c.points)) <= 151, JSON.stringify(c.points));
});

test('every section of the line gets its own fastest approach, without near-copies or glancing runs', () => {
  const { asset, lop } = site();
  const r = generateVectors({ lops: [lop], assets: [asset], roads: grid(), maxResults: 6, openGround: false });
  const sides = new Set(r.candidates.map((c) => c.section));
  assert.equal(sides.size, 4);
  for (const c of r.all) assert.ok(c.angle >= 10);
  const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  for (const [i, a] of r.candidates.entries()) for (const b of r.candidates.slice(i + 1)) assert.ok(a.section !== b.section || d(a.points[0], b.points[0]) >= 60 || d(a.points.at(-1), b.points.at(-1)) >= 40);
});
