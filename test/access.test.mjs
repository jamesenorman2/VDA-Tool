// The sign-in rules, tested with stand-ins for storage, Google and Supabase.
// Same file in the Blast Tool and the VDA Tool: change both together.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setUp, browser, memoryStore, outside, START } from './helpers/stand-ins.mjs';
import { localPath } from '../lib/access.mjs';
import { makeKey, seal, toText, readJson } from '../lib/token.mjs';

const MIN = 60, DAY = 86400;
const linkIn = (made, i = 0) => made.links[i].url.split('#link=')[1];

// A site with an owner, one other administrator and one user, plus the owner's signed-in browser.
async function ready(options) {
  const site = await setUp(options);
  const boss = browser(site);
  assert.equal((await boss.google('owner@example.com')).status, 200);
  assert.equal((await boss.api('people', 'POST', { action: 'add', email: 'Second@Example.com', role: 'admin' })).status, 200);
  assert.equal((await boss.api('people', 'POST', { action: 'add', email: 'user@example.com', note: 'Team' })).status, 200);
  return { site, boss };
}
async function byLink(site, boss, email) {
  const b = browser(site);
  const { made } = await boss.api('people', 'POST', { action: 'link', email });
  const r = await b.api('session', 'POST', { link: linkIn(made) });
  assert.equal(r.status, 200, r.error);
  return b;
}

test('nobody gets in without signing in', async () => {
  const { site } = await ready();
  const b = browser(site);
  assert.equal(await b.page('/'), '/login.html?next=%2F');
  assert.equal(await b.page('/map.html?a=1'), '/login.html?next=%2Fmap.html%3Fa%3D1');
  assert.equal(await b.page('/admin.html'), '/login.html?next=%2Fadmin.html');
  assert.equal((await b.api('session')).reason, 'none');
  assert.equal((await b.api('people')).status, 401);
});

test('Google: someone on the list gets in, and stays in', async () => {
  const { site, boss } = await ready();
  assert.equal(await boss.page('/'), 'opened');
  assert.equal(await boss.page('/admin.html'), 'opened');
  const b = browser(site);
  const r = await b.google('User@example.com');
  assert.deepEqual([r.status, r.email, r.role], [200, 'user@example.com', 'user']);
  const c = b.last.headers.getSetCookie().find((x) => x.startsWith(site.app.cookie + '='));
  for (const part of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', `Max-Age=${90 * DAY}`]) assert.ok(c.includes(part), part);
  assert.equal(await b.page('/'), 'opened');
});

test('Google: refused when not on the list, or when anything about the token is wrong', async () => {
  const { site } = await ready();
  const b = browser(site);
  const no = await b.google('stranger@example.com');
  assert.deepEqual([no.status, no.reason], [403, 'not_allowed']);
  assert.equal(b.jar.has(site.app.cookie), false);
  for (const claims of [{ aud: 'someone-else' }, { iss: 'https://evil.example' }, { nonce: 'old' }, { exp: START - 1 }, { email_verified: false }, { email_verified: 'true' }, { email: undefined }]) {
    const r = await browser(site).google('user@example.com', claims);
    assert.deepEqual([r.status, r.reason], [401, 'google'], JSON.stringify(claims));
  }
  // A real token, altered afterwards, and one that claims to need no signature.
  await b.api('google');
  const once = new URL(b.last.headers.get('location')).searchParams.get('nonce');
  const good = await site.net.idToken({ email: 'stranger@example.com', nonce: once });
  const [h, c, s] = good.split('.');
  const swapped = toText(new TextEncoder().encode(JSON.stringify({ ...readJson(c), email: 'user@example.com' })));
  assert.equal((await b.api('session', 'POST', { google: `${h}.${swapped}.${s}` })).status, 401);
  const none = toText(new TextEncoder().encode(JSON.stringify({ alg: 'none', kid: 'k1' })));
  assert.equal((await b.api('session', 'POST', { google: `${none}.${swapped}.${s}` })).status, 401);
  assert.equal((await b.api('session', 'POST', { google: await site.net.idToken({ email: 'user@example.com', nonce: once }, { kid: 'other' }) })).status, 401);
  // The same good token from a different browser (no matching cookie) is no use.
  const mine = await site.net.idToken({ email: 'user@example.com', nonce: once });
  assert.equal((await browser(site).api('session', 'POST', { google: mine })).status, 401);
  assert.equal((await b.api('session', 'POST', { google: mine })).status, 200);
});

test('Google: off to the right place and back, and only from the main address', async () => {
  const { site } = await ready();
  const b = browser(site);
  await b.api('google');
  const to = new URL(b.last.headers.get('location'));
  assert.equal(to.origin + to.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(to.searchParams.get('redirect_uri'), `${site.origin}/login.html`);
  assert.equal(to.searchParams.get('response_type'), 'id_token');
  assert.match(b.last.headers.getSetCookie()[0], /_g=[\w-]{20,}; Path=\/api\/session; Max-Age=600; HttpOnly; Secure; SameSite=Lax/);
  const other = await site.access.google(new Request('https://some-other-name.vercel.app/api/google?next=/x'));
  assert.equal(other.headers.get('location'), `${site.origin}/login.html?next=%2Fx`);
  assert.equal(other.headers.getSetCookie().length, 0);
  site.net.googleDown = true;
  assert.equal((await browser(site).google('user@example.com')).status, 200, 'Google\'s keys are remembered');
  site.restart();
  assert.equal((await browser(site).google('user@example.com')).reason, 'google_down');
});

test('links: work once, for the right person, in the right tool', async () => {
  const { site, boss } = await ready();
  const { made } = await boss.api('people', 'POST', { action: 'link', email: 'user@example.com' });
  assert.equal(made.links.length, 1);
  assert.ok(made.links[0].url.startsWith(`${site.origin}/login.html#link=`));
  assert.equal(made.until, START + 7 * DAY);
  const b = browser(site);
  const r = await b.api('session', 'POST', { link: linkIn(made) });
  assert.deepEqual([r.status, r.email, r.role], [200, 'user@example.com', 'user']);
  assert.equal(await b.page('/'), 'opened');
  assert.deepEqual([(await browser(site).api('session', 'POST', { link: linkIn(made) })).reason], ['link_used']);
  assert.ok(site.store.peek().people.find((p) => p.email === 'user@example.com').seen[site.app.id]);
});

test('links: only the newest works, they run out, and altered ones are refused', async () => {
  const { site, boss } = await ready();
  const make = async () => linkIn((await boss.api('people', 'POST', { action: 'link', email: 'user@example.com' })).made);
  const first = await make(), second = await make();
  assert.equal((await browser(site).api('session', 'POST', { link: first })).reason, 'link_used');
  assert.equal((await browser(site).api('session', 'POST', { link: second })).status, 200);
  const third = await make();
  const [id, body, sig] = third.split('.');
  const altered = toText(new TextEncoder().encode(JSON.stringify({ ...readJson(body), e: 'owner@example.com' })));
  assert.equal((await browser(site).api('session', 'POST', { link: `${id}.${altered}.${sig}` })).reason, 'link_bad');
  assert.equal((await browser(site).api('session', 'POST', { link: third.slice(0, -5) })).reason, 'link_bad');
  assert.equal((await browser(site).api('session', 'POST', { link: 'nonsense' })).reason, 'link_bad');
  site.time.now += 7 * DAY + 1;
  assert.equal((await browser(site).api('session', 'POST', { link: third })).reason, 'link_expired');
});

test('links: two people pressing at the same moment cannot both get in', async () => {
  const { site, boss } = await ready();
  const { made } = await boss.api('people', 'POST', { action: 'link', email: 'user@example.com' });
  const all = await Promise.all([1, 2, 3].map(() => browser(site).api('session', 'POST', { link: linkIn(made) })));
  assert.deepEqual(all.map((r) => r.status).sort(), [200, 410, 410]);
});

test('a link is not a cookie, a cookie is not a link, and one tool\'s are no use in the other', async () => {
  const store = memoryStore(), net = await outside(), time = { now: START };
  const { site, boss } = await ready({ store, net, time });
  const vda = await setUp({ tool: 'vda', store, net, time });
  const { made } = await boss.api('people', 'POST', { action: 'link', email: 'user@example.com', tools: ['blast', 'vda'] });
  assert.deepEqual(made.links.map((l) => new URL(l.url).host), ['blast-tool-one.vercel.app', 'vda-tool.vercel.app']);
  const b = browser(site), v = browser(vda);
  assert.equal((await b.api('session', 'POST', { link: linkIn(made, 1) })).reason, 'link_bad');
  assert.equal((await v.api('session', 'POST', { link: linkIn(made, 1) })).status, 200);
  assert.equal((await b.api('session', 'POST', { link: linkIn(made, 0) })).status, 200);
  assert.equal(await v.page('/'), 'opened');
  // Swap the cookies over, and try a link as a cookie.
  const x = browser(vda); x.jar.set(vda.app.cookie, b.jar.get(site.app.cookie));
  assert.match(String(await x.page('/')), /reason=expired/);
  const y = browser(site); y.jar.set(site.app.cookie, linkIn((await boss.api('people', 'POST', { action: 'link', email: 'user@example.com' })).made));
  assert.match(String(await y.page('/')), /reason=expired/);
  assert.equal((await y.api('session', 'POST', { link: b.jar.get(site.app.cookie) })).reason, 'link_bad');
  // One list: removing someone in one tool removes them from the other.
  await boss.api('people', 'POST', { action: 'remove', email: 'user@example.com' });
  time.now += 16 * MIN;
  assert.match(String(await v.page('/')), /reason=not_allowed/);
});

test('someone removed is out within 15 minutes, even with a page open', async () => {
  const { site, boss } = await ready();
  const b = await byLink(site, boss, 'user@example.com');
  await boss.api('people', 'POST', { action: 'remove', email: 'user@example.com' });
  site.time.now += 16 * MIN;
  assert.equal(await b.page('/'), '/login.html?next=%2F&reason=not_allowed');
  const r = await b.api('session');
  assert.equal(r.status, 401);
  assert.equal(b.jar.has(site.app.cookie), false, 'the cookie is cleared');
  // Straight after being removed, trying the admin page signs them out there and then.
  const c = await byLink(site, boss, 'second@example.com');
  assert.equal(await c.page('/admin.html'), 'opened');
  await boss.api('people', 'POST', { action: 'remove', email: 'second@example.com' });
  assert.match(String(await c.page('/admin.html')), /reason=not_allowed/);
  assert.equal(c.jar.has(site.app.cookie), false, 'and the cookie goes at once');
  // Added again later: the old cookie still does not work, but signing in again does.
  const old = browser(site); old.jar.set(site.app.cookie, (await byLinkCookie(site, boss)));
  await boss.api('people', 'POST', { action: 'remove', email: 'again@example.com' });
  site.time.now += 5;
  await boss.api('people', 'POST', { action: 'add', email: 'again@example.com' });
  site.time.now += 16 * MIN;
  assert.match(String(await old.page('/')), /reason=expired/);
  assert.equal(await (await byLink(site, boss, 'again@example.com')).page('/'), 'opened');
});
async function byLinkCookie(site, boss) {
  await boss.api('people', 'POST', { action: 'add', email: 'again@example.com' });
  return (await byLink(site, boss, 'again@example.com')).jar.get(site.app.cookie);
}

test('sign out, and sign out everywhere', async () => {
  const { site, boss } = await ready();
  const phone = await byLink(site, boss, 'user@example.com'), laptop = await byLink(site, boss, 'user@example.com');
  assert.equal((await phone.api('session', 'DELETE')).status, 200);
  assert.equal(phone.jar.size, 0);
  assert.equal(await laptop.page('/'), 'opened');
  await boss.api('people', 'POST', { action: 'signout', email: 'user@example.com' });
  site.time.now += 16 * MIN;
  assert.match(String(await laptop.page('/')), /reason=expired/);
  assert.equal(await (await byLink(site, boss, 'user@example.com')).page('/'), 'opened');
  // The administrator can do it to their own account too, and has to sign in again.
  await boss.api('people', 'POST', { action: 'signout', email: 'second@example.com' });
  site.time.now += 2;
  const second = await byLink(site, boss, 'second@example.com');
  await second.api('people', 'POST', { action: 'signout', email: 'second@example.com' });
  assert.match(String(await second.page('/admin.html')), /reason=expired/);
});

test('a visit renews the 90 days; no visit for 90 days means signing in again', async () => {
  const { site, boss } = await ready();
  const b = await byLink(site, boss, 'user@example.com');
  for (let i = 0; i < 4; i++) { site.time.now += 60 * DAY; assert.equal(await b.page('/'), 'opened', `visit ${i}`); }
  site.time.now += 91 * DAY;
  assert.match(String(await b.page('/')), /reason=expired/);
});

test('admin pages and changes are for administrators only', async () => {
  const { site, boss } = await ready();
  const b = await byLink(site, boss, 'user@example.com');
  for (const path of ['/admin.html', '/admin.js', '/admin', '//admin.html', '/%61dmin.html', '/Admin.html']) assert.match(String(await b.page(path)), /reason=admin_only/, path);
  assert.equal((await b.api('people')).reason, 'admin_only');
  for (const action of ['add', 'role', 'remove', 'signout', 'link']) assert.equal((await b.api('people', 'POST', { action, email: 'user@example.com', role: 'admin' })).status, 403, action);
  assert.equal(site.store.peek().people.find((p) => p.email === 'user@example.com').role, 'user');
  // Made an administrator: it reaches them on the next admin page. Unmade: it stops there and then.
  await boss.api('people', 'POST', { action: 'role', email: 'user@example.com', role: 'admin' });
  assert.equal(await b.page('/admin.html'), 'opened');
  await boss.api('people', 'POST', { action: 'role', email: 'user@example.com', role: 'user' });
  assert.match(String(await b.page('/admin.html')), /reason=admin_only/);
  assert.equal(await b.page('/'), 'opened');
});

test('changing the list', async () => {
  const { site, boss } = await ready();
  const post = (body) => boss.api('people', 'POST', body);
  assert.equal((await post({ action: 'add', email: 'USER@example.com ' })).reason, 'already');
  for (const email of ['', 'nope', 'a@b', '<b>@x.com', 'a b@x.com', 'a@x.com,b@x.com']) assert.equal((await post({ action: 'add', email })).reason, 'email', email);
  assert.equal((await post({ action: 'remove', email: 'nobody@example.com' })).reason, 'gone');
  assert.equal((await post({ action: 'remove', email: 'owner@example.com' })).reason, 'fixed');
  assert.equal((await post({ action: 'role', email: 'owner@example.com', role: 'user' })).reason, 'fixed');
  assert.equal((await post({ action: 'dance', email: 'user@example.com' })).reason, 'action');
  assert.equal((await post({ action: 'link', email: 'user@example.com', tools: ['constructor'] })).reason, 'tools');
  const list = await boss.api('people');
  assert.deepEqual(list.people.map((p) => [p.email, p.role, p.fixed]), [['owner@example.com', 'admin', true], ['second@example.com', 'admin', false], ['user@example.com', 'user', false]]);
  assert.equal(list.people[2].note, 'Team');
  assert.equal(list.people[2].by, 'owner@example.com');
  // The second administrator cannot remove the owner or themselves, so there is always someone in charge.
  const second = await byLink(site, boss, 'second@example.com');
  assert.equal((await second.api('people', 'POST', { action: 'remove', email: 'owner@example.com' })).reason, 'fixed');
  assert.equal((await second.api('people', 'POST', { action: 'remove', email: 'second@example.com' })).reason, 'fixed');
  assert.equal((await second.api('people', 'POST', { action: 'remove', email: 'user@example.com' })).status, 200);
});

test('two changes at the same moment are both kept', async () => {
  const { site, boss } = await ready();
  const other = await byLink(site, boss, 'second@example.com');
  const all = await Promise.all([
    boss.api('people', 'POST', { action: 'add', email: 'a@example.com' }), other.api('people', 'POST', { action: 'add', email: 'b@example.com' }),
    boss.api('people', 'POST', { action: 'add', email: 'c@example.com' }), other.api('people', 'POST', { action: 'role', email: 'user@example.com', role: 'admin' }),
  ]);
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200]);
  const now = site.store.peek().people;
  for (const e of ['a@example.com', 'b@example.com', 'c@example.com']) assert.ok(now.find((p) => p.email === e), e);
  assert.equal(now.find((p) => p.email === 'user@example.com').role, 'admin');
  // An administrator removed while making a change does not get to make it.
  site.store.beforeWrite = () => boss.api('people', 'POST', { action: 'remove', email: 'second@example.com' });
  assert.equal((await other.api('people', 'POST', { action: 'add', email: 'late@example.com' })).reason, 'admin_only');
  assert.equal(site.store.peek().people.some((p) => p.email === 'late@example.com'), false);
});

test('if the list cannot be read, people already signed in carry on, but nothing else works', async () => {
  const { site, boss } = await ready();
  const b = await byLink(site, boss, 'user@example.com');
  assert.equal(await b.page('/'), 'opened');
  assert.equal(await boss.page('/'), 'opened');
  site.store.down = true;
  site.time.now += 2 * DAY;
  assert.equal(await b.page('/'), 'opened');
  assert.equal((await b.api('session')).stale, true);
  assert.equal(await boss.page('/admin.html'), 503);
  assert.equal((await boss.api('people')).status, 503);
  assert.equal((await browser(site).google('user@example.com')).reason, 'unavailable');
  assert.match(String(await browser(site).page('/')), /^\/login\.html/);
  site.time.now += 29 * DAY;
  assert.equal(await b.page('/'), 503, 'not for ever');
  site.store.down = false;
  assert.equal(await b.page('/'), 'opened');
});

test('a server that has just started: asks once, and with the spare key works even when storage is down', async () => {
  const { site, boss } = await ready();
  const b = await byLink(site, boss, 'user@example.com');
  site.restart(); site.store.down = true;
  assert.equal(await b.page('/'), 503, 'cannot tell who this is, so says try again');
  assert.equal(b.jar.has(site.app.cookie), true, 'and does not sign them out');
  for (let i = 0; i < 20; i++) assert.equal(await b.page('/'), 503);
  site.store.down = false;
  assert.equal(await b.page('/'), 'opened');
  const calls = site.apiCalls.length;
  assert.equal(await b.page('/'), 'opened');
  assert.equal(site.apiCalls.length, calls, 'the second page needed no question');

  const { key } = site.store.peek();
  const spare = await setUp({ store: site.store, net: site.net, time: site.time, env: { ACCESS_PUBLIC_KEY: JSON.stringify({ id: key.id, public: key.public }) } });
  spare.store.down = true; spare.apiDown = true; spare.time.now += DAY;
  const c = browser(spare); c.jar.set(spare.app.cookie, b.jar.get(site.app.cookie));
  assert.equal(await c.page('/'), 'opened');
  assert.equal(await c.page('/admin.html'), 503);
  spare.apiDown = false;
  assert.equal(await c.page('/'), 'opened');
});

test('the guard only ever asks this site who someone is', async () => {
  const { site, boss } = await ready();
  const { createGuard } = await import('../lib/guard.mjs');
  for (const [host, asked] of [[site.app.host, site.app.host], ['mine-abc123.vercel.app', 'mine-abc123.vercel.app'], ['evil.example', site.app.host]]) {
    const calls = [];
    const guard = createGuard({ app: site.app, env: { VERCEL_ENV: 'production', VERCEL_URL: 'mine-abc123.vercel.app' }, now: () => site.time.now, fetch: async (u) => { calls.push(new URL(u).host); return Response.json({}, { status: 500 }); } });
    await guard(new Request(`https://${host}/`, { headers: { cookie: `${site.app.cookie}=${boss.jar.get(site.app.cookie)}` } }));
    assert.deepEqual(calls, [asked], host);
  }
});

test('strangers cannot use up the month\'s reads', async () => {
  const { site } = await ready();
  site.restart();
  const before = site.store.reads;
  for (let i = 0; i < 50; i++) { const b = browser(site); await b.page('/'); await b.api('session'); await b.api('people'); await b.api('google'); }
  assert.equal(site.store.reads, before, 'no cookie, no reads');
  const madeUp = await makeKey();
  for (let i = 0; i < 200; i++) {
    const b = browser(site);
    b.jar.set(site.app.cookie, await seal({ t: 's', a: site.app.id, e: 'owner@example.com', r: 'admin', b: START, c: START, x: START + DAY }, madeUp));
    assert.match(String(await b.page('/')), /reason=expired/);
    assert.equal((await b.api('people')).status, 401);
    assert.equal((await b.api('session', 'POST', { link: `${madeUp.id}.e30.AAAA` })).status, 400);
  }
  assert.ok(site.store.reads - before <= 6, `${site.store.reads - before} reads`);
  for (let i = 0; i < 60; i++) await browser(site).google('stranger@example.com');
  assert.ok(site.store.reads - before <= 26, `${site.store.reads - before} reads`);
});

test('nor can someone holding an old link', async () => {
  const { site, boss } = await ready();
  const { made } = await boss.api('people', 'POST', { action: 'link', email: 'user@example.com' });
  assert.equal((await browser(site).api('session', 'POST', { link: linkIn(made) })).status, 200);
  const before = site.store.reads;
  for (let i = 0; i < 200; i++) assert.equal((await browser(site).api('session', 'POST', { link: linkIn(made) })).reason, 'link_used');
  assert.ok(site.store.reads - before <= 20, `${site.store.reads - before} reads`);
  // A new link still works straight away, however many times the old one was tried.
  assert.equal(await (await byLink(site, boss, 'user@example.com')).page('/'), 'opened');
});

test('a signed-in person costs at most one read every 15 minutes', async () => {
  const { site, boss } = await ready();
  const b = await byLink(site, boss, 'user@example.com');
  const before = site.store.reads;
  for (let minute = 0; minute < 120; minute++) { site.time.now += MIN; assert.equal(await b.page('/'), 'opened'); await b.api('session'); }
  assert.ok(site.store.reads - before <= 8, `${site.store.reads - before} reads in two hours`);
});

test('changes are only accepted from the site itself, in the expected form', async () => {
  const { site, boss } = await ready();
  const add = { action: 'add', email: 'x@example.com' };
  assert.equal((await boss.api('people', 'POST', add, { origin: 'https://evil.example' })).reason, 'elsewhere');
  assert.equal((await boss.api('people', 'POST', add, { origin: '' })).reason, 'elsewhere');
  assert.equal((await boss.api('session', 'DELETE', undefined, { origin: 'https://evil.example' })).reason, 'elsewhere');
  assert.equal((await boss.api('people', 'POST', add, { 'content-type': 'text/plain' })).reason, 'unreadable');
  assert.equal((await boss.api('people', 'POST', { ...add, note: 'x'.repeat(20000) })).reason, 'too_big');
  assert.equal((await boss.api('people', 'PUT', add)).reason, 'method');
  assert.equal((await browser(site).api('session', 'POST', {})).reason, 'nothing');
  assert.equal(site.store.peek().people.length, 3);
});

test('the private half of the key never leaves the server', async () => {
  const { site, boss } = await ready();
  const b = await byLink(site, boss, 'user@example.com');
  const secret = site.store.peek().key.private.d;
  assert.ok(secret.length > 30);
  const said = [await boss.api('session'), await boss.api('people'), await b.api('people'), await b.api('session'), await browser(site).api('session'), await boss.api('people', 'POST', { action: 'link', email: 'user@example.com' }), await boss.api('people', 'POST', { action: 'nope', email: 'user@example.com' })];
  for (const r of said) { assert.equal(r.text.includes(secret), false); assert.equal(r.text.includes('"d"'), false); assert.equal(r.text.includes('private'), false); }
  assert.equal(site.notes.join('\n').includes(secret), false);
  assert.equal((await b.api('people')).text.includes('second@example.com'), false, 'nor does the list go to anyone but administrators');
});

test('changeover: an administrator\'s old sign-in brings the list across, once', async () => {
  const site = await setUp({ env: {} });
  const early = await browser(site).google('boss@example.com');
  assert.equal(early.reason, 'not_ready');
  assert.match(early.error, /administrator, sign in the old way/, 'and says what to do');
  assert.equal((await browser(site).api('session', 'POST', { old: 'old-user' })).reason, 'not_ready');
  assert.equal(site.store.peek(), null, 'nothing is saved until an administrator comes');
  const boss = browser(site);
  const r = await boss.api('session', 'POST', { old: 'old-admin' });
  assert.deepEqual([r.status, r.email, r.role], [200, 'boss@example.com', 'admin']);
  assert.ok(site.notes.includes('List of people set up: 2 people, 1 administrators.'));
  assert.equal(site.notes.join().includes('@'), false, 'no addresses in the log');
  const { people } = await boss.api('people');
  assert.deepEqual(people.map((p) => [p.email, p.role, p.note, p.by, p.added]), [['boss@example.com', 'admin', '', '', '2026-10-01'], ['sam@example.com', 'user', 'Team', 'boss@example.com', '2026-10-02']]);
  // Later changes stay: the old list is not read again.
  await boss.api('people', 'POST', { action: 'add', email: 'new@example.com' });
  site.restart();
  assert.equal((await browser(site).api('session', 'POST', { old: 'old-user' })).status, 200);
  assert.equal((await browser(site).api('session', 'POST', { old: 'old-stranger' })).reason, 'not_allowed');
  assert.equal((await browser(site).api('session', 'POST', { old: 'made-up' })).reason, 'old_expired');
  assert.equal(site.store.peek().people.length, 3);
  assert.equal((await browser(site).google('boss@example.com')).status, 200);
});

test('changeover: both tools can be first at the same moment', async () => {
  const store = memoryStore(), net = await outside(), time = { now: START };
  const a = await setUp({ store, net, time, env: {} }), v = await setUp({ tool: 'vda', store, net, time, env: {} });
  const ba = browser(a), bv = browser(v);
  const both = await Promise.all([ba.api('session', 'POST', { old: 'old-admin' }), bv.api('session', 'POST', { old: 'old-admin' })]);
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  time.now += 16 * MIN;
  assert.equal(await ba.page('/'), 'opened');
  assert.equal(await bv.page('/'), 'opened');
  assert.equal(store.peek().people.length, 2);
});

test('before the storage is connected it says so, and if the list is ever lost the owner can start again', async () => {
  const { site, boss } = await ready();
  site.store.connected = false;
  assert.equal((await browser(site).google('owner@example.com')).reason, 'not_ready');
  assert.equal((await browser(site).api('session')).ready, false);
  site.store.connected = true;
  site.store.clear();
  site.time.now += 16 * MIN;
  assert.match(String(await boss.page('/')), /reason=expired/);
  assert.equal((await browser(site).google('user@example.com')).reason, 'not_ready');
  const again = browser(site);
  assert.equal((await again.google('owner@example.com')).role, 'admin');
  assert.equal(await again.page('/admin.html'), 'opened');
  assert.equal(site.store.peek().people.length, 1);
});

test('only pages of this site can be asked for after signing in', () => {
  for (const [ask, get] of [['/map.html?x=1', '/map.html?x=1'], ['//evil.com', '/'], ['/\\evil.com', '/'], ['https://evil.com/a', '/'], ['javascript:alert(1)', '/'], [null, '/'], ['', '/']]) assert.equal(localPath(ask), get, String(ask));
});
