// The product finder: a list of tested products that meet a requirement, with tick boxes and the
// specification wording. Used in a panel over the map (one section at a time) and on products.html.
import { findProducts, judgeProduct, ratingText, specText } from './products.js';
import { copyRich, flash, sourceLine } from './copy.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const PAGE = 40;

export const specHTML = (paras) => paras.map((p) => `<p>${esc(p)}</p>`).join('');
export const copySpec = (paras) => copyRich({ html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:10pt;color:#000">${specHTML([...paras, sourceLine()])}</div>`, text: [...paras, sourceLine()].join('\n') });

/**
 * @param el     where to draw
 * @param cat    readCatalogue() result
 * @param get    () => ({ label, length, needs, tooFast, room, type, picks: [ids], locked })
 * @param set    (change: { type?, picks?, room? }) => void; the caller stores it, then the list redraws
 * @param extra  optional extra buttons: [{ text, run }]
 */
export function mountFinder(el, { cat, get, set, extra = [] }) {
  let text = '', shown = PAGE;
  el.innerHTML = `<div class="fd-filters"><select class="fd-type" aria-label="Type of product"><option value="">Any type</option>${cat.types.map((t) => `<option>${esc(t)}</option>`).join('')}</select><input class="fd-text" type="search" placeholder="Name or maker" aria-label="Name or maker"></div>
    <div class="fd-list" aria-live="polite"></div>
    <section class="fd-spec"><div class="fd-spechead"><b>Specification</b><span class="btnrow"><button type="button" class="fd-copy">Copy</button></span></div><div class="fd-words"></div></section>
    <p class="hint">Product data: <a href="${esc(cat.source.url)}" target="_blank" rel="noopener">${esc(cat.source.name)}</a>, read ${esc(cat.source.read)}. Being listed is not an endorsement. Ask the maker for the test report before specifying.</p>`;
  const q = (s) => el.querySelector(s);
  for (const b of extra) { const n = document.createElement('button'); n.type = 'button'; n.textContent = b.text; n.onclick = () => b.run(n); q('.fd-spechead .btnrow').prepend(n); }

  const card = (x, s) => {
    const on = s.picks.includes(x.product.id);
    return `<label class="fd-item${on ? ' on' : ''}"><input type="checkbox" value="${esc(x.product.id)}"${on ? ' checked' : ''}${s.locked ? ' disabled' : ''}><span><b>${esc(x.product.name)}</b> <small>${esc(x.product.maker)} · ${esc(x.product.type)}</small>${x.ratings.map((r) => `<span class="fd-rating">${esc(ratingText(r))}</span>`).join('')}${x.notes.length ? `<small class="fd-note">${esc(x.notes.join('; '))}</small>` : ''}</span><span class="fd-pen">${x.penetration == null ? '–' : `${Math.max(x.penetration, 0).toFixed(1)} m`}<small>past line</small></span>${x.product.url ? `<a href="${esc(x.product.url)}" target="_blank" rel="noopener" title="Open its page">↗</a>` : ''}</label>`;
  };
  const picked = (s) => s.picks.map((id) => cat.byId.get(id)).filter(Boolean).map((p) => judgeProduct(p, s.needs)).filter(Boolean);

  function draw() {
    const s = get();
    if (q('.fd-type').value !== (s.type || '')) q('.fd-type').value = s.type || '';
    const box = q('.fd-list');
    if (!s.needs.length) box.innerHTML = `<p class="hint">${s.tooFast?.length ? 'No rated product is tested at this speed. Slow the approach or move the line.' : 'Choose what it must stop to see products.'}</p>`;
    else {
      const all = findProducts(cat, s.needs, { type: s.type, text });
      const same = all.filter((x) => x.level === 'same'), other = all.filter((x) => x.level === 'compare');
      const gone = s.picks.filter((id) => { const p = cat.byId.get(id); return !p || !judgeProduct(p, s.needs); });
      const group = (title, a, open, cls = '') => (a.length ? `<details class="fd-group ${cls}"${open ? ' open' : ''}><summary>${title} <span class="pill">${a.length}</span></summary>${a.slice(0, shown).map((x) => card(x, s)).join('')}${a.length > shown ? `<button type="button" class="fd-more">Show more</button>` : ''}</details>` : '');
      const openOther = q('.fd-group.other')?.open;
      box.innerHTML = `${gone.length ? `<p class="warn">No longer good enough here: ${gone.map((id) => esc(cat.byId.get(id)?.name || 'a product no longer listed')).join(', ')}. <button type="button" class="fd-drop">Remove</button></p>` : ''}${group('Tested with this vehicle', same, true)}${group('Other standard or vehicle: needs an engineer\'s check', other, openOther ?? !same.length, 'other')}${all.length ? '' : '<p class="hint">Nothing listed meets this. Try any type, more room, or a slower approach.</p>'}`;
      box.querySelectorAll('input[type=checkbox]').forEach((c) => { c.onchange = () => { const p = get().picks.filter((id) => id !== c.value); if (c.checked) p.push(c.value); set({ picks: p }); draw(); }; });
      box.querySelectorAll('.fd-more').forEach((b) => { b.onclick = () => { shown += PAGE; draw(); }; });
      if (q('.fd-drop')) q('.fd-drop').onclick = () => { set({ picks: get().picks.filter((id) => !gone.includes(id)) }); draw(); };
    }
    const words = specText(s, picked(s));
    q('.fd-spec').hidden = !words.length;
    q('.fd-words').innerHTML = specHTML(words);
    q('.fd-copy').onclick = async (e) => flash(e.target, await copySpec(words));
    return s;
  }
  q('.fd-type').onchange = (e) => { set({ type: e.target.value }); shown = PAGE; draw(); };
  q('.fd-text').oninput = (e) => { text = e.target.value; shown = PAGE; draw(); };
  draw();
  return draw;
}
