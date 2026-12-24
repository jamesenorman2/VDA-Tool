import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRating, standardOf, judge, readCatalogue, findProducts, roomBehind, sectionNeeds, specText, sectionKey } from '../src/products.js';

const need = (classId, test, room = null) => ({ classId, test, room });

test('reads ISO, IWA and PAS ratings, and refuses what it cannot read', () => {
  assert.deepEqual(parseRating('Bollard V/7200[N2A]/48/90:2.6/5.0'), { method: 'V', mass: 7200, cls: 'N2A', speed: 48, angle: 90, penetration: 2.6, debris: 5 });
  assert.equal(parseRating('V/7 200 [N3C]/80/90:1.4').mass, 7200);
  assert.deepEqual(parseRating('V/7500(N2)/80/90:0.0/12.5'), { method: 'V', mass: 7500, cls: 'N2', speed: 80, angle: 90, penetration: 0, debris: 12.5 });
  assert.equal(parseRating('V/2500[N1G]/64/45').penetration, null);
  assert.equal(parseRating('V/2500[N1G]/64/90:-').penetration, null);
  for (const bad of ['', null, 'M50 P1', 'V/75[N2]/48/90', 'V/7200[N2A]/480/90', 'impact tested']) assert.equal(parseRating(bad), null, String(bad));
  assert.deepEqual(['ISO 22343-1:2023', 'IWA 14-1:2013', 'PAS 68:2010', 'PAS68: 2007', 'ASTM F2656', 'x'].map((s) => standardOf(s).id), ['ISO', 'IWA', 'PAS', 'PAS', 'ASTM', 'OTHER']);
  assert.equal(standardOf('IWA 14-1:2013').year, '2013');
});

test('same vehicle and enough speed is a match; too slow, too light or too far is not', () => {
  const r = parseRating('V/7200[N2A]/64/90:3.1/8.0');
  assert.deepEqual(judge(r, 'IWA', need('SEVENTRIGID', 64, 10)), { level: 'same', notes: [] });
  assert.equal(judge(r, 'IWA', need('SEVENTRIGID', 48, 10)).level, 'same');
  assert.equal(judge(r, 'IWA', need('SEVENTRIGID', 80, 10)), null);
  assert.equal(judge(r, 'IWA', need('SEVENTRIGID', 64, 3)), null); // stops too far past the line
  assert.equal(judge(r, 'IWA', need('EIGHTEENTRIGID', 48, 10)), null);
  assert.match(judge(r, 'IWA', need('SEVENTRIGID', 64, 5)).notes.join(), /debris/);
  assert.equal(judge(r, 'IWA', need('SEVENTRIGID', null)), null); // faster than any test
});

test('older standards and other test vehicles are kept apart, never called a match', () => {
  const pas = judge(parseRating('V/7500[N2]/64/90:0.0/2.0'), 'PAS', need('SEVENTRIGID', 64, 10));
  assert.equal(pas.level, 'compare'); assert.match(pas.notes[0], /7,500 kg N2, not 7,200 kg N2A/);
  assert.equal(judge(parseRating('V/30000[N3G]/64/90:1.0'), 'ISO', need('EIGHTEENTRIGID', 64)).level, 'compare');
  assert.equal(judge(parseRating('V/7200[N2A]/80/90:0.5'), 'ISO', need('CAR', 48)), null); // a lorry test says nothing about a car going under
  assert.equal(judge(parseRating('V/1500[M1]/112/90:0.5'), 'ISO', need('SEVENTRIGID', 48)), null);
  assert.match(judge(parseRating('D/7200[N2A]/64/90:2.8'), 'ISO', need('SEVENTRIGID', 64)).notes.join(), /design method/);
});

const cat = readCatalogue({ items: [
  { id: 'a', name: 'Bollard A', maker: 'Maker One', type: 'Bollards', ratings: [{ standard: 'IWA 14-1:2013', text: 'V/7200[N2A]/64/90:1.2' }] },
  { id: 'b', name: 'Bollard B', maker: 'Maker Two', type: 'Bollards', ratings: [{ standard: 'PAS 68:2010', text: 'V/7500[N2]/80/90:0.0/1.0' }] },
  { id: 'c', name: 'Gate C', maker: 'Maker One', type: 'Gates', ratings: [{ standard: 'IWA 14-1:2013', text: 'V/7200[N2A]/64/90:4.0' }, { standard: 'IWA 14-1:2013', text: 'V/1500[M1]/80/90:0.1' }] },
  { id: 'd', name: 'Gate D', maker: 'Maker Three', type: 'Gates', ratings: [{ standard: 'PAS 68', text: 'see certificate' }] },
] });

test('finds products: matches first, all chosen vehicles must be stopped, filters work', () => {
  const ids = (needs, o) => findProducts(cat, needs, o).map((x) => x.product.id);
  assert.deepEqual(ids([need('SEVENTRIGID', 48, 10)]), ['a', 'c', 'b']);
  assert.deepEqual(ids([need('SEVENTRIGID', 48, 3)]), ['a', 'b']);
  assert.deepEqual(ids([need('SEVENTRIGID', 64, 10), need('CAR', 80, 10)]), ['c']);
  assert.deepEqual(ids([need('SEVENTRIGID', 48, 10)], { type: 'Gates' }), ['c']);
  assert.deepEqual(ids([need('SEVENTRIGID', 48, 10)], { text: 'maker one bollard' }), ['a']);
  assert.deepEqual(ids([]), []);
});

test('a section takes its room from the nearest asset, or from what the assessor typed', () => {
  const section = { label: 'A', lopId: 'L', edges: [3, 4], length: 40, points: [{ x: 0, y: 0 }, { x: 40, y: 0 }], governing: { name: 'V1' }, tests: { SEVENTRIGID: 64, THIRTYTRIGID: null } };
  const assets = [{ points: [{ x: 5, y: 12 }, { x: 30, y: 12 }, { x: 30, y: 30 }, { x: 5, y: 30 }] }];
  assert.equal(roomBehind(section, assets), 12); assert.equal(roomBehind(section, []), null);
  const p = { assets, spec: { threat: ['SEVENTRIGID', 'THIRTYTRIGID'], sections: {} } };
  const n = sectionNeeds(section, p);
  assert.deepEqual(n.needs, [{ classId: 'SEVENTRIGID', test: 64, room: 12 }]); assert.equal(n.tooFast.length, 1);
  p.spec.sections[sectionKey(section)] = { room: 4 };
  assert.equal(sectionNeeds(section, p).room, 4);
  assert.deepEqual(sectionNeeds(section, { assets }).needs, []); // no vehicle chosen yet
});

test('wording: performance only, one product, or options with a warning for other standards', () => {
  const base = { label: 'B', length: 41.7, needs: [need('SEVENTRIGID', 64, 9.84)], room: 9.84 };
  const none = specText(base).join('\n');
  assert.match(none, /Section B \(42 m\).*at least V\/7200\[N2A\]\/64\/90 to ISO 22343-1.*less than 9\.8 m.*1,200 mm/s); assert.doesNotMatch(none, /or equal/);
  const [a, , b] = findProducts(cat, base.needs);
  assert.match(specText(base, [a]).join('\n'), /Product: Bollard A by Maker One, IWA 14-1:2013 V\/7200\[N2A\]\/64\/90:1\.2, or equal and approved/);
  const two = specText(base, [a, b]).join('\n');
  assert.match(two, /Any of the following/); assert.match(two, /engineer's assessment/);
  assert.match(specText({ ...base, needs: [], tooFast: [need('THIRTYTRIGID', null)] }).join(), /above 80 km\/h/);
});
