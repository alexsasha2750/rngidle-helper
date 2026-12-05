// The game renamed some items (it keeps its own table of the old ids). Saved settings still hold the
// old ids, and one of them is dangerous to leave alone: `rarity_singularity` used to be a 50 billion
// EP potion and now names a 25 trillion EP one, while the old potion is `rarity_voidborne`.
// This moves saved ids over once, each to the item it always was. It must never run twice on the
// same data (the swap would undo itself), so a version marker in storage records that it ran.

export const IDS_VERSION = 2;

// Id before the game's rename -> id now.
const RENAMED = {
  rarity_singularity: 'rarity_voidborne',
  rarity_true_singularity: 'rarity_singularity',
  joke_unral: 'joke_unreal',
  luck_water: 'water_bottle',
  dss: 'digit_splitter',
  rss: 'roulette_splitter',
  sss: 'slot_splitter',
  glitch: 'glitch_potion',
  tour_ticket: 'tournament_ticket',
  minigame: 'minigame_ticket',
  coin: 'gold_coin',
};

export const currentItemId = id => (typeof id === 'string' && Object.hasOwn(RENAMED, id) ? RENAMED[id] : id);

const uniqueIds = ids => [...new Set(ids.map(currentItemId))];
const rekey = map => (map && typeof map === 'object' && !Array.isArray(map)
  ? Object.fromEntries(Object.entries(map).map(([id, value]) => [currentItemId(id), value]))
  : map);

export function migrateSettings(settings) {
  if (!settings || typeof settings !== 'object') return settings;
  const next = { ...settings };
  if (Array.isArray(settings.rules)) next.rules = settings.rules.map(rule => (rule && typeof rule === 'object' ? { ...rule, id: currentItemId(rule.id) } : rule));
  if (settings.blackMarket && typeof settings.blackMarket === 'object' && Array.isArray(settings.blackMarket.itemIds)) {
    next.blackMarket = { ...settings.blackMarket, itemIds: uniqueIds(settings.blackMarket.itemIds) };
  }
  if (settings.bundle && typeof settings.bundle === 'object' && Array.isArray(settings.bundle.contains)) {
    next.bundle = { ...settings.bundle, contains: uniqueIds(settings.bundle.contains) };
  }
  return next;
}

export function migrateGlitchPrefs(prefs) {
  if (!prefs || typeof prefs !== 'object') return prefs;
  const next = { ...prefs };
  if (Array.isArray(prefs.itemIds)) next.itemIds = uniqueIds(prefs.itemIds);
  if (prefs.limits) next.limits = rekey(prefs.limits);
  if (prefs.notes) next.notes = rekey(prefs.notes);
  return next;
}

// Run before anything reads the saved settings. Safe to call from several places at once: they all
// start from the same stored data and write the same result, and later calls see the marker.
export async function ensureItemIds(storage) {
  const stored = await storage.get(['idsVersion', 'settings', 'glitchPrefs']);
  if (stored.idsVersion >= IDS_VERSION) return false;
  const write = { idsVersion: IDS_VERSION };
  if (stored.settings && typeof stored.settings === 'object') write.settings = migrateSettings(stored.settings);
  if (stored.glitchPrefs && typeof stored.glitchPrefs === 'object') write.glitchPrefs = migrateGlitchPrefs(stored.glitchPrefs);
  await storage.set(write);
  return true;
}
