// "Show potion numbers": the potion panel's result chips say what a potion did when hovered, and the
// game keeps the best number it reached (variant and badge potions alike) in the same log. With the
// setting on, this adds " · number …" right after the chip's own text. It runs in the page's own
// world and only rewrites hover text: nothing is sent to the game and nothing it computes changes.
// The log is read from the panel's own React state, so no game file has to be named (they are
// renamed on every rebuild). potion-numbers.js (extension world) switches it with the attribute.
(() => {
  const ATTR = 'data-shop-helper-potion-numbers';
  const MARK = 'shNumber';

  function suffixFor(entry) {
    const number = entry?.best?.number;
    return typeof number === 'string' && number.trim() ? ` · number ${number.trim().slice(0, 60)}` : '';
  }

  // The chips on screen are the last few entries of the log, oldest first. Adding is idempotent
  // and `on = false` takes our text back out.
  function retitle(chips, log, on) {
    if (!chips.length) return;
    const entries = Array.isArray(log) ? log.slice(Math.max(0, log.length - chips.length)) : [];
    chips.forEach((chip, index) => {
      const added = chip.dataset?.[MARK] || '';
      let title = chip.getAttribute('title') || '';
      if (added && title.endsWith(added)) title = title.slice(0, -added.length);
      const suffix = on && title ? suffixFor(entries[index]) : '';
      if (chip.getAttribute('title') !== title + suffix) chip.setAttribute('title', title + suffix);
      if (suffix) chip.dataset[MARK] = suffix; else delete chip.dataset[MARK];
    });
  }

  const fiberOf = node => {
    const key = Object.keys(node).find(name => name.startsWith('__reactFiber$'));
    return key ? node[key] : null;
  };

  // The potion panel reads its state (`{ log, busy, pick, … }`) from a store through a hook. Walk up
  // from the history element through the components rendering it and take the first hook value
  // shaped like that state.
  function logFromNode(node) {
    for (let fiber = fiberOf(node); fiber; fiber = fiber.return) {
      for (let hook = fiber.memoizedState; hook && typeof hook === 'object'; hook = hook.next) {
        const value = hook.memoizedState;
        if (value && typeof value === 'object' && Array.isArray(value.log) && 'pick' in value) return value.log;
      }
    }
    return null;
  }

  function apply(on) {
    for (const history of document.querySelectorAll('.pt-history')) {
      const chips = [...history.children].filter(node => node.classList.contains('pt-chip') && !node.classList.contains('pt-chip-more'));
      const log = on ? logFromNode(history) : null;
      if (on && !log) continue;
      retitle(chips, log, on);
    }
  }

  globalThis.shopHelperPotionNumbers = { suffixFor, retitle, logFromNode };
  if (typeof document === 'undefined' || !document.documentElement || typeof MutationObserver === 'undefined') return;

  const root = document.documentElement;
  const enabled = () => root.getAttribute(ATTR) === '1';
  let observer = null;
  let frame = 0;
  const run = () => { frame = 0; apply(true); };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(run); };

  function start() {
    if (observer) return;
    observer = new MutationObserver(schedule);
    observer.observe(document.body || root, { childList: true, subtree: true, attributes: true, attributeFilter: ['title'] });
    schedule();
  }
  function stop() {
    if (!observer) return;
    observer.disconnect();
    observer = null;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    apply(false);
  }

  const sync = () => { if (enabled()) start(); else stop(); };
  new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: [ATTR] });
  sync();
})();
