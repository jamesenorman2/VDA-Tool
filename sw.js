// Service worker. The tool always comes from the network when there is one, so middleware.js checks every request.
// It also keeps one complete copy on the device, for when there is no connection. The copy is only ever saved by
// someone who is signed in, is thrown away when they sign out or are turned away (forgetCopy in install.js), and
// stops opening 30 days after their last signed-in visit.
const APP = 'vda';
const STAMP = ['/config.js', '/src/version.js'];   // different whenever a new version is live; config.js is only served to signed-in people
const FILES = [
  '/', '/map.html', '/report.html', '/products.html', '/products.css', '/map.css', '/mode.css', '/report.css', '/style.css', '/config.js', '/auth.js', '/install.js',
  '/favicon.ico', '/site.webmanifest', '/icons/favicon.svg', '/icons/icon-180.png', '/icons/icon-192.png',
  '/src/app.js', '/src/autogen-worker.js', '/src/autogen.js', '/src/calibrate.js', '/src/copy.js', '/src/finder.js', '/src/products.js', '/src/productspage.js', '/src/frames.js',
  '/src/geometry/clip.js', '/src/geometry/fillet.js', '/src/geometry/polygon.js', '/src/mapapp.js', '/src/maths.js',
  '/src/model.js', '/src/osm.js', '/src/panel.js', '/src/profile.js', '/src/quickentry.js', '/src/report.js', '/src/routelink.js',
  '/src/sketch.js', '/src/store.js', '/src/summary.js', '/src/theme.js', '/src/version.js', '/src/wordtemplate.js',
  '/vendor/docx-8.5.0/docx.umd.js', '/vendor/jszip-3.10.1/jszip.min.js', '/vendor/maplibre-gl-4.7.1/maplibre-gl.css',
  '/vendor/maplibre-gl-4.7.1/maplibre-gl.js', '/vendor/pdfjs-3.11.174/pdf.min.js',
  '/vendor/pdfjs-3.11.174/pdf.worker.min.js',
];

const SHELL = `${APP}-offline-v2`, COPIES = `${APP}-copy-`, NOTE = '/copy-note';
const KEEP = ['/offline.html', '/icons/icon-192.png'];
const DAYS = 30;       // without a signed-in visit in this long, the copy no longer opens
const SLOW = 6000;     // a page that has not arrived by then comes from the copy
const fromCopy = new Set();   // open pages that came from the copy, so all their files do too

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(KEEP)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && !k.startsWith(COPIES)).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

/** What is known about the saved copy: { name, stamp, checked }, or null if there is none that may be used. */
async function note() {
  const saved = await (await caches.open(SHELL)).match(NOTE);
  const n = saved && await saved.json();
  return n && Date.now() - n.checked < DAYS * 864e5 && await caches.has(n.name) ? n : null;
}
const writeNote = async (n) => (await caches.open(SHELL)).put(NOTE, new Response(JSON.stringify(n)));

// Asks as the signed-in person. Being sent to the sign-in page is a redirect, which counts as a failure here.
async function get(path) {
  const r = await fetch(path, { cache: 'no-cache', credentials: 'same-origin', redirect: 'manual' });
  if (!r.ok || r.type !== 'basic') throw new Error(`${path}: ${r.status}`);
  return r;
}
const stampNow = async () => (await Promise.all(STAMP.map(async (p) => (await get(p)).text()))).join('\n');

let saving = null;
/** Saves the whole tool, all or nothing, and only when it has changed since the last copy. */
function save() {
  saving ??= (async () => {
    const stamp = await stampNow(), had = await note();
    if (had?.stamp === stamp) return writeNote({ ...had, checked: Date.now() });
    const name = COPIES + Date.now(), copy = await caches.open(name), todo = [...FILES];
    try {
      await Promise.all([1, 2, 3, 4].map(async () => { while (todo.length) { const p = todo.shift(); await copy.put(p, await get(p)); } }));
      if (await stampNow() !== stamp) throw new Error('a new version went live half-way');
      await writeNote({ name, stamp, checked: Date.now() });
    } catch (e) { await caches.delete(name); throw e; }
    for (const k of await caches.keys()) if (k.startsWith(COPIES) && k !== name) await caches.delete(k);
  })().finally(() => { saving = null; });
  return saving;
}
self.addEventListener('message', (e) => { if (e.data === 'save') e.waitUntil(save().catch(() => { /* next time */ })); });

const saved = async (path) => { const n = await note(); return n && (await caches.open(n.name)).match(path.replace(/\/index\.html$/, '/')); };

async function page(e, path) {
  const live = fetch(e.request);
  const hit = await saved(path);
  try {
    return await (hit ? Promise.race([live, new Promise((_, no) => setTimeout(no, SLOW, new Error('slow')))]) : live);
  } catch {
    live.catch(() => {});
    if (!hit) return caches.match('/offline.html');
    fromCopy.add(e.resultingClientId);
    return hit;
  }
}
async function file(e, path) {
  if (fromCopy.has(e.clientId)) { const hit = await saved(path); if (hit) return hit; }
  try { return await fetch(e.request); } catch (err) {
    const hit = await saved(path) || await caches.match(path);
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.origin !== location.origin) {
    // A page from the copy must not wait for a script on another site that cannot arrive.
    if (fromCopy.has(e.clientId) && e.request.destination === 'script') e.respondWith(new Response('', { headers: { 'Content-Type': 'text/javascript' } }));
    return;
  }
  if (url.pathname.startsWith('/api/')) return;
  e.respondWith(e.request.mode === 'navigate' ? page(e, url.pathname) : file(e, url.pathname));
});
