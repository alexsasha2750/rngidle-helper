// "Stay connected": RNGidle disconnects a player who has done nothing for 20 minutes, and its idle
// timer is reset by pointer, key, wheel, touch and scroll events on the page. With the setting on,
// this sends one plain `scroll` event to the page every minute. It does not click, type or move
// anything, so nothing in the game changes except that its idle timer starts over.
(() => {
  const EVERY = 60_000;
  let timer = 0;

  // The game listens on the window in the capture phase, so an event aimed at the document reaches it.
  function poke(target = document) { target.dispatchEvent(new Event('scroll')); }

  function set(on) {
    if (on && !timer) timer = setInterval(() => poke(), EVERY);
    else if (!on && timer) { clearInterval(timer); timer = 0; }
  }

  globalThis.shopHelperAntiKick = { EVERY, poke, set };

  if (typeof chrome === 'undefined' || !chrome.runtime?.id || !chrome.storage?.local) return;
  chrome.storage.local.get('uiPrefs').then(({ uiPrefs }) => set(uiPrefs?.antiKick === true)).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.uiPrefs) return;
    // After an extension reload this old copy of the script is orphaned: stop it.
    if (!chrome.runtime?.id) { set(false); return; }
    set(changes.uiPrefs.newValue?.antiKick === true);
  });
})();
