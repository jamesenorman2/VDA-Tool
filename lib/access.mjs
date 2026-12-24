// Who may open the tools. Runs on nothing but this site: the list of people and the signing key are in one private file
// (store.mjs), and each browser holds a signed cookie (token.mjs). Nobody outside is needed, so nothing can go to sleep.
// Same file in the Blast Tool and the VDA Tool: change both together.
//
//   session  GET who am I, POST sign in, DELETE sign out
//   people   the admin page's list: GET it, POST a change
//   google   off to Google and back to login.html
//
// Vercel's free plan allows 10,000 reads of the file a month. So a visitor with no cookie never causes one, and visitors
// with a made-up one are rationed.
import { seal, unseal, makeKey, random, toText, cookieFrom, CHECK_EVERY, KEEP_FOR, GRACE } from './token.mjs';
import { createGoogle } from './google.mjs';
import { Refusal, Clash } from './errors.mjs';

const FILE = 'access/people.json';
const LINK_FOR = 7 * 86400;
const EMAIL = /^[^@\s<>"',;:\\/]+@[^@\s<>"',;:\\/]+\.[^@\s<>"',;:\\/]+$/;
const NOT_LISTED = 'is not on the list of people who can use this tool. Ask the administrator to add it.';

export function createAccess({ app, tools, googleClientId, store, old = null, env = {}, fetch: send = fetch, now = () => Math.floor(Date.now() / 1000), log = console }) {
  const google = createGoogle({ clientId: googleClientId, fetch: send, now });
  const owner = tidy(env.ACCESS_OWNER);   // always an administrator, even if the list is lost
  const strangers = ration(5), signIns = ration(20);

  // ---- the private file ----
  let held = null, reading = null;        // the last copy read, and when

  async function file(maxAge) {
    if (held && now() - held.at < maxAge) return held.data;
    reading ??= store.read(FILE).then((data) => { held = { data, at: now() }; }).finally(() => { reading = null; });
    await reading;
    return held.data;                     // null: nobody has set it up yet
  }

  // Read, alter, save. If someone else saved first, read theirs and alter that instead.
  async function change(alter) {
    for (let tries = 0; tries < 5; tries++) {
      const { data: was, version } = await store.readForChange(FILE);
      const data = was || { v: 1, key: await makeKey(), people: [] };
      const result = alter(data);
      try {
        await store.write(FILE, data, version);
        held = { data, at: now() };
        return { data, result };
      } catch (e) {
        if (!(e instanceof Clash)) throw e;
        await new Promise((r) => setTimeout(r, 40 + Math.random() * 60 * 2 ** tries));
      }
    }
    throw new Refusal(503, 'busy', 'Someone else was changing the list at the same moment. Please try again.');
  }

  const person = (data, email) => data?.people.find((p) => p.email === email);
  // 'admin', 'user' or null. A sign-in from before `since` no longer counts: they were removed, or signed out everywhere.
  function roleOf(data, email, began = now()) {
    const p = person(data, email);
    if (p && began < (p.since || 0)) return null;
    return email === owner ? 'admin' : p ? p.role : null;
  }

  // ---- cookies and links ----
  let spareKey = null;
  try { spareKey = env.ACCESS_PUBLIC_KEY ? JSON.parse(env.ACCESS_PUBLIC_KEY) : null; } catch { /* read it from the file */ }
  const publicKey = () => (held?.data ? { id: held.data.key.id, public: held.data.key.public } : spareKey);

  const cookie = (name, value, maxAge, path = '/') => `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
  const signInCookie = async (facts, key) => cookie(app.cookie, await seal({ ...facts, t: 's', a: app.id, x: now() + KEEP_FOR }, key), KEEP_FOR);
  const noCookie = cookie(app.cookie, '', 0);

  async function open(token, kind) {
    const look = () => unseal(token, { key: publicKey(), kind, app: app.id, now: now() });
    let seen = await look();
    // Signed by a key we do not hold. If we have not read the file yet, do; after that, only so often.
    if (seen.state === 'unknown' && (!held || strangers())) { await file(0); seen = await look(); }
    return seen;
  }

  // The person behind a request's cookie. Looks at the list when the last look is getting old, or when `fresh`.
  async function who(request, fresh) {
    const token = cookieFrom(request, app.cookie);
    if (!token) throw new Refusal(401, 'none', 'You are not signed in.');
    const { state, facts } = await open(token, 's');
    const ended = () => new Refusal(401, 'expired', 'Your sign-in has ended. Please sign in again.');
    if (state !== 'ok') throw ended();
    if (!fresh && now() - facts.c < CHECK_EVERY) return { email: facts.e, role: facts.r };
    let data;
    try { data = await file(fresh ? 0 : 60); } catch (e) {
      log.error('The list could not be read:', e?.name, e?.message);
      if (now() - facts.c < GRACE) return { email: facts.e, role: facts.r, stale: true };
      throw e;
    }
    if (!data) throw ended();
    const role = roleOf(data, facts.e, facts.b);
    if (!role) throw person(data, facts.e) ? ended() : new Refusal(401, 'removed', `${facts.e} ${NOT_LISTED}`);
    return { email: facts.e, role, cookie: await signInCookie({ ...facts, r: role, c: now() }, data.key) };
  }

  // ---- api/session ----
  const session = (request) => answer(async () => {
    if (request.method === 'GET') {
      const me = await who(request, new URL(request.url).searchParams.has('fresh'));
      return reply(200, { email: me.email, role: me.role, stale: me.stale, key: publicKey() }, me.cookie);
    }
    mustBeFromHere(request);
    if (request.method === 'DELETE') return reply(200, { ok: true }, noCookie);
    if (request.method !== 'POST') throw new Refusal(405, 'method', 'Not available.');
    if (!store.ready()) throw new Refusal(503, 'not_ready', 'The new sign-in has not been switched on yet.');
    const body = await readBody(request);
    if (body.link) return useLink(body.link);

    const email = body.google ? await google.email(body.google, cookieFrom(request, `${app.cookie}_g`)) : body.old && old ? await old.email(body.old) : null;
    if (!email) throw new Refusal(400, 'nothing', 'There was nothing to sign in with.');
    let data = await file(signIns() ? 0 : 3600);
    if (!data) data = await begin(email, body.old);
    const role = roleOf(data, email);
    if (!role) throw new Refusal(403, 'not_allowed', `${email} ${NOT_LISTED}`);
    await change((d) => { visited(person(d, email)); }).catch((e) => log.error('Could not note the visit:', e?.name, e?.message));
    return welcome(email, role, data.key);
  });

  async function welcome(email, role, key) {
    return reply(200, { email, role }, await signInCookie({ e: email, r: role, b: now(), c: now() }, key));
  }

  // The very first sign-in: bring the old list across, or start a new one for the owner.
  async function begin(email, oldToken) {
    const people = oldToken ? await old.list(oldToken) : email === owner ? [{ email, role: 'admin', note: '', by: '', added: today(), since: 0 }] : null;
    if (!people?.length) throw new Refusal(403, 'not_ready', `The new sign-in has not been set up yet. ${old ? 'If you are the administrator, sign in the old way (below), just this once.' : 'The administrator needs to sign in first.'}`);
    const { data } = await change((d) => { if (!d.people.length) d.people = people; });
    log.log(`List of people set up: ${data.people.length} people, ${data.people.filter((p) => p.role === 'admin').length} administrators.`);
    return data;
  }

  async function useLink(token) {
    const { state, facts } = await open(token, 'l');
    if (state === 'expired') throw new Refusal(410, 'link_expired', 'That link has run out. Ask the administrator for a new one.');
    if (state !== 'ok') throw new Refusal(400, 'link_bad', 'That link is not complete, or is for a different tool. Copy the whole link and try again.');
    const current = (d) => {
      if (person(d, facts.e)?.links?.[app.id]?.id !== facts.i) throw new Refusal(410, 'link_used', 'That link has already been used, or a newer one has replaced it. Ask the administrator for a new one.');
    };
    if (!signIns()) current(held?.data);  // an old link tried over and over is refused from memory
    const { data, result: role } = await change((d) => {
      const p = person(d, facts.e), role = roleOf(d, facts.e);
      if (!p || !role) throw new Refusal(403, 'not_allowed', `${facts.e} ${NOT_LISTED}`);
      current(d);
      delete p.links[app.id];
      visited(p);
      return role;
    });
    return welcome(facts.e, role, data.key);
  }

  // ---- api/access ----
  const people = (request) => answer(async () => {
    if (request.method !== 'GET') mustBeFromHere(request);
    const me = await who(request, true);
    if (me.stale) throw new Refusal(503, 'unavailable', 'The list cannot be read just now. Please try again in a few minutes.');
    if (me.role !== 'admin') throw new Refusal(403, 'admin_only', 'Only administrators can do this.');
    const fixed = (email) => email === me.email || email === owner;
    const show = (data, extra) => reply(200, {
      me: me.email, tools: Object.values(tools).map(({ id, name }) => ({ id, name, here: id === app.id })), ...extra,
      people: data.people.map((p) => ({ email: p.email, role: roleOf(data, p.email), note: p.note, by: p.by, added: p.added, seen: p.seen || {}, fixed: fixed(p.email) })),
    }, me.cookie);
    if (request.method === 'GET') return show(held.data);
    if (request.method !== 'POST') throw new Refusal(405, 'method', 'Not available.');

    const body = await readBody(request);
    const email = tidy(body.email);
    const role = body.role === 'admin' ? 'admin' : 'user';
    // Every change is checked against the list as it is at that moment, not as it was when the page was opened.
    const edit = (alter) => change((d) => {
      if (roleOf(d, me.email) !== 'admin') throw new Refusal(403, 'admin_only', 'Only administrators can do this.');
      const p = person(d, email);
      if (!p && body.action !== 'add') throw new Refusal(404, 'gone', `${email || 'That person'} is not on the list any more.`);
      return alter(d, p);
    });
    const notFixed = () => { if (fixed(email)) throw new Refusal(409, 'fixed', 'You cannot do this to yourself or to the owner, so that there is always an administrator.'); };

    if (body.action === 'add') {
      if (!EMAIL.test(email) || email.length > 200) throw new Refusal(400, 'email', 'That does not look like an email address.');
      const { data } = await edit((d, p) => {
        if (p) throw new Refusal(409, 'already', `${email} is already on the list.`);
        d.people.push({ email, role, note: String(body.note || '').trim().slice(0, 200), by: me.email, added: today(), since: now() });
      });
      return show(data);
    }
    if (body.action === 'role') { notFixed(); return show((await edit((d, p) => { p.role = role; })).data); }
    if (body.action === 'remove') { notFixed(); return show((await edit((d, p) => { d.people = d.people.filter((x) => x !== p); })).data); }
    if (body.action === 'signout') return show((await edit((d, p) => { p.since = now() + 1; delete p.links; })).data);
    if (body.action === 'link') {
      const wanted = [].concat(body.tools || app.id).filter((id) => Object.hasOwn(tools, id));
      if (!wanted.length) throw new Refusal(400, 'tools', 'Choose which tool the link is for.');
      const x = now() + LINK_FOR;
      const { data, result } = await edit((d, p) => { p.links = { ...p.links }; return wanted.map((id) => (p.links[id] = { id: random(12), x })); });
      const links = await Promise.all(wanted.map(async (id, i) => ({
        tool: tools[id].name, url: `${home(request, tools[id])}/login.html#link=${await seal({ t: 'l', a: id, e: email, i: result[i].id, x }, data.key)}`,
      })));
      return show(data, { made: { email, links, until: x } });
    }
    throw new Refusal(400, 'action', 'Not available.');
  });

  // ---- api/google ----
  const toGoogle = (request) => answer(async () => {
    const url = new URL(request.url);
    const next = localPath(url.searchParams.get('next'));
    // Google only sends people back to the main address, so start from there.
    if (env.VERCEL_ENV === 'preview') return moved('/login.html?reason=main_only');
    if (env.VERCEL_ENV === 'production' && url.host !== app.host) return moved(`https://${app.host}/login.html?next=${encodeURIComponent(next)}`);
    const once = random(16);
    const state = toText(new TextEncoder().encode(JSON.stringify({ next })));
    return moved(google.address({ back: `${home(request, app)}/login.html`, once, state }), cookie(`${app.cookie}_g`, once, 600, '/api/session'));
  });

  // ---- small things ----
  // This tool's own address: the main one when live, or wherever a test copy is running.
  const home = (request, tool) => (env.VERCEL_ENV === 'production' || tool.id !== app.id ? `https://${tool.host}` : new URL(request.url).origin);
  const today = () => new Date(now() * 1000).toISOString().slice(0, 10);
  const visited = (p) => { if (p) p.seen = { ...p.seen, [app.id]: today() }; };

  function ration(perHour) {
    let left = perHour, until = 0;
    return () => { if (now() >= until) { left = perHour; until = now() + 3600; } return left-- > 0; };
  }

  async function answer(work) {
    try { return await work(); } catch (e) {
      const known = e instanceof Refusal;
      if (!known) log.error('Sign-in problem:', e?.name, e?.message);
      const { status, reason, message } = known ? e : new Refusal(503, 'unavailable', 'The sign-in list cannot be read just now. Please try again in a few minutes.');
      return reply(status, { error: message, reason, ready: store.ready(), key: publicKey() }, status === 401 && ['expired', 'removed'].includes(reason) ? noCookie : null);
    }
  }

  return { session, people, google: toGoogle };
}

const tidy = (email) => String(email || '').trim().toLowerCase();

function reply(status, body, cookie) {
  const headers = new Headers({ 'content-type': 'application/json', 'cache-control': 'no-store' });
  if (cookie) headers.append('set-cookie', cookie);
  return new Response(JSON.stringify(body), { status, headers });
}
function moved(to, cookie) {
  const headers = new Headers({ location: to, 'cache-control': 'no-store' });
  if (cookie) headers.append('set-cookie', cookie);
  return new Response(null, { status: 302, headers });
}

// Only pages of this site: never "//elsewhere.com" or "/\elsewhere.com".
export function localPath(path) {
  try { const u = new URL(path || '/', 'https://here.invalid'); return u.host === 'here.invalid' ? u.pathname + u.search : '/'; } catch { return '/'; }
}

// Changes are only accepted from this site's own pages.
function mustBeFromHere(request) {
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || new URL(request.url).host;
  let from = null;
  try { from = new URL(request.headers.get('origin')).host; } catch { /* none given */ }
  if (from !== host) throw new Refusal(403, 'elsewhere', 'That request did not come from this site.');
}

async function readBody(request) {
  const text = /^application\/json\b/i.test(request.headers.get('content-type') || '') ? await request.text() : '';
  if (text.length > 10000) throw new Refusal(413, 'too_big', 'That is too much to read.');
  try { const v = JSON.parse(text); if (v && typeof v === 'object') return v; } catch { /* below */ }
  throw new Refusal(400, 'unreadable', 'That request could not be read.');
}
