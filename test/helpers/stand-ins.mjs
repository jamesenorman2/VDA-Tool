// Stand-ins for the outside world, so the sign-in rules can be tested without Vercel, Google or Supabase.
// Same file in the Blast Tool and the VDA Tool: change both together.
import { createAccess } from '../../lib/access.mjs';
import { createGuard } from '../../lib/guard.mjs';
import { createOld } from '../../lib/old.mjs';
import { Clash } from '../../lib/errors.mjs';
import { toText } from '../../lib/token.mjs';
import { TOOLS } from '../../lib/app.mjs';

export const CLIENT = 'test-client.apps.googleusercontent.com';
export const START = 1800000000;

// Behaves like the private file: versions, "only if unchanged" saves, and it can be switched off.
export function memoryStore() {
  const files = new Map(); let n = 0;
  const check = (s) => { if (s.down) throw new Error('store is down'); };
  return {
    down: false, connected: true, reads: 0, writes: 0, beforeWrite: null,
    ready() { return this.connected; },
    async read(path) { check(this); this.reads++; const f = files.get(path); return f ? JSON.parse(f.text) : null; },
    async readForChange(path) { check(this); const f = files.get(path); this.reads++; return { data: f ? JSON.parse(f.text) : null, version: f ? f.version : null }; },
    async write(path, data, version) {
      check(this);
      const meddle = this.beforeWrite; this.beforeWrite = null; if (meddle) await meddle();
      if ((files.get(path)?.version ?? null) !== version) throw new Clash();
      this.writes++; files.set(path, { text: JSON.stringify(data), version: `v${++n}` });
    },
    peek: (path = 'access/people.json') => { const f = files.get(path); return f ? JSON.parse(f.text) : null; },
    clear: () => files.clear(),
  };
}

// Google and Supabase, near enough. `net.calls` lists every address asked for.
export async function outside() {
  const enc = new TextEncoder(), rsa = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const pair = await crypto.subtle.generateKey({ ...rsa, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const net = {
    calls: [], googleDown: false,
    users: { 'old-admin': 'boss@example.com', 'old-user': 'sam@example.com', 'old-stranger': 'who@example.com' },
    rows: [
      { email: 'Boss@Example.com', role: 'admin', note: null, added_by: null, added_at: '2026-10-01T09:00:00Z' },
      { email: 'sam@example.com', role: 'user', note: 'Team', added_by: 'boss@example.com', added_at: '2026-10-02T09:00:00Z' },
    ],
    async idToken(claims = {}, { kid = 'k1', alg = 'RS256' } = {}) {
      const part = (o) => toText(enc.encode(JSON.stringify(o)));
      const body = `${part({ alg, kid })}.${part({ iss: 'https://accounts.google.com', aud: CLIENT, exp: START + 3600, email_verified: true, ...claims })}`;
      return `${body}.${toText(await crypto.subtle.sign(rsa.name, pair.privateKey, enc.encode(body)))}`;
    },
    async fetch(address, options = {}) {
      const url = String(address); net.calls.push(url);
      if (url === 'https://www.googleapis.com/oauth2/v3/certs') return net.googleDown ? new Response('', { status: 500 }) : Response.json({ keys: [{ kid: 'k1', kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256' }] });
      const who = net.users[(options.headers?.authorization || '').replace('Bearer ', '')];
      if (url.includes('.supabase.co/')) {
        if (!who) return Response.json({ msg: 'bad token' }, { status: 401 });
        const row = net.rows.find((r) => r.email.toLowerCase() === who);
        if (url.endsWith('/auth/v1/user')) return Response.json({ email: who });
        if (url.endsWith('/rpc/my_role')) return Response.json(row ? row.role : null);
        if (url.includes('/allowed_users?')) return Response.json(net.rows);
      }
      throw new Error('Unexpected address: ' + url);
    },
  };
  return net;
}

// One tool, wired to the stand-ins, with a browser's cookie jar.
export async function setUp({ tool = 'blast', store = memoryStore(), net, env = { ACCESS_OWNER: 'owner@example.com' }, time = { now: START } } = {}) {
  net ||= await outside();
  const app = TOOLS[tool], origin = `https://${app.host}`, notes = [];
  const log = { log: (...a) => notes.push(a.join(' ')), error: (...a) => notes.push(a.join(' ')) };
  const now = () => time.now;
  const make = () => createAccess({ app, tools: TOOLS, googleClientId: CLIENT, store, old: createOld({ fetch: net.fetch }), env: { VERCEL_ENV: 'production', ...env }, fetch: net.fetch, now, log });
  const site = {
    app, origin, store, net, time, notes, access: make(), apiCalls: [], apiDown: false,
    restart() { site.access = make(); site.guard = makeGuard(); },       // a fresh server, remembering nothing
    // What the middleware's request to /api/session does.
    async inside(address, options) {
      if (site.apiDown) throw new Error('no answer');
      site.apiCalls.push(String(address));
      return site.access.session(new Request(address, options));
    },
  };
  const makeGuard = () => createGuard({ app, env, now, fetch: site.inside });
  site.guard = makeGuard();
  return site;
}

export function browser(site) {
  const jar = new Map();
  const keep = (r) => { for (const c of r.headers.getSetCookie()) { const [pair, ...rest] = c.split('; '); const at = pair.indexOf('='); if (rest.includes('Max-Age=0')) jar.delete(pair.slice(0, at)); else jar.set(pair.slice(0, at), pair.slice(at + 1)); } };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const b = {
    jar, last: null,
    async page(path) { const r = await site.guard(new Request(site.origin + path, { headers: cookie() ? { cookie: cookie() } : {} })); keep(r); b.last = r; return r.headers.get('x-middleware-next') ? 'opened' : r.status === 302 ? r.headers.get('location').replace(site.origin, '') : r.status; },
    async api(which, method = 'GET', body, headers = {}) {
      const r = await site.access[which](new Request(`${site.origin}/api/${which}`, {
        method, body: body && JSON.stringify(body),
        headers: { ...(cookie() ? { cookie: cookie() } : {}), ...(method === 'GET' ? {} : { origin: site.origin, 'content-type': 'application/json' }), ...headers },
      }));
      keep(r); b.last = r;
      const text = await r.text();
      return { status: r.status, text, ...(text ? JSON.parse(text) : {}) };
    },
    async google(email, claims = {}) {
      await b.api('google');
      const once = new URL(b.last.headers.get('location')).searchParams.get('nonce');
      return b.api('session', 'POST', { google: await site.net.idToken({ email, nonce: once, exp: site.time.now + 3600, ...claims }) });
    },
  };
  return b;
}
