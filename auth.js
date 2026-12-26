// The "you@example.com · Admin · Sign out" line at the top of each page. It only shows who is signed in:
// middleware.js decides who may open a page, and api/ checks every change.
(function () {
  'use strict';

  async function session() {
    try { var r = await fetch('/api/session', { cache: 'no-store' }); return r.ok ? await r.json() : null; } catch (e) { return null; }
  }
  async function signOut() {
    try { localStorage.removeItem('sb-rabgawsevqkcdpbxzgak-auth-token'); } catch (e) { /* old way: or signin.js would sign them back in */ }
    try { await fetch('/api/session', { method: 'DELETE' }); } catch (e) { alert('Could not sign out: no connection.'); return; }
    if (window.forgetCopy) await forgetCopy();
    location.href = '/login.html';
  }

  async function mountBadge() {
    var el = document.getElementById('vdaUser');
    if (!el) return;
    var me = await session();
    if (!me) return;
    // Links to the administrator's own handbook and notes: nobody else can open those, so nobody else is shown them.
    if (me.role === 'admin') document.querySelectorAll('[data-owner]').forEach(function (n) { n.hidden = false; });
    el.textContent = '';
    var who = document.createElement('span'); who.className = 'vda-who'; who.textContent = me.email + (me.role === 'admin' ? ' (admin)' : '');
    el.appendChild(who);
    if (me.role === 'admin' && !/^\/admin/.test(location.pathname)) { var a = document.createElement('a'); a.href = '/admin.html'; a.className = 'navlink'; a.textContent = 'Admin'; el.appendChild(a); }
    var b = document.createElement('button'); b.type = 'button'; b.textContent = 'Sign out'; b.onclick = signOut; el.appendChild(b);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountBadge); else mountBadge();

  window.VDA_AUTH = { session: session, signOut: signOut };
})();
