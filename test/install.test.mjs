import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { config } from '../middleware.js';

const file = (p) => new URL('../' + p.replace(/^\//, ''), import.meta.url);
const manifest = JSON.parse(fs.readFileSync(file('site.webmanifest')));
const guarded = (path) => new RegExp('^' + config.matcher[0] + '$').test(path);

test('the manifest has what browsers need to offer an install', () => {
  assert.ok(manifest.name && manifest.short_name && manifest.display === 'standalone');
  for (const i of manifest.icons) assert.ok(fs.existsSync(file(i.src)), i.src);
  for (const s of ['192x192', '512x512']) assert.ok(manifest.icons.some((i) => i.sizes === s && i.purpose === 'any'), s);
  assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'));
  for (const u of [manifest.start_url, ...manifest.shortcuts.map((s) => s.url)]) assert.ok(fs.existsSync(file(u)), u);
});

test('the install files load without signing in, and the tool itself does not', () => {
  for (const p of ['/site.webmanifest', '/install.js', '/sw.js', '/offline.html', ...manifest.icons.map((i) => '/' + i.src)]) assert.equal(guarded(p), false, p);
  for (const p of ['/', '/index.html', '/map.html', '/report.html', '/admin.html', '/src/mapapp.js', '/src/model.js']) assert.equal(guarded(p), true, p);
});

test('what the service worker stores for everyone is public; the tool itself is only stored by someone signed in', () => {
  const keep = [...fs.readFileSync(file('sw.js'), 'utf8').match(/KEEP = \[(.*?)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(keep.length);
  for (const p of keep) { assert.equal(guarded(p), false, p); assert.ok(fs.existsSync(file(p)), p); }
});

test('every page of the tool can be installed from', () => {
  for (const f of ['index.html', 'map.html', 'report.html', 'admin.html', 'login.html']) {
    const s = fs.readFileSync(file(f), 'utf8');
    assert.ok(s.includes('rel="manifest"') && s.includes('src="install.js"'), f);
  }
});

test('the manifest is asked for with the visitor\'s cookies, or Vercel\'s own login turns it away and Android cannot install', () => {
  for (const f of fs.readdirSync(file('.')).filter((f) => f.endsWith('.html'))) {
    const link = (fs.readFileSync(file(f), 'utf8').match(/<link rel="manifest"[^>]*>/) || [])[0];
    if (link) assert.ok(link.includes('crossorigin="use-credentials"'), f);
  }
});
