// lib/store.mjs against a stand-in for Vercel's storage service, answering the way the @vercel/blob package expects.
// Same file in the Blast Tool and the VDA Tool: change both together.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

const realFetch = globalThis.fetch, env = { ...process.env };
let file = null, n = 0, log = [], meddle = null;

before(() => {
  process.env.BLOB_STORE_ID = 'store_Test123'; process.env.VERCEL_OIDC_TOKEN = 'header.eyJleHAiOjQxMDI0NDQ4MDB9.sig'; process.env.VERCEL_BLOB_RETRIES = '0';
  globalThis.fetch = async (address, o = {}) => {
    const url = new URL(String(address)), h = new Headers(o.headers), method = o.method || 'GET';
    log.push({ method, host: url.host, path: url.pathname, q: Object.fromEntries(url.searchParams), h: Object.fromEntries(h) });
    const refuse = (status, code) => Response.json({ error: { code, message: code } }, { status });
    if (h.get('authorization') !== `Bearer ${process.env.VERCEL_OIDC_TOKEN}`) return refuse(403, 'forbidden');
    if (url.host === 'test123.private.blob.vercel-storage.com') {
      return file ? new Response(file.body, { headers: { etag: `W/${file.etag}` } }) : new Response('', { status: 404 });
    }
    if (method === 'GET') {   // "head"
      const f = file; if (meddle) { meddle(); meddle = null; }
      return f ? Response.json({ url: 'https://x', pathname: 'access/people.json', etag: f.etag, uploadedAt: new Date() }) : refuse(404, 'not_found');
    }
    if (h.get('x-if-match') && h.get('x-if-match') !== file?.etag) return refuse(412, 'precondition_failed');
    if (file && h.get('x-allow-overwrite') !== '1') return refuse(400, 'bad_request');
    file = { body: await new Response(o.body).text(), etag: `"e${++n}"` };
    return Response.json({ url: 'https://x', pathname: 'access/people.json', etag: file.etag });
  };
});
after(() => { globalThis.fetch = realFetch; for (const k of ['BLOB_STORE_ID', 'VERCEL_OIDC_TOKEN', 'VERCEL_BLOB_RETRIES']) if (k in env) process.env[k] = env[k]; else delete process.env[k]; });

test('the private file: create, read, change, and never overwrite someone else\'s change', async () => {
  const { store } = await import('../lib/store.mjs');
  const { Clash } = await import('../lib/errors.mjs');
  const P = 'access/people.json';
  assert.equal(store.ready(), true);
  assert.equal(await store.read(P), null);
  assert.deepEqual(await store.readForChange(P), { data: null, version: null });

  await store.write(P, { v: 1 }, null);
  const put = log.at(-1);
  assert.equal(put.h['x-vercel-blob-access'], 'private');
  assert.equal(put.h['x-allow-overwrite'], '0');
  assert.deepEqual(await store.read(P), { v: 1 });
  assert.equal(log.at(-1).q.cache, '0', 'always the latest copy');
  await assert.rejects(store.write(P, { v: 'mine' }, null), Clash);

  const first = await store.readForChange(P);
  assert.deepEqual(first.data, { v: 1 });
  await store.write(P, { v: 2 }, first.version);
  await assert.rejects(store.write(P, { v: 'mine' }, first.version), Clash);
  assert.deepEqual(await store.read(P), { v: 2 });

  // Changed between "which version is it" and reading it: the save is refused, not lost.
  meddle = () => { file = { body: '{"v":"theirs"}', etag: '"theirs"' }; };
  const late = await store.readForChange(P);
  await assert.rejects(store.write(P, { v: 'mine' }, late.version), Clash);
  assert.deepEqual(await store.read(P), { v: 'theirs' });
});

test('storage trouble is an error, not an empty list', async () => {
  const { store } = await import('../lib/store.mjs');
  const { Clash } = await import('../lib/errors.mjs');
  const works = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 403 });
  await assert.rejects(store.read('access/people.json'));
  await assert.rejects(store.readForChange('access/people.json'));
  await assert.rejects(store.write('access/people.json', {}, '"x"'), (e) => !(e instanceof Clash));
  await assert.rejects(store.write('access/people.json', {}, null), (e) => !(e instanceof Clash));
  globalThis.fetch = works;
});
