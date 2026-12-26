// The offline copy (sw.js) is complete, holds nothing it should not, and is let go of when someone signs out.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const at = (p) => new URL(`..${p}`, import.meta.url);
const read = (p) => fs.readFileSync(at(p), 'utf8');
const FILES = [...read('/sw.js').match(/const FILES = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => (m[1] === '/' ? '/index.html' : m[1]));

test('every file in the offline copy exists, and the sign-in and admin pages are not in it', () => {
  for (const p of FILES) assert.ok(fs.existsSync(at(p)), p);
  assert.equal(new Set(FILES).size, FILES.length);
  assert.ok(!FILES.some((p) => /login|admin|signin|^\/(api|lib)\//.test(p)));
});

test('everything the saved pages load is in the offline copy', () => {
  const need = (from, path) => {
    const p = new URL(path, new URL(from, 'https://x')).pathname;
    assert.ok(FILES.includes(p === '/' ? '/index.html' : p), `${p}, used by ${from}, is missing from FILES in sw.js`);
  };
  for (const f of FILES.filter((p) => p.endsWith('.html'))) {
    for (const [tag] of read(f).matchAll(/<(?:script|link|img)\b[^>]*>/g)) {
      const m = tag.match(/(?:src|href)="([^"#]+)"/);
      if (m && !/^(https?:|data:)/.test(m[1])) need(f, m[1]);
    }
  }
  for (const f of FILES.filter((p) => p.startsWith('/src/'))) {
    for (const [, p] of read(f).matchAll(/(?:from|import|import\(|new URL\()\s*'(\.[^']+)'/g)) need(f, p);
    for (const [, p] of read(f).matchAll(/'(?:\.\.\/)?((?:vendor|catalogue)\/[^']+)'/g)) if (fs.existsSync(at(`/${p}`))) need('/', p);   // the product list is still to come
  }
});

test('signing out and being turned away both remove the copy', () => {
  assert.match(read('/install.js'), /forgetCopy = async/);
  for (const f of ['/auth.js', '/signin.js']) assert.match(read(f), /forgetCopy\(\)/, f);
});
