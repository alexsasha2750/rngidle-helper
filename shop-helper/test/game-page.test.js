import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCatalogInPage } from '../game-page.js';
import { buildBackup, parseBackup } from '../backup.js';

// Runs the real in-page function against a fake game page whose entry bundle exports the given values.
async function check(exportsOf, expected, document = { scripts: [{ src: 'https://rngidle.fun/assets/index-imzQI-B1.js' }] }) {
  globalThis.document = document;
  globalThis.fakeImport = async () => exportsOf;
  const func = (0, eval)(`(${String(checkCatalogInPage).replaceAll('import(', 'globalThis.fakeImport(')})`);
  return func(expected);
}
const item = (id, price, name = id) => ({ id, name, price, kind: 'luck' });
const want = (id, price, name = id) => ({ id, name, price });

test('prices that match the game pass, wherever the item lists sit among the mangled exports', async () => {
  const reply = await check({ a: 1, zz: () => {}, k3: [item('luck_1', 10), item('luck_2', 50)], q: { not: 'a list' }, m: [item('luck_2', 50), item('mirror', 70)] },
    [want('luck_1', 10), want('mirror', 70)]);
  assert.deepEqual(reply, { ok: true, checked: 2, changed: [] });
});

test('a changed price, a changed name or a missing item all count as a change', async () => {
  const live = { list: [item('luck_1', 10), item('luck_2', 50, 'Luck II')] };
  assert.deepEqual((await check(live, [want('luck_1', 99)])).changed, ['luck_1']);
  assert.deepEqual((await check(live, [want('luck_2', 50, 'Luck Potion II')])).changed, ['luck_2']);
  assert.deepEqual((await check(live, [want('gone', 5)])).changed, ['gone']);
  assert.deepEqual((await check(live, [want('luck_1', 10), want('luck_2', 50, 'Luck II')])).changed, []);
});

test('an item the game defines twice with different prices is never trusted', async () => {
  const reply = await check({ a: [item('luck_1', 10)], b: [item('luck_1', 20)] }, [want('luck_1', 10)]);
  assert.deepEqual(reply.changed, ['luck_1']);
});

test('a game page this version cannot read fails closed instead of passing', async () => {
  assert.equal((await check({ a: 1, b: [], c: [{ id: 'x' }] }, [want('luck_1', 10)])).ok, false, 'no priced items found');
  const loading = await check({}, [], { scripts: [] });
  assert.equal(loading.ok, false);
  const broken = { get list() { throw new Error('not ready'); }, ok: [item('luck_1', 10)] };
  assert.deepEqual(await check(broken, [want('luck_1', 10)]), { ok: true, checked: 1, changed: [] }, 'one unreadable export is skipped');
});

test('backups carry the id version, and a backup from before the rename is converted on import', () => {
  const text = buildBackup({ settings: { rules: [{ uid: 'a', id: 'luck_3' }] }, glitchPrefs: { itemIds: ['bitflip'] }, uiPrefs: {} }, new Date(0));
  assert.equal(JSON.parse(text).ids, 2);
  assert.deepEqual(parseBackup(text).settings.rules, [{ uid: 'a', id: 'luck_3' }]);

  const old = JSON.stringify({
    app: 'rngidle-shop-helper', format: 1,
    settings: { rules: [{ uid: 'a', id: 'rss' }, { uid: 'b', id: 'rarity_singularity' }], blackMarket: { itemIds: ['dss'] } },
    glitchPrefs: { itemIds: ['glitch', 'joke_unral'], limits: { glitch: 5 } },
  });
  const parsed = parseBackup(old);
  assert.deepEqual(parsed.settings.rules.map(rule => rule.id), ['roulette_splitter', 'rarity_voidborne']);
  assert.deepEqual(parsed.settings.blackMarket.itemIds, ['digit_splitter']);
  assert.deepEqual(parsed.glitchPrefs.itemIds, ['glitch_potion', 'joke_unreal']);
  assert.deepEqual(parsed.glitchPrefs.limits, { glitch_potion: 5 });
  assert.equal(parsed.settings.enabled, false, 'importing never switches auto-buy on');

  const again = parseBackup(JSON.stringify({ app: 'rngidle-shop-helper', format: 1, ids: 2, settings: { rules: [{ uid: 'a', id: 'rarity_singularity' }] } }));
  assert.deepEqual(again.settings.rules.map(rule => rule.id), ['rarity_singularity'], 'text that already uses the new ids is not converted again');
});
