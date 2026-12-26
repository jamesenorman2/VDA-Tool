import test from 'node:test';
import assert from 'node:assert/strict';
import { routeHash, readRouteHash } from '../src/routelink.js';

const state = {
  sections: [{ sType: 'STRAIGHT', sLength: 40, description: 'Last, bit | 50% & more' }, { sType: 'CURVE_LEFT', sLength: 12.5, radius: 15, description: '' }, { sType: 'STRAIGHT', sLength: 200, description: 'Mill Lane' }],
  start: 'ENTRY', entryKph: 48.28, unit: 'MPH', title: 'Gate A, north',
};
test('a route survives the trip through an address', () => {
  assert.deepEqual(readRouteHash(routeHash(state)), state);
});
test('sections in the address run from the start of the route to the asset', () => {
  assert.match(decodeURIComponent(routeHash(state)), /^#r=s,200,,Mill/);
});
test('an address without a route, or with a damaged one, changes nothing', () => {
  for (const h of ['', '#', '#map', '#r=', '#r=x,10', '#r=s,abc', '#r=s,-5', '#r=l,20', '#r=l,20,0', '#r=s,Infinity', `#r=${'s,1|'.repeat(300)}s,1`, '#r=s,1,,%25E0%25A4%25A']) assert.equal(readRouteHash(h), null, h);
});
test('unknown settings fall back to the usual ones', () => {
  assert.deepEqual(readRouteHash('#r=s,10&s=WHAT&u=?&e=99999'), { sections: [{ sType: 'STRAIGHT', sLength: 10, description: '' }], start: 'ROLLING', unit: 'KPH', entryKph: 0, title: '' });
});
