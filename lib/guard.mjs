// What middleware.js does before any page is served: is this a signed-in person who is still on the list?
// Most requests are settled here from the cookie alone. When the last look at the list is getting old, it asks this
// site's own /api/session, which can read the list and sends back a fresh cookie.
// Same file in the Blast Tool and the VDA Tool: change both together.
import { unseal, cookieFrom, CHECK_EVERY, GRACE } from './token.mjs';

export function createGuard({ app, env = {}, fetch: send = fetch, now = () => Math.floor(Date.now() / 1000) }) {
  // Only the public half of the key is ever here. It is learnt from /api/session; the setting is a spare for when that fails.
  let key = null;
  try { key = env.ACCESS_PUBLIC_KEY ? JSON.parse(env.ACCESS_PUBLIC_KEY) : null; } catch { /* learn it instead */ }

  // Which address to ask: this one, if it really is one of ours. (Asking anywhere else would trust a stranger's answer.)
  const ours = [app.host, env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL];
  const home = (url) => (!env.VERCEL_ENV || ours.includes(url.host) ? url.origin : `https://${app.host}`);

  const reply = (status, headers, cookie) => {
    const h = new Headers(headers);
    if (cookie) h.append('set-cookie', cookie);
    return new Response(null, { status, headers: h });
  };
  const pass = (cookie) => reply(200, { 'x-middleware-next': '1' }, cookie);

  return async function guard(request) {
    const url = new URL(request.url);
    const admin = isAdminPath(url.pathname);
    const toLogin = (reason, cookie) => {
      const to = new URL('/login.html', url);
      to.searchParams.set('next', url.pathname + url.search);
      if (reason) to.searchParams.set('reason', reason);
      return reply(302, { location: to.toString(), 'cache-control': 'no-store' }, cookie);
    };

    const token = cookieFrom(request, app.cookie);
    if (!token) return toLogin();
    const seen = await unseal(token, { key, kind: 's', app: app.id, now: now() });
    if (seen.state === 'bad' || seen.state === 'expired') return toLogin('expired');
    if (seen.state === 'ok' && !admin && now() - seen.facts.c < CHECK_EVERY) return pass();

    // The visitor's own cookies go along, so the answer is about them.
    let status = 0, said = {}, cookie = null;
    try {
      const r = await send(`${home(url)}/api/session${admin ? '?fresh=1' : ''}`, {
        headers: { cookie: request.headers.get('cookie') }, redirect: 'manual', signal: AbortSignal.timeout(9000),
      });
      said = await r.json();
      status = r.status; cookie = r.headers.get('set-cookie');
      if (said.key) key = said.key;
    } catch { status = 0; }

    if (status === 200 && said.email) {
      if (!admin || (said.role === 'admin' && !said.stale)) return pass(cookie);
      if (!said.stale) return toLogin('admin_only', cookie);
    }
    if (status === 401) return toLogin(said.reason === 'removed' ? 'not_allowed' : 'expired', cookie);
    // The check itself is not working. A genuine cookie still opens the tool for a while, but never the admin page.
    if (seen.state === 'ok' && !admin && now() - seen.facts.c < GRACE) return pass();
    return new Response('The sign-in check is not working just now. Please try again in a few minutes.', {
      status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    });
  };
}

// "/%61dmin.html" and "//admin.html" are the admin page too.
export function isAdminPath(path) {
  let p = path;
  try { p = decodeURIComponent(path); } catch { /* use it as it came */ }
  return p.replace(/^\/+/, '/').toLowerCase().startsWith('/admin');
}
