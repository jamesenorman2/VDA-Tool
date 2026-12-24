// The admin page: who may use the tools. Same file in the Blast Tool and the VDA Tool: change both together.
// Every change goes to /api/access, which checks that the person asking is an administrator.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var day = function (iso) { return iso ? new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''; };
  function say(id, text, good) { var m = $(id); m.textContent = text || ''; m.className = 'msg' + (text ? (good ? ' ok' : ' bad') : ''); }

  var me = '', tools = [];

  async function api(body) {
    var r, j = {};
    try { r = await fetch('/api/access', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' }); }
    catch (e) { throw new Error('No connection. Nothing was changed.'); }
    try { j = await r.json(); } catch (e) { /* not from our own server */ }
    if (r.status === 401) { location.href = '/login.html?next=/admin.html&reason=expired'; throw new Error('Please sign in again.'); }
    if (!r.ok) throw new Error(j.error || 'Something went wrong (' + r.status + '). Please try again shortly.');
    draw(j);
    return j;
  }

  function draw(j) {
    me = j.me; tools = j.tools;
    var sel = $('linkFor');
    if (!sel.options.length) {
      tools.slice().sort(function (a, b) { return b.here - a.here; }).forEach(function (t) { sel.add(new Option(t.name, t.id)); });
      if (tools.length > 1) sel.add(new Option('Both tools', 'all'));
    }
    var rows = j.people.slice().sort(function (a, b) { return a.role === b.role ? a.email.localeCompare(b.email) : a.role === 'admin' ? -1 : 1; });
    $('list').innerHTML = '<thead><tr><th>Email</th><th>Role</th><th>Note</th><th>Last signed in</th><th>Added</th><th>Actions</th></tr></thead><tbody>' + rows.map(function (p) {
      var seen = tools.filter(function (t) { return p.seen[t.id]; }).map(function (t) { return esc(t.name) + ' ' + day(p.seen[t.id]); }).join('<br>');
      var opt = function (v, l) { return '<option value="' + v + '"' + (p.role === v ? ' selected' : '') + '>' + l + '</option>'; };
      return '<tr data-email="' + esc(p.email) + '">' +
        '<td class="who">' + esc(p.email) + (p.email === me ? ' <span class="muted">(you)</span>' : '') + '</td>' +
        '<td data-k="Role"><select aria-label="Role for ' + esc(p.email) + '"' + (p.fixed ? ' disabled' : '') + '>' + opt('user', 'User') + opt('admin', 'Admin') + '</select></td>' +
        '<td data-k="Note">' + (esc(p.note) || '<span class="muted">None</span>') + '</td>' +
        '<td data-k="Last signed in">' + (seen || '<span class="muted">Not yet</span>') + '</td>' +
        '<td data-k="Added" class="muted">' + day(p.added) + (p.by ? ' by ' + esc(p.by) : '') + '</td>' +
        '<td><span class="row"><button type="button" data-act="link">Make a link</button><button type="button" data-act="signout">Sign out everywhere</button>' +
        (p.fixed ? '' : '<button type="button" data-act="remove">Remove</button>') + '</span></td></tr>';
    }).join('') + '</tbody>';
  }

  // Makes a one-time link and a message to send with it.
  async function makeLink(email) {
    var pick = $('linkFor').value;
    var made = (await api({ action: 'link', email: email, tools: pick === 'all' ? tools.map(function (t) { return t.id; }) : [pick] })).made;
    var until = new Date(made.until * 1000).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    var one = made.links.length === 1;
    $('linkOut').value = (one ? 'Here is your sign-in link for the ' + made.links[0].tool + ':\n' + made.links[0].url
      : 'Here are your sign-in links.\n\n' + made.links.map(function (l) { return l.tool + ':\n' + l.url; }).join('\n\n')) +
      '\n\n' + (one ? 'It works' : 'Each works') + ' once, and runs out on ' + until + '. After that you stay signed in on that device.';
    say('linkMsg', 'Ready to send to ' + email + '. Making another one cancels this one.', true);
    $('linkBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  async function busy(button, msg, work) {
    button.disabled = true; say(msg, '');
    try { await work(); } catch (e) { say(msg, e.message, false); }
    button.disabled = false;
  }

  $('addForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var email = $('newEmail').value.trim().toLowerCase();
    busy($('addBtn'), 'addMsg', async function () {
      await api({ action: 'add', email: email, role: $('newRole').value, note: $('newNote').value });
      $('addForm').reset();
      say('addMsg', email + ' added. If they have a Google account with that address they can sign in now. If not, send them the message below.', true);
      await makeLink(email);
    });
  });

  $('list').addEventListener('change', function (e) {
    if (e.target.tagName !== 'SELECT') return;
    var email = e.target.closest('tr').dataset.email, role = e.target.value;
    busy(e.target, 'listMsg', async function () {
      try { await api({ action: 'role', email: email, role: role }); } catch (err) { e.target.value = role === 'admin' ? 'user' : 'admin'; throw err; }
      say('listMsg', email + ' is now ' + (role === 'admin' ? 'an administrator.' : 'a user.') + ' It can take 15 minutes to reach them.', true);
    });
  });

  $('list').addEventListener('click', function (e) {
    var act = e.target.dataset.act; if (!act) return;
    var email = e.target.closest('tr').dataset.email;
    if (act === 'remove' && !confirm('Remove ' + email + '? They lose access to both tools within 15 minutes.')) return;
    if (act === 'signout' && !confirm('Sign ' + email + ' out on every device, in both tools? They will need Google or a new link to get back in.')) return;
    busy(e.target, act === 'link' ? 'linkMsg' : 'listMsg', async function () {
      if (act === 'link') return makeLink(email);
      await api({ action: act, email: email });
      if (act === 'signout' && email === me) { location.href = '/login.html?reason=expired'; return; }
      say('listMsg', email + (act === 'remove' ? ' removed.' : ' signed out everywhere.') + ' It can take 15 minutes to reach every device.', true);
    });
  });

  $('copyBtn').onclick = async function () {
    if (!$('linkOut').value) return;
    try { await navigator.clipboard.writeText($('linkOut').value); say('linkMsg', 'Copied. Paste it into Outlook or Teams.', true); } catch (e) { $('linkOut').select(); }
  };
  if (navigator.share) {
    $('shareBtn').hidden = false;
    $('shareBtn').onclick = function () { if ($('linkOut').value) navigator.share({ text: $('linkOut').value }).catch(function () { /* closed */ }); };
  }

  api().catch(function (e) { say('listMsg', e.message, false); });
})();
