import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeUiPrefs } from '../ui-prefs.js';

const scrolls = [];
const windowListeners = [];
// The game listens on the window in the capture phase; the fake document delivers to it like a browser does.
globalThis.document = { dispatchEvent: event => { scrolls.push(event.type); windowListeners.forEach(listener => listener(event)); return true; } };
delete globalThis.chrome;
await import('../antikick.js');
const { EVERY, poke, set } = globalThis.shopHelperAntiKick;

test('it pokes the page with a plain scroll event, once a minute, only while switched on', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  assert.equal(EVERY, 60_000);
  scrolls.length = 0;
  set(true);
  set(true);
  t.mock.timers.tick(59_999);
  assert.deepEqual(scrolls, [], 'nothing before the first minute is up');
  t.mock.timers.tick(1);
  assert.deepEqual(scrolls, ['scroll']);
  t.mock.timers.tick(120_000);
  assert.equal(scrolls.length, 3, 'one per minute, and switching on twice does not double it');
  set(false);
  t.mock.timers.tick(300_000);
  assert.equal(scrolls.length, 3, 'nothing once it is switched off');
  set(true);
  t.mock.timers.tick(60_000);
  assert.equal(scrolls.length, 4, 'and it can be switched on again');
  set(false);
});

test('the scroll event reaches a listener on the window like the game’s idle timer', () => {
  let reset = 0;
  windowListeners.push(() => { reset++; });
  poke();
  assert.equal(reset, 1);
  windowListeners.length = 0;
});

test('it is an opt-in preference and the script is loaded on the game site only', () => {
  assert.equal(normalizeUiPrefs(undefined).antiKick, false);
  assert.equal(normalizeUiPrefs({ antiKick: true }).antiKick, true);
  assert.equal(normalizeUiPrefs({ antiKick: 'yes' }).antiKick, false);
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const entry = manifest.content_scripts.find(script => script.js.includes('antikick.js'));
  assert.deepEqual(entry.matches, ['https://rngidle.fun/*']);
  assert.equal(entry.world, undefined, 'it needs extension storage, so it runs in the extension world');
  assert.ok(fs.readFileSync(new URL('../popup.html', import.meta.url), 'utf8').includes('id="anti-kick"'));
});
