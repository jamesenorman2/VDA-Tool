// The pages and the guard fit together: what is open to anyone, what is not, and nothing a script needs is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { config } from '../middleware.js';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const guarded = (path) => new RegExp(`^${config.matcher[0]}$`).test(path);

test('only the sign-in page and the small files it needs are open to anyone', () => {
  for (const p of ['/login.html', '/signin.js', '/auth.js', '/install.js', '/sw.js', '/offline.html', '/site.webmanifest', '/favicon.ico', '/icons/icon-192.png', '/api/session', '/src/version.js', '/src/theme.js']) assert.equal(guarded(p), false, p);
  for (const p of ['/', '/index.html', '/map.html', '/report.html', '/config.js', '/src/model.js', '/admin.html', '/admin.js', '/lib/access.mjs', '/package.json', '/test/access.test.mjs', '/README.md']) assert.equal(guarded(p), true, p);
});

test('every element the sign-in and admin scripts use is on their page', () => {
  for (const [script, page] of [['signin.js', 'login.html'], ['admin.js', 'admin.html']]) {
    const html = read(page);
    for (const [, id] of read(script).matchAll(/\$\('([\w-]+)'\)/g)) assert.ok(html.includes(`id="${id}"`), `${page} has no #${id}`);
    for (const [, id] of read(script).matchAll(/say\('(\w+Msg)'/g)) assert.ok(html.includes(`id="${id}"`), `${page} has no #${id}`);
    assert.ok(html.includes(`<script src="${script}"></script>`), `${page} loads ${script}`);
  }
});

test('no page loads the old sign-in library, and pages with the name line load auth.js', () => {
  for (const f of fs.readdirSync(new URL('..', import.meta.url)).filter((x) => x.endsWith('.html'))) {
    const html = read(f);
    assert.equal(/cdn\.jsdelivr\.net|supabase-js/.test(html), false, f);
    if (html.includes('id="vdaUser"')) assert.ok(html.includes('src="auth.js"'), f);
  }
});

test('the switch between map and basic calculation is at the top of every page, and marks where you are', () => {
  for (const [page, here] of [['map.html', 'By map'], ['index.html', 'Basic calculation'], ['products.html', null]]) {
    const html = read(page), bars = [...html.matchAll(/<div class="mode".*?<\/div>/g)].map((m) => m[0]);
    assert.ok(html.includes('href="mode.css"') && bars.length, page);
    for (const b of bars) {
      assert.ok(b.includes('href="map.html"') && b.includes('href="index.html"'), page);
      assert.equal((b.match(/aria-current="page">([^<]*)/) || [])[1] ?? null, here, page);
    }
  }
});

test('every element the calculation page uses is on it', () => {
  const html = read('index.html');
  for (const [, id] of read('src/app.js').matchAll(/\$\('([\w-]+)'\)/g)) assert.ok(html.includes(`id="${id}"`), `no #${id}`);
});
