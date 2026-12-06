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

const withNegatives = extra => page({ extra: { z: { resolveBadge: id => DEFS[id] ?? null, fixedBadgeIds: () => Object.keys(DEFS), negativeVersionOf: badge => (badge.id === 'A' ? { id: 'NEG_TOP' } : null) } }, ...extra });

test('the negative version of a badge is checked in its place, and only goes to a negative number', async () => {
  const { jar } = withNegatives();
  const taken = await jar('-12', 'A', true);
  assert.deepEqual([taken.reason, taken.badge.id, taken.badge.label], ['', 'NEG_TOP', 'Minus Top']);
  assert.equal(taken.after.ep, 14100);
  assert.equal((await jar('12', 'A', true)).reason, 'needsNegative');
  const none = await jar('-12', 'B', true);
  assert.equal(none.ok, false, 'a badge without a negative version cannot be checked as one');
  const listed = (await withNegatives().list()).badges.find(badge => badge.id === 'A');
  assert.equal(listed.negative, true);
});

test('the best jar finder ranks the badges the number can take by the EP they add', async () => {
  const plain = await page().best({ number: '12', cap: 6 });
  assert.equal(plain.ok, true);
  assert.deepEqual(plain.rows.map(row => [row.id, row.gain]), [['C', 2000]], 'a number with no decimal, minus or imaginary part only takes the plain badges that add EP');
  const rich = await page().best({ number: '-1.5+2i', cap: 6 });
  assert.ok(rich.rows.every((row, index) => index === 0 || rich.rows[index - 1].gain >= row.gain));
  assert.equal(rich.rows.at(-1).id, 'DEC_1');
  const off = await page({ ep: 999 }).best({ number: '12', cap: 6 });
  assert.equal(off.ok, false, 'no ranking when the game’s scoring cannot be repeated for the number');
  const negatives = await withNegatives().best({ number: '-12', cap: 6, negatives: true });
  assert.ok(negatives.rows.some(row => row.negative && row.id === 'NEG_TOP'));
});

const MORE = {
  DECIMAL_WHOLE: { id: 'DECIMAL_WHOLE', label: 'Whole in Disguise', emoji: '🎭', ep: 1200 },
  NOT_A_NUMBER: { id: 'NOT_A_NUMBER', label: 'Not a Number', emoji: '🚫', ep: 9e9 },
  NOTHINGNESS: { id: 'NOTHINGNESS', label: 'Nothingness', emoji: '⚫', ep: 8e9 },
  CONSTANT_TAU: { id: 'CONSTANT_TAU', label: 'Tau', emoji: '🥧', ep: 7e9 },
  TWO_WAY: { id: 'TWO_WAY', label: 'Odd ↔ Pair', emoji: '↔️', ep: 6e9 },
};
const withMore = (options = {}) => page({
  ...options,
  extra: { z: { resolveBadge: id => DEFS[id] ?? MORE[id] ?? null, fixedBadgeIds: () => [...Object.keys(DEFS), ...Object.keys(MORE)], negativeVersionOf: () => null } },
});

test('Whole in Disguise scores the number with every decimal turned into 0', async () => {
  // The game scores 12.000 (with its zeros) far higher than 12.345.
  const analyse = number => (String(number) === '12.000' ? { number, ep: 5e10, badges: ['A'], trashestPenalty: 0 } : { number, ep: 13000, badges: ['A', 'B'], trashestPenalty: 0 });
  const checked = await withMore({ analyse }).jar('12.345', 'DECIMAL_WHOLE');
  assert.deepEqual([checked.reason, checked.after.ep, checked.becomes], ['', 5e10, '12.000']);
  assert.equal((await withMore({ analyse }).jar('12', 'DECIMAL_WHOLE')).reason, 'needsDecimal');
  const best = await withMore({ analyse }).best({ number: '12.345', cap: 6 });
  assert.equal(best.rows[0].id, 'DECIMAL_WHOLE', 'it tops the list when the zeros are worth more than anything else');
  assert.equal(best.rows[0].becomes, '12.000');
  const lower = await withMore({ analyse: number => ({ number, ep: 13000, badges: ['A', 'B'], trashestPenalty: 0 }) }).best({ number: '12.345', cap: 6 });
  assert.equal(lower.rows.some(row => row.id === 'DECIMAL_WHOLE'), false, 'not listed when zeroing the decimals would lose EP');
  const unrepeatable = await withMore({ analyse: number => (String(number) === '12.000' ? { number, ep: 5e10, badges: ['A'], trashestPenalty: 0 } : { number, ep: 999, badges: ['A', 'B'], trashestPenalty: 0 }) }).best({ number: '12.345', cap: 6 });
  assert.deepEqual([unrepeatable.ok, unrepeatable.exact, unrepeatable.rows.map(row => row.id)], [true, false, ['DECIMAL_WHOLE']], 'only Whole in Disguise can be ranked when the rest cannot be repeated');
});

test('constants, two-number badges, and NaN and Nothingness can be left out of the best jars', async () => {
  const ids = result => result.rows.map(row => row.id);
  const everything = ids(await withMore().best({ number: '12', cap: 6 }));
  for (const id of ['NOT_A_NUMBER', 'NOTHINGNESS', 'CONSTANT_TAU', 'TWO_WAY']) assert.ok(everything.includes(id), id + ' is ranked by default');
  const none = ids(await withMore().best({ number: '12', cap: 6, leaveOut: { constants: true, arrows: true, rare: true } }));
  for (const id of ['NOT_A_NUMBER', 'NOTHINGNESS', 'CONSTANT_TAU', 'TWO_WAY']) assert.equal(none.includes(id), false, id + ' is left out');
  const some = ids(await withMore().best({ number: '12', cap: 6, leaveOut: { rare: true } }));
  assert.deepEqual(['NOT_A_NUMBER', 'NOTHINGNESS', 'CONSTANT_TAU', 'TWO_WAY'].map(id => some.includes(id)), [false, false, true, true], 'each option leaves out only its own badges');
});

function jars(body, status = 200) {
  const text = globalThis.fetch;
  globalThis.fetch = async url => (String(url).includes('/api/items/jars') ? { ok: status >= 200 && status < 300, status, json: async () => body } : text(url));
}

test('only jars I have ranks the badges on the player’s own jars', async () => {
  // page() installs its own fetch, so the fake jar list goes in after it.
  const ask = (response, status, options = { have: ['B'] }) => { const game = page(options); jars(response, status); return game.best({ number: '12', owned: true }); };
  const reply = await ask({ jars: [{ id: 'j1', badge: 'C', rarity: 'common' }, { id: 'j2', badge: { id: 'C' } }, { id: 'j3', badge: 'A' }, { id: 'j4', badge: null }] });
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.rows.map(row => [row.id, row.count, row.gain, row.concrete]), [['A', 1, 10000, true], ['C', 2, 2000, true]], 'best first, with how many jars hold each badge');
  assert.equal(reply.jars, 4);
  assert.deepEqual((await ask([{ badge: 'A' }])).rows.map(row => row.id), ['A'], 'a plain list works too');
  const out = await ask({ error: 'Sign in to use the shop.' }, 401);
  assert.deepEqual([out.ok, /Sign in/.test(out.error)], [false, true]);
  assert.deepEqual((await ask({ jars: [] })).rows, [], 'no jars, nothing to rank');
});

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
