import test from 'node:test';
import assert from 'node:assert/strict';
import { jarInPage } from '../game-page.js';
import { filterBadges, badgeIdFor, labelFor, locateBadge, TYPES } from '../popup-jar.js';

const DEFS = {
  A: { id: 'A', label: 'Alpha', emoji: '🅰️', ep: 10000 },
  B: { id: 'B', label: 'Beta', emoji: '🅱️', ep: 3000, family: 'F' },
  C: { id: 'C', label: 'Gamma', emoji: '🌀', ep: 5000, family: 'F' },
  B2: { id: 'B2', label: 'Beta Two', emoji: '2️⃣', ep: 1000, family: 'F' },
  DEC_1: { id: 'DEC_1', label: 'Decimal One', emoji: '🔟', ep: 700 },
  NEG_TOP: { id: 'NEG_TOP', label: 'Minus Top', emoji: '➖', ep: 1100 },
  IMAGINARY_X: { id: 'IMAGINARY_X', label: 'Imaginary X', emoji: '🧿', ep: 1300 },
  NEG_DECIMAL_X: { id: 'NEG_DECIMAL_X', label: 'Negative Decimal X', emoji: '🔻', ep: 2000 },
  HCOMPLEX_2_1_IMAGINARY_X: { id: 'HCOMPLEX_2_1_IMAGINARY_X', label: 'Quaternion i · Imaginary X', emoji: '🔷', ep: 900 },
};
const sum = ids => ids.reduce((t, id) => t + DEFS[id].ep, 0);

// A fake game page: hashed script name, mangled exports, and the pieces the checker looks for.
function page({ have = ['A', 'B'], ep = sum(have), extra = {}, unreadable = false, analyse } = {}) {
  const entry = {
    q1: 1, q2: () => 'x',
    z: unreadable ? {} : { resolveBadge: id => DEFS[id] ?? null, fixedBadgeIds: () => Object.keys(DEFS) },
    da: new Set(['NEGATIVE_PRIME', 'ABSOLUTE_ZERO']),
    f: { isFractionalBadgeId: id => /^(DEC|DECIMAL)_/.test(id), isImaginaryBadgeId: id => id.startsWith('IMAGINARY_') || id.startsWith('HCOMPLEX_') },
    r: (score, number) => { if (number === '404') return 'error'; if (number === '666') return 'devilish'; return score > 14000 ? 'rare' : 'common'; /* "trashest" "trash" */ },
    ...extra,
  };
  globalThis.document = { scripts: [{ src: 'https://rngidle.fun/assets/index-Zz9_-Ab1.js' }] };
  globalThis.fetch = async () => ({ ok: true, text: async () => 'import("./analyse-number-Qw3_rT-x.js")' });
  const analyseNumber = analyse ?? (number => ({ number, ep, badges: have, trashestPenalty: 0 }));
  globalThis.fakeImport = async url => (String(url).includes('/analyse-number-') ? { analyseNumber } : entry);
  const run = fn => (0, eval)(`(${String(fn).replaceAll('import(', 'globalThis.fakeImport(')})`);
  return { jar: (number, badge, negative = false) => run(jarInPage)('check', { number, badge, negative }), list: () => run(jarInPage)('list'), best: input => run(jarInPage)('best', input) };
}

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

test('it fails clearly when the badge is unknown or the game page cannot be read', async () => {
  const unknown = await page().jar('12', 'NOPE');
  assert.deepEqual([unknown.ok, unknown.error], [false, 'The game has no badge like that. If it takes numbers, try other numbers.']);
  const broken = await page({ unreadable: true }).jar('12', 'A');
  assert.equal(broken.ok, false);
  assert.match(broken.error, /Check for an extension update/);
});

test('the badge list comes from the game’s own badge table', async () => {
  const reply = await page().list();
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.badges.map(badge => badge.id), Object.keys(DEFS));
  assert.deepEqual(reply.badges[0], { id: 'A', label: 'Alpha', emoji: '🅰️', ep: 10000, family: '', group: 'other', negative: false });
  assert.equal((await page({ unreadable: true }).list()).ok, false);
});

// A fake game that makes numbered badges the way the real one does: some only exist for some numbers.
function generatorPage() {
  const made = (id, label, flags = {}) => ({ id, label, emoji: '🔹', ep: 1000, ...flags });
  const resolve = id => {
    const fixed = { A: made('A', 'Alpha'), B: made('B', 'Beta') };
    if (fixed[id]) return fixed[id];
    if (id === 'DEC_A') return made(id, 'Decimal Alpha', { decimal: true });
    if (id === 'DECIMAL_HALF') return made(id, 'Halfway There', { decimal: true });
    let m;
    if ((m = /^(NEG_)?DECIMAL_CROSS_BRIDGE_ASCENT_(\d+)_(\d+)$/.exec(id)) && +m[2] + +m[3] >= 3) return made(id, `${m[1] ? 'Negative ' : ''}Ascending Across the Point · ${m[2]}↔${m[3]}`, { decimal: !m[1] });
    if ((m = /^(NEG_)?DECIMAL_CROSS_EXACT_ECHO_(\d+)_(\d+)$/.exec(id)) && m[2] === m[3]) return made(id, `${m[1] ? 'Negative ' : ''}Perfect Echo · ${m[2]}↔${m[3]}`, { decimal: !m[1] });
    if ((m = /^DEC_AT_(\d+)_(A|B)$/.exec(id)) && +m[1] >= 3) return made(id, `Decimal ${fixed[m[2]].label} · ${m[1]} places`, { decimal: true });
    if ((m = /^IMAGINARY_BASE_(\d+)_(A|B)$/.exec(id)) && +m[1] >= 1) return made(id, `Imaginary ${fixed[m[2]].label} · ${m[1]}`, { imaginary: true });
    if ((m = /^CONSTANT_PHI_(\d+)$/.exec(id)) && +m[1] >= 2 && +m[1] <= 60) return made(id, `Golden Ratio · ${m[1]} places`, { decimal: true });
    return null;
  };
  const entry = {
    z: { resolveBadge: resolve, fixedBadgeIds: () => ['A', 'B'], negativeVersionOf: badge => (/^DECIMAL_CROSS/.test(badge.id) ? { id: `NEG_${badge.id}` } : null) },
    f: { isFractionalBadgeId: id => /^(DEC|DECIMAL|CONSTANT)_/.test(id), isImaginaryBadgeId: id => id.startsWith('IMAGINARY_') || id.startsWith('HCOMPLEX_') },
  };
  globalThis.document = { scripts: [{ src: 'https://rngidle.fun/assets/index-Zz9_-Ab1.js' }] };
  // The game's own file mentions its kinds and constants as plain words; that is where they are found.
  globalThis.fetch = async () => ({ ok: true, text: async () => 'k=["BRIDGE_ASCENT","EXACT_ECHO","PHI","DECIMAL_HALF","OTHER_WORD"]' });
  globalThis.fakeImport = async () => entry;
  return (0, eval)(`(${String(jarInPage).replaceAll('import(', 'globalThis.fakeImport(')})`)('list');
}

test('badges that take numbers are listed once, as a pattern, with the numbers that work', async () => {
  const reply = await generatorPage();
  assert.equal(reply.ok, true);
  const byId = Object.fromEntries(reply.badges.map(badge => [badge.id, badge]));
  const cross = byId['DECIMAL_CROSS_BRIDGE_ASCENT_{a}_{b}'];
  assert.equal(cross.label, 'Ascending Across the Point · {a}↔{b}');
  assert.deepEqual(cross.params.map(param => [param.key, param.value]), [['a', 2], ['b', 2]]);
  assert.equal(cross.group, 'decimal');
  assert.deepEqual(byId['DECIMAL_CROSS_EXACT_ECHO_{a}_{b}'].params.map(param => param.value), [2, 2], 'an echo only exists for equal lengths, so the starting numbers are equal');
  assert.equal(byId['NEG_DECIMAL_CROSS_BRIDGE_ASCENT_{a}_{b}'], undefined, 'the negative version is a choice on the badge, not a second entry');
  assert.deepEqual([cross.negative, byId['DEC_AT_{n}_A'].negative, byId.A.negative], [true, false, false], 'only badges the game can make a negative version of offer one');
  const places = byId['DEC_AT_{n}_A'];
  assert.deepEqual([places.label, places.params[0].min, places.params[0].value], ['Decimal Alpha · {n} places', 3, 5]);
  assert.equal(byId['CONSTANT_PHI_{n}'].params[0].max, 60, 'the largest number the game accepts');
  assert.deepEqual([byId['IMAGINARY_BASE_{n}_B'].group, byId['IMAGINARY_BASE_{n}_B'].label], ['imaginary', 'Imaginary Beta · {n}']);
  assert.deepEqual([byId.DEC_A.group, byId.DECIMAL_HALF.group, byId.A.group], ['decimal', 'decimal', 'other'], 'named decimal badges found in the game’s file are included');
  assert.equal(byId.OTHER_WORD, undefined, 'a word that is not a badge is not listed');
  for (const badge of reply.badges.filter(item => item.params)) {
    for (const param of badge.params) assert.ok(badge.id.includes(`{${param.key}}`) && badge.label.includes(`{${param.key}}`), `${badge.id} marks its numbers in both id and label`);
  }
});

test('the chosen numbers and number type make the id the game knows', () => {
  const cross = { id: 'DECIMAL_CROSS_BRIDGE_ASCENT_{a}_{b}', label: 'Ascending Across the Point · {a}↔{b}', group: 'decimal' };
  assert.equal(badgeIdFor(cross, { a: 2, b: 7 }), 'DECIMAL_CROSS_BRIDGE_ASCENT_2_7');
  assert.equal(labelFor(cross, { a: 2, b: 7 }), 'Ascending Across the Point · 2↔7');
  const imaginary = { id: 'IMAGINARY_BASE_{n}_PRIME', label: 'Imaginary Prime Number · {n}', group: 'imaginary' };
  assert.equal(badgeIdFor(imaginary, { n: 4 }), 'IMAGINARY_BASE_4_PRIME');
  assert.equal(badgeIdFor(imaginary, { n: 4 }, 'quaternion', 1), 'HCOMPLEX_2_1_IMAGINARY_BASE_4_PRIME');
  assert.equal(badgeIdFor(imaginary, { n: 4 }, 'octonion', 6), 'HCOMPLEX_3_6_IMAGINARY_BASE_4_PRIME');
  assert.equal(badgeIdFor(cross, { a: 2, b: 7 }, 'quaternion', 1), 'DECIMAL_CROSS_BRIDGE_ASCENT_2_7', 'only imaginary badges have a number type');
  assert.deepEqual(Object.keys(TYPES), ['complex', 'quaternion', 'octonion', 'sedenion']);
});

test('a negative decimal badge needs a number that is both, and a quaternion badge needs a quaternion', async () => {
  assert.equal((await page().jar('12', 'NEG_DECIMAL_X')).reason, 'needsDecimal');
  assert.equal((await page().jar('-12', 'NEG_DECIMAL_X')).reason, 'needsDecimal');
  assert.equal((await page().jar('1.5', 'NEG_DECIMAL_X')).reason, 'needsNegative');
  assert.equal((await page().jar('-1.5', 'NEG_DECIMAL_X')).reason, '');
  assert.equal((await page().jar('3+4i', 'HCOMPLEX_2_1_IMAGINARY_X')).reason, 'needsHyper');
  assert.equal((await page().jar('1+2i+3j+4k', 'HCOMPLEX_2_1_IMAGINARY_X')).reason, '');
  const none = await page().jar('12', 'DECIMAL_CROSS_NOPE_2_2');
  assert.match(none.error, /try other numbers/);
});

test('searching badges ignores case and accents, matches every word and can be narrowed to one kind', () => {
  const list = [
    { id: 'PRIME', label: 'Prime Number', group: 'other' }, { id: 'DEC_PI', label: 'Pi Décimal', group: 'decimal' },
    { id: 'SQUARE_ROOT', label: 'Square Root', group: 'other' }, { id: 'DECIMAL_CROSS_BRIDGE_ASCENT_{a}_{b}', label: 'Ascending Across the Point · {a}↔{b}', group: 'decimal', params: [] },
  ];
  const ids = (...args) => filterBadges(list, ...args).shown.map(badge => badge.id);
  assert.deepEqual(ids('prime'), ['PRIME']);
  assert.deepEqual(ids('decimal'), ['DEC_PI', 'DECIMAL_CROSS_BRIDGE_ASCENT_{a}_{b}'], 'accents are ignored, and the id counts too');
  assert.deepEqual(ids('SQUARE root'), ['SQUARE_ROOT']);
  assert.deepEqual(ids('square number'), [], 'every word has to match');
  assert.deepEqual(ids('across the point'), ['DECIMAL_CROSS_BRIDGE_ASCENT_{a}_{b}'], 'the {a} and {b} marks do not get in the way');
  assert.deepEqual(ids('', 40, 'decimal'), ['DEC_PI', 'DECIMAL_CROSS_BRIDGE_ASCENT_{a}_{b}']);
  assert.deepEqual(ids('', 40, 'other'), ['PRIME', 'SQUARE_ROOT']);
  assert.equal(filterBadges(list, '').total, 4);
  const cut = filterBadges(list, '', 2);
  assert.deepEqual([cut.shown.length, cut.total], [2, 4], 'the list is cut to a screenful and says how many there are');
});

function jars(body, status = 200) {
  const text = globalThis.fetch;
  globalThis.fetch = async url => (String(url).includes('/api/items/jars') ? { ok: status >= 200 && status < 300, status, json: async () => body } : text(url));
}

test('a jar the player owns is found again in the badge list', () => {
  const list = [
    { id: 'A', label: 'Alpha', group: 'other' },
    { id: 'IMAGINARY_X', label: 'Imaginary X', group: 'imaginary' },
    { id: 'DECIMAL_CROSS_BRIDGE_ASCENT_{a}_{b}', label: 'Ascending · {a}↔{b}', group: 'decimal', params: [{ key: 'a' }, { key: 'b' }] },
  ];
  assert.deepEqual(locateBadge(list, 'A'), { badge: list[0], values: {}, negative: false, type: 'complex', part: 0 });
  assert.deepEqual(locateBadge(list, 'DECIMAL_CROSS_BRIDGE_ASCENT_2_5').values, { a: 2, b: 5 });
  assert.equal(locateBadge(list, 'NEG_A').negative, true);
  const quaternion = locateBadge(list, 'HCOMPLEX_2_1_IMAGINARY_X');
  assert.deepEqual([quaternion.badge.id, quaternion.type, quaternion.part], ['IMAGINARY_X', 'quaternion', 1]);
  assert.equal(locateBadge(list, 'UNKNOWN'), null);
});

// A fake game in which the score and badges of a number depend only on its text, so a jar's rewrite
// can be followed digit by digit.
const MORE = {
  THREE: { id: 'THREE', label: 'Three', emoji: '3️⃣', ep: 1e8 },
  FIB: { id: 'FIB', label: 'Fibonacci Number', emoji: '🐚', ep: 1e6 },
  FAR: { id: 'FAR', label: 'Far Away', emoji: '🛰️', ep: 1e6 },
  DECIMAL_WHOLE: { id: 'DECIMAL_WHOLE', label: 'Whole in Disguise', emoji: '🎭', ep: 1200 },
  NOT_A_NUMBER: { id: 'NOT_A_NUMBER', label: 'Not a Number', emoji: '🚫', ep: 9e9 },
  NOTHINGNESS: { id: 'NOTHINGNESS', label: 'Nothingness', emoji: '⚫', ep: 8e9 },
  CONSTANT_TAU: { id: 'CONSTANT_TAU', label: 'Tau', emoji: '🥧', ep: 7e9 },
  TWO_WAY: { id: 'TWO_WAY', label: 'Odd ↔ Pair', emoji: '↔️', ep: 6e9 },
  NEG_TOP: DEFS.NEG_TOP,
  DEC_POWER_OF_THREE: { id: 'DEC_POWER_OF_THREE', label: 'Decimal Power of Three', emoji: '🔺', ep: 1e7 },
  POWER_OF_THREE: { id: 'POWER_OF_THREE', label: 'Power of Three', emoji: '🔺', ep: 1e7 },
  'DECIMAL_ACROSS_7.14129': { id: 'DECIMAL_ACROSS_7.14129', label: 'Devil Across the Point', emoji: '😈', ep: 5e9 },
  RIGHT: { id: 'RIGHT', label: 'Right Side', emoji: '➡️', ep: 1e3 },
  ONE_DIGIT: { id: 'ONE_DIGIT', label: 'Single Digit', emoji: '1️⃣', ep: 1e8 },
  DEC_PALINDROME: { id: 'DEC_PALINDROME', label: 'Decimal Palindrome', emoji: '🪞', ep: 1e7 },
};
const WORLD = {
  '7.14159': { ep: 1e3, badges: ['A'] },
  '3.14159': { ep: 5e9, badges: ['A', 'THREE', 'FIB'] },
  '1.14159': { ep: 2e3, badges: ['A'] },
  '7.17119': { ep: 4e6, badges: ['A', 'TWO_WAY'] },
  '6.24159': { ep: 7e9, badges: ['A', 'CONSTANT_TAU'] },
  '7.14150': { ep: 8e9, badges: ['A', 'NOT_A_NUMBER'] },
  '7.14100': { ep: 6e9, badges: ['A', 'NOTHINGNESS'] },
  '7.00000': { ep: 4e9, badges: ['A', 'DECIMAL_WHOLE'] },
  '5.678': { ep: 3e9, badges: ['A', 'ONE_DIGIT'] },
  '275391.22': { ep: 4e9, badges: ['A', 'DEC_PALINDROME'] },
  '275391.2': { ep: 2e3, badges: ['A', 'DEC_PALINDROME'] },
  '7.14129': { ep: 3e9, badges: ['A', 'DECIMAL_ACROSS_7.14129'] },
  '7.14259': { ep: 4e9, badges: ['A', 'DEC_POWER_OF_THREE'] },
  '7.14959': { ep: 9e9, badges: ['A', 'DEC_POWER_OF_THREE'] },
  '9.14159': { ep: 5e9, badges: ['A', 'POWER_OF_THREE'] },
  '2.14159': { ep: 9e3, badges: ['A', 'RIGHT'] },
  '7.14158': { ep: 2e3, badges: ['A', 'RIGHT'] },
  '3.14159+2i': { ep: 5e9, badges: ['A', 'THREE', 'FIB'] },
  '3.14159+2i+5j+0k': { ep: 5e9, badges: ['A', 'THREE', 'FIB'] },
  '7.14159+7i': { ep: 2e9, badges: ['A', 'IMAGINARY_X'] },
  '-12': { ep: 1e3, badges: ['B'] },
  '-13': { ep: 5e6, badges: ['B', 'NEG_TOP'] },
};
const analyseWorld = number => {
  const known = WORLD[number] ?? { ep: 1e3, badges: ['A'] };
  return { number, ep: known.ep, badges: known.badges, trashestPenalty: 0 };
};
const world = (options = {}) => page({
  analyse: analyseWorld,
  extra: { z: { resolveBadge: id => DEFS[id] ?? MORE[id] ?? null, fixedBadgeIds: () => [...Object.keys(DEFS), ...Object.keys(MORE)], negativeVersionOf: badge => (badge.id === 'A' ? { id: 'NEG_TOP' } : null) } },
  ...options,
});

test('a jar rewrites the number: the Three jar turns 7.14159 into 3.14159', async () => {
  const reply = await world().jar('7.14159', 'THREE');
  assert.equal(reply.ok, true);
  assert.deepEqual([reply.reason, reply.estimated, reply.complete], ['', true, true]);
  assert.deepEqual(reply.after, { ep: 5e9, rarity: 'rare', number: '3.14159', edits: 1 });
  assert.equal(reply.ep, 1e3);
  assert.equal(reply.number, '7.14159');
});

test('a badge that needs a bigger rewrite than can be found has no predicted number', async () => {
  const far = await world().jar('7.14159', 'FAR');
  assert.deepEqual([far.ok, far.reason, far.estimated, far.after], [true, '', false, null]);
});

test('Whole in Disguise turns every decimal into zero, however many there are', async () => {
  const checked = await world().jar('7.14159', 'DECIMAL_WHOLE');
  assert.deepEqual(checked.after, { ep: 4e9, rarity: 'rare', number: '7.00000', edits: 5 });
  assert.equal((await world().jar('12', 'DECIMAL_WHOLE')).reason, 'needsDecimal');
});

test('the negative version of a badge is checked in its place, and only goes to a negative number', async () => {
  const taken = await world().jar('-12', 'A', true);
  assert.deepEqual([taken.reason, taken.badge.id, taken.after?.number, taken.after?.ep], ['', 'NEG_TOP', '-13', 5e6]);
  assert.equal((await world().jar('12', 'A', true)).reason, 'needsNegative');
  assert.equal((await world().jar('-12', 'B', true)).ok, false, 'a badge without a negative version cannot be checked as one');
  assert.equal((await world().list()).badges.find(badge => badge.id === 'A').negative, true);
});

test('the best jars are the numbers jars would make, best first, with every badge that makes each', async () => {
  const best = await world().best({ number: '7.14159', radius: 2, leaveOut: { constants: true, arrows: true, rare: true } });
  assert.equal(best.ok, true);
  assert.equal(best.complete, true);
  assert.equal(best.rows[0].number, '3.14159', 'the Three jar’s result tops the list because it is worth the most');
  assert.deepEqual(best.rows[0].badges.map(badge => badge.id).sort(), ['FIB', 'THREE']);
  assert.equal(best.rows[0].edits, 1);
  assert.ok(best.rows.every((row, index) => index === 0 || best.rows[index - 1].ep >= row.ep), 'ranked by the EP of the number');
  assert.ok(best.rows.every(row => row.ep > best.ep && row.gain === row.ep - best.ep), 'only results that beat the number');
  assert.equal(best.rows.some(row => row.number === '1.14159'), false, 'a result worth less than the number is not listed');
});

test('constants, two-number badges, and NaN and Nothingness can be left out of the best jars', async () => {
  const ids = result => result.rows.flatMap(row => row.badges.map(badge => badge.id));
  const everything = ids(await world().best({ number: '7.14159', radius: 2 }));
  for (const id of ['NOT_A_NUMBER', 'NOTHINGNESS', 'CONSTANT_TAU', 'TWO_WAY', 'DECIMAL_ACROSS_7.14129']) assert.ok(everything.includes(id), id + ' is ranked by default');
  const none = ids(await world().best({ number: '7.14159', radius: 2, leaveOut: { constants: true, arrows: true, rare: true, across: true } }));
  for (const id of ['NOT_A_NUMBER', 'NOTHINGNESS', 'CONSTANT_TAU', 'TWO_WAY', 'DECIMAL_ACROSS_7.14129']) assert.equal(none.includes(id), false, id + ' is left out');
  const noAcross = ids(await world().best({ number: '7.14159', radius: 2, leaveOut: { across: true } }));
  assert.deepEqual(['DECIMAL_ACROSS_7.14129', 'TWO_WAY', 'NOT_A_NUMBER'].map(id => noAcross.includes(id)), [false, true, true], 'the across-the-point option leaves out only that family');
  const some = ids(await world().best({ number: '7.14159', radius: 2, leaveOut: { rare: true } }));
  assert.deepEqual(['NOT_A_NUMBER', 'NOTHINGNESS', 'CONSTANT_TAU', 'TWO_WAY'].map(id => some.includes(id)), [false, false, true, true], 'each option leaves out only its own badges');
});

test('non-decimal badges are searched on decimal numbers, and the kind can be narrowed', async () => {
  const all = await world().best({ number: '7.14159', radius: 2 });
  assert.ok(all.rows.some(row => row.badges.some(badge => badge.group === 'other')), 'plain badges are in the list');
  const decimal = await world().best({ number: '7.14159', radius: 2, group: 'decimal' });
  assert.ok(decimal.rows.length > 0 && decimal.rows.every(row => row.badges.every(badge => badge.group === 'decimal')));
  const plain = await world().best({ number: '7.14159', radius: 2, group: 'other' });
  assert.ok(plain.rows.every(row => row.badges.every(badge => badge.group === 'other')));
});

test('only jars I have ranks the numbers the player’s own jars would make', async () => {
  // page() installs its own fetch, so the fake jar list goes in after it.
  const ask = (response, status) => { const game = world(); jars(response, status); return game.best({ number: '7.14159', radius: 2, owned: true }); };
  const reply = await ask({ jars: [{ id: 'j1', badge: 'THREE', rarity: 'common' }, { id: 'j2', badge: { id: 'THREE' } }, { id: 'j3', badge: 'TWO_WAY' }, { id: 'j4', badge: null }] });
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.rows.map(row => [row.number, row.badges.map(badge => [badge.id, badge.count])]), [['3.14159', [['THREE', 2]]], ['7.17119', [['TWO_WAY', 1]]]], 'best first, with how many jars hold each badge');
  assert.equal(reply.jars, 4);
  assert.deepEqual((await ask([{ badge: 'THREE' }])).rows.map(row => row.number), ['3.14159'], 'a plain list works too');
  const out = await ask({ error: 'Sign in to use the shop.' }, 401);
  assert.deepEqual([out.ok, /Sign in/.test(out.error)], [false, true]);
  assert.deepEqual((await ask({ jars: [] })).rows, [], 'no jars, nothing to rank');
});

test('a jar can cut the whole part or the decimals as well as swap digits', async () => {
  const single = await world().jar('573951.678', 'ONE_DIGIT');
  assert.deepEqual(single.after, { ep: 3e9, rarity: 'rare', number: '5.678', edits: 5 }, 'Single Digit removes five digits and keeps the first');
  const palindrome = await world().jar('275391.2481032', 'DEC_PALINDROME');
  assert.deepEqual([palindrome.after.number, palindrome.after.ep, palindrome.after.edits], ['275391.22', 4e9, 5], 'five digits removed from the decimals leaves a palindrome, which beats a one-digit decimal that needs six');
});

test('a power or magnitude becomes the NEAREST number that has it, not the one with the most EP', async () => {
  // 7.14959 is also a decimal power of three and worth more, but 7.14259 is nearer to 7.14159.
  const decimal = await world().jar('7.14159', 'DEC_POWER_OF_THREE');
  assert.deepEqual([decimal.after.number, decimal.after.ep], ['7.14259', 4e9]);
  const whole = await world().jar('7.14159', 'POWER_OF_THREE');
  assert.deepEqual([whole.after.number, whole.after.ep], ['9.14159', 5e9], 'the whole part moves to the nearest power');
});

test('with equal actions, a jar prefers the change furthest to the right, even when another is worth more', async () => {
  const reply = await world().jar('7.14159', 'RIGHT');
  assert.deepEqual([reply.after.number, reply.after.ep, reply.after.edits], ['7.14158', 2e3, 1]);
});

// A fake game whose badges follow their descriptions, so the rules read from the descriptions can be followed.
const SELF_POWERS = new Set(Array.from({ length: 12 }, (_, i) => String(BigInt(i + 1) ** BigInt(i + 1))));
function describedWorld() {
  const defs = {
    A: { id: 'A', label: 'Alpha', emoji: '🅰️', ep: 10 },
    BIG_BROTHER: { id: 'BIG_BROTHER', label: 'Big Brother', emoji: '👁️', ep: 1e9, description: 'Contains "1984".' },
    HYDROGEN: { id: 'HYDROGEN', label: 'Hydrogen (1)', emoji: '💧', ep: 1e6, description: 'Contains exactly one "1".' },
    EON: { id: 'EON', label: 'Eon', emoji: '⏳', ep: 1e7, description: 'Ends in five zeros.' },
    'DEC_AT_8_HYDROGEN': { id: 'DEC_AT_8_HYDROGEN', label: 'Decimal Hydrogen · 8 places', emoji: '💧', ep: 1e6, description: 'Fractional digits: Contains exactly one "1".' },
    EXACT_NICE: { id: 'EXACT_NICE', label: 'Exact Nice', emoji: '😏', ep: 1e8, description: 'Exactly "69".' },
    OUROBOROS: { id: 'OUROBOROS', label: 'Ouroboros', emoji: '🐍', ep: 1e7, description: 'A number raised to itself: nⁿ (1¹, 2², ... 7⁷).' },
    HOMOGENEOUS: { id: 'HOMOGENEOUS', label: 'Homogeneous', emoji: '🟦', ep: 1e12, description: 'All digits are the same.' },
    HETEROGENEOUS: { id: 'HETEROGENEOUS', label: 'Heterogeneous', emoji: '🌈', ep: 5e8, description: 'No repeated digits.' },
    DEC_AT_5_PRIME: { id: 'DEC_AT_5_PRIME', label: 'Decimal Prime Number · 5 places', emoji: '🔢', ep: 1e13, description: 'Fractional digits: Divisible only by 1 and itself.' },
    GOOGOLOGY_OMEGA: { id: 'GOOGOLOGY_OMEGA', label: 'Omega Naught', emoji: 'ω', ep: 1e15, description: 'Exactly 1234567890: every digit counted once, in order.' },
  };
  const analyse = number => {
    const whole = String(number).replace(/^[-−]/, '').split('.')[0];
    const badges = ['A'];
    if (whole.includes('1984')) badges.push('BIG_BROTHER');
    if (whole.split('1').length === 2) badges.push('HYDROGEN');
    if (/00000$/.test(whole)) badges.push('EON');
    if (whole === '69') badges.push('EXACT_NICE');
    if (/^(\d)\1+$/.test(whole)) badges.push('HOMOGENEOUS');
    if (whole.length > 1 && new Set(whole).size === whole.length) badges.push('HETEROGENEOUS');
    if (SELF_POWERS.has(whole)) badges.push('OUROBOROS');
    if ((String(number).split('.')[1] ?? '').length === 5) badges.push('DEC_AT_5_PRIME');
    if (whole === '1234567890') badges.push('GOOGOLOGY_OMEGA');
    return { number, ep: 10 + badges.reduce((sum, id) => sum + (defs[id].ep), 0), badges, trashestPenalty: 0 };
  };
  return page({ analyse, extra: { z: { resolveBadge: id => defs[id] ?? null, fixedBadgeIds: () => Object.keys(defs), negativeVersionOf: () => null } } });
}

test('badges that ask for text are built from their descriptions, however many digits that takes', async () => {
  const contains = await describedWorld().jar('573951.678', 'BIG_BROTHER');
  assert.deepEqual([contains.after.number, contains.after.edits], ['571984.678', 3], 'the 1984 replaces the three digits that differ least');
  const exact = await describedWorld().jar('573951.678', 'EXACT_NICE');
  assert.deepEqual([exact.after.number, exact.after.edits], ['69.678', 5], 'an exact badge makes the whole part exactly that');
  const ends = await describedWorld().jar('573951.678', 'EON');
  assert.deepEqual([ends.after.number, ends.after.edits], ['500000.678', 5], 'five zeros on the end, nearest to the original');
});

test('Hydrogen-style badges keep exactly one of the digit, any number of digits', async () => {
  const many = await describedWorld().jar('111111.5', 'HYDROGEN');
  assert.match(many.after.number, /^1[02-9]{5}\.5$/, 'the five extra ones become other digits and the number keeps its six digits');
  assert.equal(many.after.edits, 5);
  const none = await describedWorld().jar('7.14159', 'HYDROGEN');
  assert.equal(none.after.edits, 1, 'a number with no 1 in its whole part gets one');
  assert.equal((await describedWorld().jar('573951.678', 'HYDROGEN')).reason, 'already', 'it already has exactly one, so the jar cannot give it again');
});

test('an element jar keeps the number of digits, so a badge for a different number of decimals cannot be given', async () => {
  const wrong = await describedWorld().jar('7.14159', 'DEC_AT_8_HYDROGEN');
  assert.deepEqual([wrong.reason, wrong.after], ['keepsLength', null]);
});

test('Ouroboros becomes the nearest n to the power n, well past the 7 in its description', async () => {
  assert.equal((await describedWorld().jar('573951.678', 'OUROBOROS')).after.number, '823543.678');
  assert.equal((await describedWorld().jar('9000000000', 'OUROBOROS')).after.number, '10000000000', '10 to the power 10 counts too');
  assert.equal((await describedWorld().jar('30', 'OUROBOROS')).after.number, '27');
});

test('Heterogeneous keeps up to ten different digits, so a long number becomes a ten-digit one', async () => {
  const long = (await describedWorld().jar('573951678123', 'HETEROGENEOUS')).after.number;
  assert.deepEqual([long.length, new Set(long).size], [10, 10], 'twelve digits cannot all differ, so it keeps ten');
  const short = (await describedWorld().jar('1122', 'HETEROGENEOUS')).after.number;
  assert.deepEqual([short.length, new Set(short).size], [4, 4], 'a short number keeps its length');
});

test('Homogeneous keeps the digits and is ranked even when it has to change many', async () => {
  const hom = await describedWorld().jar('5739516781234567', 'HOMOGENEOUS');
  assert.deepEqual([hom.after.number, hom.after.edits], ['5555555555555555', 13]);
  const best = await describedWorld().best({ number: '5739516781234567', radius: 1, leaveOut: {} });
  assert.ok(best.rows.some(row => row.badges.some(badge => badge.id === 'HOMOGENEOUS')), 'listed although it changes 13 digits');
});

test('decimal badges with a set number of places can be left out of the best jars', async () => {
  const ids = result => result.rows.flatMap(row => row.badges.map(badge => badge.id));
  assert.ok(ids(await describedWorld().best({ number: '573951.678', radius: 2 })).includes('DEC_AT_5_PRIME'), 'ranked by default');
  assert.equal(ids(await describedWorld().best({ number: '573951.678', radius: 2, leaveOut: { places: true } })).includes('DEC_AT_5_PRIME'), false);
});

test('a description that names an exact number without quotes is understood', async () => {
  const omega = await describedWorld().jar('573951678123', 'GOOGOLOGY_OMEGA');
  assert.equal(omega.after.number, '1234567890');
});

test('a complex or quaternion number is rewritten in its first number and keeps its imaginary part', async () => {
  const complex = await world().jar('7.14159+2i', 'THREE');
  assert.deepEqual([complex.after.number, complex.after.edits], ['3.14159+2i', 1], 'the Three jar changes 7 to 3 and leaves +2i alone');
  const quaternion = await world().jar('7.14159+2i+5j+0k', 'THREE');
  assert.deepEqual([quaternion.after.number, quaternion.after.edits], ['3.14159+2i+5j+0k', 1]);
  const best = await world().best({ number: '7.14159+2i', radius: 2, leaveOut: { constants: true, arrows: true, rare: true, across: true } });
  assert.equal(best.rows[0].number, '3.14159+2i');
  assert.ok(best.rows.every(row => row.number.endsWith('+2i')), 'no result touches the imaginary part');
});

test('a badge about the imaginary digits is looked for in the imaginary coefficient', async () => {
  const imaginary = await world().jar('7.14159+2i', 'IMAGINARY_X');
  assert.deepEqual([imaginary.after?.number, imaginary.after?.edits], ['7.14159+7i', 1]);
});
