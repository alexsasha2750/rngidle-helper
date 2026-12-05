import test from 'node:test';
import assert from 'node:assert/strict';
import { checkJarInPage, listBadgesInPage } from '../game-page.js';
import { filterBadges } from '../popup-jar.js';

const DEFS = {
  A: { id: 'A', label: 'Alpha', emoji: '🅰️', ep: 10000 },
  B: { id: 'B', label: 'Beta', emoji: '🅱️', ep: 3000, family: 'F' },
  C: { id: 'C', label: 'Gamma', emoji: '🌀', ep: 5000, family: 'F' },
  B2: { id: 'B2', label: 'Beta Two', emoji: '2️⃣', ep: 1000, family: 'F' },
  DEC_1: { id: 'DEC_1', label: 'Decimal One', emoji: '🔟', ep: 700 },
  NEG_TOP: { id: 'NEG_TOP', label: 'Minus Top', emoji: '➖', ep: 1100 },
  IMAGINARY_X: { id: 'IMAGINARY_X', label: 'Imaginary X', emoji: '🧿', ep: 1300 },
};
const sum = ids => ids.reduce((t, id) => t + DEFS[id].ep, 0);

// A fake game page: hashed script name, mangled exports, and the pieces the checker looks for.
function page({ have = ['A', 'B'], ep = sum(have), extra = {}, unreadable = false } = {}) {
  const entry = {
    q1: 1, q2: () => 'x',
    z: unreadable ? {} : { resolveBadge: id => DEFS[id] ?? null, fixedBadgeIds: () => Object.keys(DEFS) },
    da: new Set(['NEGATIVE_PRIME', 'ABSOLUTE_ZERO']),
    f: { isFractionalBadgeId: id => id.startsWith('DEC_'), isImaginaryBadgeId: id => id.startsWith('IMAGINARY_') },
    r: (score, number) => { if (number === '404') return 'error'; if (number === '666') return 'devilish'; return score > 14000 ? 'rare' : 'common'; /* "trashest" "trash" */ },
    ...extra,
  };
  globalThis.document = { scripts: [{ src: 'https://rngidle.fun/assets/index-Zz9_-Ab1.js' }] };
  globalThis.fetch = async () => ({ ok: true, text: async () => 'import("./analyse-number-Qw3_rT-x.js")' });
  const analyseNumber = number => ({ number, ep, badges: have, trashestPenalty: 0 });
  globalThis.fakeImport = async url => (String(url).includes('/analyse-number-') ? { analyseNumber } : entry);
  const run = fn => (0, eval)(`(${String(fn).replaceAll('import(', 'globalThis.fakeImport(')})`);
  return { jar: (number, badge) => run(checkJarInPage)(number, badge), list: () => run(listBadgesInPage)() };
}

test('the jar adds its badge to the number’s own badges and scores them the way the game does', async () => {
  const { jar } = page();
  const better = await jar('12', 'C');
  assert.equal(better.ok, true);
  assert.deepEqual([better.reason, better.ep, better.estimated], ['', 13000, true]);
  assert.deepEqual(better.after, { ep: 15000, rarity: 'rare' }, 'only the best badge of a family counts, so Gamma replaces Beta');
  assert.equal(better.rarity, 'common');
  assert.equal(better.badge.label, 'Gamma');
  const lesser = await page().jar('12', 'B2');
  assert.equal(lesser.after.ep, 13000, 'a weaker badge of a family that already counts changes nothing');
  const fresh = await page({ have: ['B'] }).jar('12', 'A');
  assert.equal(fresh.after.ep, 13000);
});

test('it says why a number cannot take the badge, and shows no estimate then', async () => {
  const already = await page().jar('12', 'A');
  assert.deepEqual([already.reason, already.after], ['already', null]);
  assert.equal((await page().jar('12', 'DEC_1')).reason, 'needsDecimal');
  assert.equal((await page().jar('1.5', 'DEC_1')).reason, '', 'a decimal badge goes to a number with a decimal part');
  assert.equal((await page().jar('12', 'NEG_TOP')).reason, 'needsNegative');
  assert.equal((await page().jar('-12', 'NEG_TOP')).reason, '');
  assert.equal((await page().jar('12', 'IMAGINARY_X')).reason, 'needsImaginary');
  assert.equal((await page().jar('1+2i', 'IMAGINARY_X')).reason, '');
});

test('it will not show an EP estimate it could not check against the game’s own total', async () => {
  const off = await page({ ep: 999 }).jar('12', 'C');
  assert.equal(off.ok, true);
  assert.deepEqual([off.estimated, off.after, off.ep], [false, null, 999]);
  const withPenalty = page({ have: ['A', 'B'] });
  assert.equal((await withPenalty.jar('12', 'C')).estimated, true);
});

test('it fails clearly when the badge is unknown or the game page cannot be read', async () => {
  const unknown = await page().jar('12', 'NOPE');
  assert.deepEqual([unknown.ok, unknown.error], [false, 'The game does not know that badge.']);
  const broken = await page({ unreadable: true }).jar('12', 'A');
  assert.equal(broken.ok, false);
  assert.match(broken.error, /Check for an extension update/);
});

test('the badge list comes from the game’s own badge table', async () => {
  const reply = await page().list();
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.badges.map(badge => badge.id), Object.keys(DEFS));
  assert.deepEqual(reply.badges[0], { id: 'A', label: 'Alpha', emoji: '🅰️', ep: 10000, family: '' });
  assert.equal((await page({ unreadable: true }).list()).ok, false);
});

test('searching badges ignores case and accents and matches every word', () => {
  const list = [{ id: 'PRIME', label: 'Prime Number' }, { id: 'DEC_PI', label: 'Pi Décimal' }, { id: 'SQUARE_ROOT', label: 'Square Root' }];
  assert.deepEqual(filterBadges(list, 'prime').map(b => b.id), ['PRIME']);
  assert.deepEqual(filterBadges(list, 'decimal').map(b => b.id), ['DEC_PI'], 'accents are ignored');
  assert.deepEqual(filterBadges(list, 'SQUARE root').map(b => b.id), ['SQUARE_ROOT']);
  assert.deepEqual(filterBadges(list, 'square number'), [], 'every word has to match');
  assert.equal(filterBadges(list, '').length, 3);
  assert.equal(filterBadges(list, '', 2).length, 2, 'the list is cut to a screenful');
});
