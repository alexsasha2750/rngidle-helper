import test from 'node:test';
import assert from 'node:assert/strict';
import { currentItemId, ensureItemIds, IDS_VERSION, migrateGlitchPrefs, migrateSettings } from '../item-ids.js';

test('each old id becomes the item it always was, in one pass', () => {
  assert.equal(currentItemId('rss'), 'roulette_splitter');
  assert.equal(currentItemId('tour_ticket'), 'tournament_ticket');
  assert.equal(currentItemId('glitch'), 'glitch_potion');
  assert.equal(currentItemId('luck_3'), 'luck_3', 'ids that did not change are left alone');
  assert.equal(currentItemId('bundle'), 'bundle');
  assert.equal(currentItemId('toString'), 'toString', 'inherited object keys are not ids');
  assert.equal(currentItemId(undefined), undefined);
});

test('the 50 billion EP singularity potion stays the 50 billion EP one, not the 25 trillion one', () => {
  assert.equal(currentItemId('rarity_singularity'), 'rarity_voidborne', 'the old cheap potion');
  assert.equal(currentItemId('rarity_true_singularity'), 'rarity_singularity', 'the old expensive potion');
});

test('saved rules, Black Market picks and bundle contents move over without touching anything else', () => {
  const saved = {
    enabled: true, safety: { dryRun: true },
    rules: [{ uid: 'a', id: 'rss', quantity: 2, mode: 'once' }, { uid: 'b', id: 'luck_3', quantity: 1 }, { uid: 'c', id: 'bundle' }],
    blackMarket: { enabled: true, itemIds: ['dss', 'luck_6', 'dss'] },
    bundle: { enabled: true, contains: ['sss', 'rss'] },
  };
  const before = JSON.stringify(saved);
  const next = migrateSettings(saved);
  assert.equal(JSON.stringify(saved), before, 'the stored object is not modified in place');
  assert.deepEqual(next.rules.map(rule => rule.id), ['roulette_splitter', 'luck_3', 'bundle']);
  assert.equal(next.rules[0].quantity, 2);
  assert.deepEqual(next.blackMarket.itemIds, ['digit_splitter', 'luck_6']);
  assert.deepEqual(next.bundle.contains, ['slot_splitter', 'roulette_splitter']);
  assert.equal(next.enabled, true);
  assert.deepEqual(next.safety, { dryRun: true });
  assert.deepEqual(migrateSettings({}), {});
  assert.equal(migrateSettings(null), null);
});

test('Glitch wares, their price ceilings and notes move over too', () => {
  const next = migrateGlitchPrefs({ alert: true, itemIds: ['joke_unral', 'glitch', 'bitflip'], limits: { glitch: 5e9, bitflip: 1 }, notes: { joke_unral: 'cheap' } });
  assert.deepEqual(next.itemIds, ['joke_unreal', 'glitch_potion', 'bitflip']);
  assert.deepEqual(next.limits, { glitch_potion: 5e9, bitflip: 1 });
  assert.deepEqual(next.notes, { joke_unreal: 'cheap' });
  assert.equal(next.alert, true);
});

function fakeStorage(data) {
  const calls = [];
  return {
    data, calls,
    async get(keys) { return Object.fromEntries([].concat(keys).filter(key => key in data).map(key => [key, data[key]])); },
    async set(values) { calls.push(values); Object.assign(data, values); },
  };
}

test('the move happens once: a second run, or a second caller, cannot undo the swap', async () => {
  const storage = fakeStorage({ settings: { rules: [{ id: 'rarity_singularity' }, { id: 'rarity_true_singularity' }] }, glitchPrefs: { itemIds: ['coin'] } });
  assert.equal(await ensureItemIds(storage), true);
  assert.deepEqual(storage.data.settings.rules.map(rule => rule.id), ['rarity_voidborne', 'rarity_singularity']);
  assert.equal(storage.data.idsVersion, IDS_VERSION);
  assert.deepEqual(storage.data.glitchPrefs.itemIds, ['gold_coin']);
  assert.equal(await ensureItemIds(storage), false);
  await Promise.all([ensureItemIds(storage), ensureItemIds(storage)]);
  assert.deepEqual(storage.data.settings.rules.map(rule => rule.id), ['rarity_voidborne', 'rarity_singularity'], 'still the same after more runs');
  assert.equal(storage.calls.length, 1, 'only the first run wrote anything');
});

test('a brand new install just records the marker', async () => {
  const storage = fakeStorage({});
  assert.equal(await ensureItemIds(storage), true);
  assert.deepEqual(storage.data, { idsVersion: IDS_VERSION });
});
