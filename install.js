// Makes the tool installable: registers sw.js and shows an "Install app" button in the page header.
// Loaded in <head>, not deferred, because the browser can offer the install before the page has finished loading.
(function () {
  'use strict';
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () { /* still works as a web page */ });

  var offer = null, button = null;
  var installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  // iPhone and iPad never offer an install, so the button explains how instead (iPads can report themselves as a Mac).
  var ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  // Android's browsers usually offer. If one hasn't after a few seconds, its own menu can still do it, so the button explains that.
  var android = /Android/.test(navigator.userAgent), waited = false;
  if (android) setTimeout(function () { waited = true; show(); }, 4000);

  function show() {
    var ready = document.readyState !== 'loading';
    if (!ready || installed || !(offer || ios || (android && waited))) { if (button) button.hidden = true; return; }
    if (!button) {
      var after = document.getElementById('theme') || document.getElementById('vdaUser');
      if (!after) return;
      button = document.createElement('button');
      button.type = 'button'; button.id = 'install'; button.textContent = 'Install app';
      if (after.style.width) button.style.cssText = after.style.cssText + ';margin-right:8px';   // the sign-in card's small button
      button.addEventListener('click', press);
      after.parentNode.insertBefore(button, after);
    }
    button.hidden = false;
  }
  function press() {
    if (!offer) {
      alert(ios ? 'To install: tap the Share button, then "Add to Home Screen".'
        : 'To install: open this page in Chrome, tap the three dots at the top right, then "Add to Home screen" and "Install".');
      return;
    }
    offer.prompt();
    offer.userChoice.then(function () { offer = null; show(); });   // an offer can only be used once
  }

  addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); offer = e; show(); });
  addEventListener('appinstalled', function () { installed = true; show(); });
  document.addEventListener('DOMContentLoaded', show);
})();
