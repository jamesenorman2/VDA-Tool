// The sign-in page. Same file in the Blast Tool and the VDA Tool: change both together.
// Ways in: Google, or a one-time link the administrator sends. The link's secret comes after the "#", which browsers never
// send to the server, and it is only used when the button is pressed, so email scanners that open links do not use it up.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var OLD_URL = 'https://rabgawsevqkcdpbxzgak.supabase.co', OLD_SAVED = 'sb-rabgawsevqkcdpbxzgak-auth-token';   // old way
  var OLD_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJhYmdhd3NldnFrY2RwYnh6Z2FrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ5MTEwNTksImV4cCI6MjExMDQ4NzA1OX0._KgqB_MBSIZIrvHxAg6eJ5Bx5pmNvz4zshOZeeNJQVc';
  var REASONS = {
    expired: 'Your sign-in has ended. Please sign in again.',
    not_allowed: 'That account is no longer on the list of people who can use this tool.',
    admin_only: 'That page is for administrators only.',
    main_only: 'Google sign-in only works on the tool’s main address. Use a link here.',
  };

  var params = new URLSearchParams(location.search);
  var back = new URLSearchParams(location.hash.slice(1));
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);   // nothing private stays in the address bar
  var next = localPath(params.get('next'));
  var link = null;

  // Only pages of this site: never "//elsewhere.com" or "/\elsewhere.com".
  function localPath(p) {
    try { var u = new URL(p || '/', location.origin); return u.origin === location.origin ? u.pathname + u.search : '/'; } catch (e) { return '/'; }
  }
  function decode(part) {
    var s = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(s, function (c) { return c.charCodeAt(0); })));
  }

  function say(text, good) { var m = $('msg'); m.textContent = text || ''; m.className = 'msg' + (text ? (good ? ' ok' : ' bad') : ''); }
  function show(id) { ['checking', 'signedIn', 'linkIn', 'signedOut'].forEach(function (x) { $(x).hidden = x !== id; }); }

  async function api(method, body) {
    var r, j = {};
    try {
      r = await fetch('/api/session', { method: method, cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
    } catch (e) { throw new Error('No connection. Check your internet and try again.'); }
    try { j = await r.json(); } catch (e) { /* not from our own server */ }
    if (!r.ok) { var err = new Error(j.error || 'Something went wrong (' + r.status + '). Please try again shortly.'); err.reason = j.reason; throw err; }
    return j;
  }
  async function signIn(body) {
    show('checking'); say('');
    try { await api('POST', body); location.replace(next); return true; } catch (e) {
      say(e.message, false); show('signedOut');
      if (e.reason === 'not_ready') $('oldWay').open = true;   // old way
      return false;
    }
  }

  // ---- one-time links ----
  function offerLink(token) {
    try { $('linkEmail').textContent = decode(token.split('.')[1]).e; } catch (e) { say('That link is not complete. Copy the whole link and try again.', false); show('signedOut'); return; }
    link = token; say(''); show('linkIn');
  }
  $('linkBtn').onclick = function () { signIn({ link: link }); };
  $('linkNo').onclick = function () { link = null; start(); };
  $('pasteForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var m = $('paste').value.match(/#link=([\w.-]+)/);
    if (!m) { say('That does not look like a sign-in link. Copy the whole link from the message you were sent.', false); return; }
    $('paste').value = '';
    offerLink(m[1]);
  });

  // ---- Google ----
  $('googleBtn').onclick = function () { location.href = '/api/google?next=' + encodeURIComponent(next); };

  // ---- the old way (Supabase): temporary, see lib/old.mjs ----
  async function old(path, body, token) {
    var r = await fetch(OLD_URL + path, { method: 'POST', headers: { apikey: OLD_KEY, Authorization: 'Bearer ' + (token || OLD_KEY), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok) throw new Error(j.msg || j.error_description || j.message || 'The old sign-in is not answering.');
    return j;
  }
  // Someone still signed in the old way is moved across without having to do anything.
  async function moveAcross() {
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(OLD_SAVED)); } catch (e) { /* none */ }
    if (!saved || !saved.refresh_token) return false;
    try {
      var fresh = await old('/auth/v1/token?grant_type=refresh_token', { refresh_token: saved.refresh_token });
      saved.access_token = fresh.access_token; saved.refresh_token = fresh.refresh_token;
      localStorage.setItem(OLD_SAVED, JSON.stringify(saved));   // the old one stops working once it has been used
      await api('POST', { old: fresh.access_token });
      localStorage.removeItem(OLD_SAVED);
      location.replace(next);
      return true;
    } catch (e) {
      if (e.reason === 'not_allowed') localStorage.removeItem(OLD_SAVED);
      if (e.reason) say(e.message, false);   // from our own server; if the old way just did not answer, say nothing
      return false;                          // they can still sign in below
    }
  }
  var oldEmail = '';
  $('oldForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    oldEmail = $('oldEmail').value.trim().toLowerCase();
    $('oldSend').disabled = true;
    try {
      if (await old('/rest/v1/rpc/email_allowed', { p_email: oldEmail }) === true) await old('/auth/v1/otp?redirect_to=' + encodeURIComponent(location.origin + '/login.html'), { email: oldEmail, create_user: true });
      say('If ' + oldEmail + ' is on the list, an email with a code is on its way. Check your junk folder too.', true);
      $('oldCodeForm').hidden = false; $('oldCode').focus();
    } catch (err) { say(/rate limit/i.test(err.message) ? 'Too many sign-in emails in the last hour. Use Google, or ask the administrator for a link.' : 'Could not send the email: ' + err.message, false); }
    $('oldSend').disabled = false;
  });
  $('oldCodeForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    try { var s = await old('/auth/v1/verify', { type: 'email', email: oldEmail, token: $('oldCode').value.trim() }); await signIn({ old: s.access_token }); }
    catch (err) { say('That code did not work: ' + err.message + '. Ask for a new email and use the newest code.', false); }
  });

  // ---- what to show ----
  $('continueBtn').onclick = function () { location.replace(next); };
  $('outBtn').onclick = async function () {
    try { localStorage.removeItem(OLD_SAVED); } catch (e) { /* old way */ }
    try { await api('DELETE'); forgetCopy(); say(''); show('signedOut'); } catch (e) { say(e.message, false); }
  };

  async function start() {
    var why = params.get('reason'), text = REASONS[why] || '';
    show('checking');
    try {
      var me = await api('GET');
      if (!text) { location.replace(next); return; }
      if (why === 'admin_only') next = '/'; else text = '';
      $('whoami').textContent = me.email; show('signedIn');
    } catch (e) {
      if (e.reason) forgetCopy();   // turned away: the offline copy goes too (install.js)
      if (e.reason === 'none' || e.reason === 'expired') { if (await moveAcross()) return; } else text = e.message;
      show('signedOut');
    }
    if (text && !$('msg').textContent) say(text, false);
  }

  if (back.get('link')) offerLink(back.get('link'));
  else if (back.get('id_token')) {
    try { next = localPath(decode(back.get('state')).next); } catch (e) { /* the front page will do */ }
    signIn({ google: back.get('id_token') });
  } else if (back.get('access_token')) signIn({ old: back.get('access_token') });   // old way: the link in the old email
  else {
    var wrong = back.get('error');
    if (wrong) params.delete('reason');
    start().then(function () {
      if (!wrong) return;
      say(back.get('error_code') ? 'That emailed link has run out or has already been used. Ask for a new email and type the code instead.'   // old way
        : wrong === 'access_denied' ? 'Sign-in was cancelled.' : 'Google sign-in did not finish. Please try again.', false);
    });
  }
})();
