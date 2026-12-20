import test from 'node:test';
import assert from 'node:assert/strict';
import { jarInPage } from '../game-page.js';
import { filterBadges, badgeIdFor, hyperMeta, labelFor, locateBadge, TYPES } from '../popup-jar.js';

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
  assert.equal(badgeIdFor(imaginary, { n: 4 }, 'sedenion', 15), 'HCOMPLEX_4_15_IMAGINARY_BASE_4_PRIME');
  assert.equal(badgeIdFor(imaginary, { n: 4 }, 'pathion', 31), 'HCOMPLEX_5_31_IMAGINARY_BASE_4_PRIME');
  assert.equal(badgeIdFor(imaginary, { n: 4 }, 'chingon', 63), 'HCOMPLEX_6_63_IMAGINARY_BASE_4_PRIME');
  assert.equal(badgeIdFor(imaginary, { n: 4 }, 'higher', 300, 9), 'HCOMPLEX_9_300_IMAGINARY_BASE_4_PRIME');
  assert.deepEqual(hyperMeta('higher', 9), { level: 9, parts: 511 });
  assert.equal(badgeIdFor(cross, { a: 2, b: 7 }, 'quaternion', 1), 'DECIMAL_CROSS_BRIDGE_ASCENT_2_7', 'only imaginary badges have a number type');
  assert.deepEqual(Object.keys(TYPES), ['complex', 'quaternion', 'octonion', 'sedenion', 'pathion', 'chingon', 'routon', 'voudon', 'higher']);
});

test('a negative decimal badge needs a number that is both, and a quaternion, octonion or higher badge needs a hypercomplex number', async () => {
  assert.equal((await page().jar('12', 'NEG_DECIMAL_X')).reason, 'needsDecimal');
  assert.equal((await page().jar('-12', 'NEG_DECIMAL_X')).reason, 'needsDecimal');
  assert.equal((await page().jar('1.5', 'NEG_DECIMAL_X')).reason, 'needsNegative');
  assert.equal((await page().jar('-1.5', 'NEG_DECIMAL_X')).reason, '');
  assert.equal((await page().jar('3+4i', 'HCOMPLEX_2_1_IMAGINARY_X')).reason, 'needsHyper');
  assert.equal((await page().jar('1+2i+3j+4k', 'HCOMPLEX_2_1_IMAGINARY_X')).reason, '');
  assert.equal((await page().jar('1+2e_1+3e_2+4e_3+5e_4+6e_5+7e_6+8e_7', 'IMAGINARY_X')).reason, '');
  assert.equal((await page().jar('1+2e_1+3e_2+4e_3+5e_4+6e_5+7e_6+8e_7', 'HCOMPLEX_2_1_IMAGINARY_X')).reason, '');
  assert.equal((await page().jar('1+2e₁+3e₂+4e₃+5e₄+6e₅+7e₆+8e₇', 'HCOMPLEX_2_1_IMAGINARY_X')).reason, '');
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
  const pathion = locateBadge(list, 'HCOMPLEX_5_20_IMAGINARY_X');
  assert.deepEqual([pathion.badge.id, pathion.type, pathion.part], ['IMAGINARY_X', 'pathion', 20]);
  const higher = locateBadge(list, 'HCOMPLEX_9_300_IMAGINARY_X');
  assert.deepEqual([higher.badge.id, higher.type, higher.level, higher.part], ['IMAGINARY_X', 'higher', 9, 300]);
  assert.equal(locateBadge(list, 'UNKNOWN'), null);
});

// A fake game whose badges follow real jar rules, so a rewrite can be followed digit by digit. A number earns a
// badge by its first number (the part before any imaginary part); a negative number earns the NEG_ version.
const isPrime = n => { if (n < 2) return false; for (let d = 2; d * d <= n; d++) if (n % d === 0) return false; return true; };
const RULES = {
  DIGIT_THREE: { label: 'Three', description: 'The number three.', earns: w => w === '3' },
  SIX_DIGITS: { label: 'Six Digits', description: 'Has exactly six digits.', earns: w => w.length === 6 },
  DOUBLE_NINE: { label: 'Double Nine', description: 'Ends in 99.', earns: w => w.endsWith('99') },
  MEANING: { label: 'Meaning of Life', description: 'Contains "42".', earns: w => w.includes('42') },
  SEMI_CLEAN: { label: 'Semi-Clean', description: 'Ends in a 5.', earns: w => w.endsWith('5') },
  ODD: { label: 'Odd', description: 'Not divisible by 2.', earns: w => Number(w.slice(-1)) % 2 === 1 },
  PAIR: { label: 'Pair', description: 'Contains a pair of matching digits.', earns: w => new Set(w).size < w.length },
  PALINDROME: { label: 'Palindrome', description: 'Reads the same forwards and backwards.', earns: w => w.length > 1 && w === [...w].reverse().join('') },
  HETEROGENEOUS: { label: 'Heterogeneous', description: 'No repeated digits.', earns: w => w.length > 1 && new Set(w).size === w.length },
  SIGNED_PRIMORIAL: { label: 'Primorial Magnitude', description: 'Its magnitude is the product of all prime numbers up to a given prime.', earns: w => ['2', '6', '30', '210', '2310', '30030', '510510'].includes(w) },
  SQUARE: { label: '2nd Power', description: 'A perfect square (n²).', earns: w => Number.isInteger(Math.sqrt(Number(w))) },
  TWIN_PRIME_MAGNITUDE: { label: 'Twin Prime Magnitude', description: 'Its magnitude is a prime two away from another prime.', earns: w => isPrime(Number(w)) && (isPrime(Number(w) - 2) || isPrime(Number(w) + 2)) },
  SCRAMBLE: { label: 'Scramble', description: 'All digits form a consecutive sequence when sorted.', earns: w => { const d = [...w].map(Number).sort((a, b) => a - b); return w.length > 1 && d.every((x, i) => i === 0 || x === d[i - 1] + 1); } },
  DECIMAL_WHOLE: { label: 'Whole in Disguise', description: 'Every fractional digit is zero.', earns: (w, d) => d.length > 0 && /^0+$/.test(d) },
  DEC_PALINDROME: { label: 'Decimal Palindrome', description: 'Fractional digits: Reads the same forwards and backwards.', earns: (w, d) => d.length > 1 && d.length <= 2 && d === [...d].reverse().join('') },
  DEC_SQUARE: { label: 'Decimal 2nd Power', description: 'Fractional digits: A perfect square (n²).', earns: (w, d) => d.length > 0 && d.length <= 2 && Number.isInteger(Math.sqrt(Number(d))) },
  CONSTANT_PI_5: { label: 'Pi · 5 places', description: 'Matches Pi through 5 fractional digits.', earns: (w, d) => w === '3' && d === '14159' },
  DECIMAL_CROSS_BRIDGE_ASCENT_1_5: { label: 'Ascending Across the Point · 1↔5', description: 'The combined digits strictly rise across the point.', earns: (w, d) => w + d === '123456' && d.length === 5 },
  DEC_AT_5_PRIME: { label: 'Decimal Prime Number · 5 places', description: 'Fractional digits: Divisible only by 1 and itself.', earns: (w, d) => d.length === 5 && isPrime(Number(d)) },
  HOMOGENEOUS: { label: 'Homogeneous', description: 'All digits are identical.', earns: w => w.length > 1 && new Set(w).size === 1 },
  BOOKENDS: { label: 'Bookends', description: 'The first two digits match the last two.', earns: w => w.length >= 4 && w.slice(0, 2) === w.slice(-2) },
  MIRROR_BOOKENDS: { label: 'Mirror Bookends', description: 'First two digits are reversed as the last two.', earns: w => w.length >= 4 && w.slice(0, 2) === [...w.slice(-2)].reverse().join('') },
  RHYME: { label: 'Rhyme', description: 'Contains the same 2+ digit substring twice.', earns: w => w.length >= 4 && w.slice(-4, -2) === w.slice(-2) },
  TRIPS: { label: 'Three of a Kind', description: 'Contains three identical digits.', earns: w => [...new Set(w)].some(ch => [...w].filter(c => c === ch).length === 3) },
  SLOPES: { label: 'Slopes', description: 'Digits never increase.', earns: w => w.length > 1 && [...w].every((c, i) => i === 0 || Number(c) <= Number(w[i - 1])) },
  STEPS: { label: 'Steps', description: 'Digits never decrease.', earns: w => w.length > 1 && [...w].every((c, i) => i === 0 || Number(c) >= Number(w[i - 1])) },
  HIGH_ROLLER: { label: 'High Roller', description: 'Contains only digits from 5 to 9.', earns: w => /^[5-9]+$/.test(w) },
  TURTLE: { label: 'Turtle', description: 'All consecutive digits differ by at most 1.', earns: w => w.length > 1 && [...w].every((c, i) => i === 0 || Math.abs(Number(c) - Number(w[i - 1])) <= 1) },
  FEATHER: { label: 'Feather', description: 'The sum of its digits is less than 15.', earns: w => [...w].reduce((s, c) => s + Number(c), 0) < 15 },
  HEAVY: { label: 'Heavy', description: 'The sum of its digits exceeds 45.', earns: w => [...w].reduce((s, c) => s + Number(c), 0) > 45 },
  COLOSSAL: { label: 'Colossal', description: 'A number greater than 999,000.', earns: w => BigInt(w) > 999000n },
  SELF_RUN_2_5: { label: '2 2s Together', description: 'Exactly 2 copies of digit 2 in the integer, all touching in one run.', earns: w => w.includes('22') && [...w].filter(c => c === '2').length === 2 },
  SIGNED_DERANGEMENT: { label: 'Derangement Magnitude', description: 'Derangement number.', earns: w => ['0', '1', '2', '9', '44', '265', '1854', '14833', '133496'].includes(w) },
  DEC_AT_2_VORTROX_EXACT: { label: 'Decimal Vortrox · 2 places', description: 'Fractional digits: 92.', earns: (w, d) => d === '92' },
  DECIMAL_PLACES_1: { label: '1 Decimal Place', description: 'Exactly 1 digits after the decimal point.', earns: (w, d) => d.length === 1 },
  PRIME: { label: 'Prime Number', description: 'Divisible only by 1 and itself.', earns: w => isPrime(Number(w)) },
};
const analyseRules = number => {
  const m = /^([-−]?)(\d+)(?:\.(\d+))?((?:[+\-−](?:\d+(?:\.\d+)?)?(?:[ijk]|e_[1-9]\d*|e[₁-₉][₀-₉]*))*)$/.exec(String(number).replace(/\s+/g, ''));
  if (!m) throw new Error('Enter coefficients such as 1+2i+3j+4k or 1+2e_1+3e_2.');
  const [, sign, whole, dec = ''] = m;
  const badges = Object.entries(RULES).filter(([, rule]) => rule.earns(whole, dec)).map(([id]) => (sign ? 'NEG_' + id : id));
  return { number, ep: 1000 * (1 + badges.length) ** 3, badges, trashestPenalty: 0 };
};
const defineRules = id => {
  const plain = id.replace(/^NEG_/, '');
  const rule = RULES[plain];
  return rule ? { id, label: (id.startsWith('NEG_') ? 'Negative ' : '') + rule.label, emoji: '🔹', ep: 1000, description: rule.description } : null;
};
const ruleWorld = () => page({
  analyse: analyseRules,
  extra: { z: { resolveBadge: defineRules, fixedBadgeIds: () => Object.keys(RULES), negativeVersionOf: badge => (badge.id.startsWith('NEG_') ? null : { id: 'NEG_' + badge.id }) } },
});
const afterOf = async (number, badge, negative = false) => (await ruleWorld().jar(number, badge, negative));

test('a jar applies its badge’s one rule: the nearest primorial, with the game’s own wording', async () => {
  const reply = await afterOf('573951.678', 'SIGNED_PRIMORIAL');
  assert.equal(reply.after.number, '510510.678', 'the whole part moves to the nearest primorial and the decimals stay');
  assert.deepEqual(reply.rule, { text: 'Becomes the nearest primorial number, keeping any minus sign, decimals and imaginary part.', sure: true, random: false });
});

test('powers become the nearest one, found even when it is far away', async () => {
  const reply = await afterOf('573951.678', 'SQUARE');
  assert.equal(reply.after.number, '574564.678', '758² is nearer than 757²');
  assert.equal(reply.rule.text, 'Becomes the nearest square number, keeping decimals and imaginary part (not below zero).');
  assert.equal((await afterOf('-12', 'SQUARE')).after, null, 'a power on a negative number cannot change it, so the jar stays full');
});

test('"counts up to the next" badges count up, keeping the minus sign', async () => {
  assert.equal((await afterOf('12', 'TWIN_PRIME_MAGNITUDE')).after.number, '13');
  const negative = await afterOf('-12.5', 'TWIN_PRIME_MAGNITUDE', true);
  assert.deepEqual([negative.badge.id, negative.after.number], ['NEG_TWIN_PRIME_MAGNITUDE', '-13.5']);
});

test('badges that write digits over the end do, and add digits when the number is shorter', async () => {
  assert.equal((await afterOf('573951.678', 'DOUBLE_NINE')).after.number, '573999.678');
  assert.equal((await afterOf('5.5', 'DOUBLE_NINE')).after.number, '99.5', 'a number shorter than the 99 gets digits added');
  assert.equal((await afterOf('573951.678', 'MEANING')).after.number, '573942.678');
  assert.equal((await afterOf('573951', 'SEMI_CLEAN')).after.number, '573955');
  assert.equal((await afterOf('573950', 'ODD')).after.number, '573951', 'raises the last digit by 1');
});

test('"keeps N digits" cuts the extra ones and adds random digits when shorter', async () => {
  const cut = await afterOf('4777777', 'SIX_DIGITS');
  assert.deepEqual([cut.after.number, cut.after.random], ['477777', false]);
  const added = await afterOf('123', 'SIX_DIGITS');
  assert.equal(added.after.random, true);
  assert.ok(/^123\d{3}$/.test(added.after.number), 'the first digits stay and random ones follow');
  assert.equal(added.rule.random, true);
});

test('copy, mirror and repeated-digit rules follow the game’s wording', async () => {
  assert.equal((await afterOf('123456', 'PAIR')).after.number, '123451', 'copies the first digit onto the last');
  assert.equal((await afterOf('123456', 'PALINDROME')).after.number, '123321', 'mirrors the first half onto the second');
  assert.equal((await afterOf('112233', 'HETEROGENEOUS')).after.number, '102435', 'each repeat becomes the smallest digit not used yet');
});

test('decimal badges use "at most 2 decimals (cuts extras)" and the same rule on the decimals', async () => {
  const mirror = await afterOf('275391.2481', 'DEC_PALINDROME');
  assert.equal(mirror.after.number, '275391.22', 'two decimals are kept, then mirrored');
  assert.equal(mirror.rule.text, 'With at most 2 decimals (cuts extras), mirrors the first half of its decimals onto the second half (adds random digits if shorter).');
  const square = await afterOf('12.34', 'DEC_SQUARE');
  assert.equal(square.after.number, '12.36', 'the decimals become the nearest square');
  assert.equal(square.rule.text, 'With at most 2 decimals (cuts extras), turns its decimals into the nearest square number (not below zero).');
  assert.equal((await afterOf('532791.3521923487', 'DECIMAL_WHOLE')).after.number, '532791.0000000000');
  assert.equal((await afterOf('12', 'DEC_PALINDROME')).reason, 'needsDecimal');
});

test('a badge with no simple rule changes the number as little as possible, one digit swap at a time', async () => {
  const reply = await afterOf('1235', 'SCRAMBLE');
  assert.equal(reply.after.number, '1234', 'the smallest change that earns it, not 4235');
  assert.deepEqual(reply.rule, { text: 'Changes your number as little as possible until it earns this badge.', sure: true, random: false });
});

test('a rule that does not earn the badge leaves the jar full, with no guess', async () => {
  const near = await afterOf('7.14159', 'CONSTANT_PI_5');
  assert.equal(near.after.number, '3.14159', 'one swap away: the small-changes fallback finds it');
  const far = await afterOf('7.14100', 'CONSTANT_PI_5');
  assert.deepEqual([far.ok, far.reason, far.after], [true, '', null], 'three swaps away is more than the game tries');
});

test('a guessed rule is marked as a guess, while confirmed digit rules are marked sure', async () => {
  const guess = await afterOf('1234', 'HOMOGENEOUS');
  assert.deepEqual([guess.after.number, guess.rule.sure], ['1111', false]);
  const confirmed = await afterOf('7.14159', 'DIGIT_THREE');
  assert.deepEqual([confirmed.after.number, confirmed.rule.sure], ['3.14159', true]);
  assert.equal((await afterOf('-7.14159', 'DIGIT_THREE')).after, null, 'DIGIT_* says (not below zero) and does not rewrite negative numbers');
  assert.equal((await afterOf('-7.14159', 'DIGIT_THREE', true)).after.number, '-3.14159', 'NEG_DIGIT_* keeps the minus sign');
});

test('real jar mechanics from /api/items/jars rewrite digits, sequences and decimals accurately', async () => {
  assert.equal((await afterOf('123456', 'BOOKENDS')).after.number, '123412');
  assert.equal((await afterOf('123456', 'MIRROR_BOOKENDS')).after.number, '123421');
  assert.equal((await afterOf('123456', 'RHYME')).after.number, '123434');
  assert.equal((await afterOf('552199', 'TRIPS')).after.number, '562155', 'other copies of the first digit go up 1');
  assert.equal((await afterOf('5836', 'SLOPES')).after.number, '5533');
  assert.equal((await afterOf('5382', 'STEPS')).after.number, '5588');
  assert.equal((await afterOf('1273', 'HIGH_ROLLER')).after.number, '5575');
  assert.equal((await afterOf('281', 'TURTLE')).after.number, '232');
  assert.equal((await afterOf('9876', 'FEATHER')).after.number, '9000');
  assert.equal((await afterOf('1234', 'HEAVY')).after.number, '999999');
  assert.equal((await afterOf('123', 'COLOSSAL')).after.number, '1111123');
  assert.equal((await afterOf('-123', 'COLOSSAL')).after, null, 'COLOSSAL is not below zero');
  assert.equal((await afterOf('25219', 'SELF_RUN_2_5')).after.number, '35322');
  assert.equal((await afterOf('14000', 'SIGNED_DERANGEMENT')).after.number, '14833');
  assert.equal((await afterOf('123.4567', 'DEC_AT_2_VORTROX_EXACT')).after.number, '123.92');
  assert.equal((await afterOf('123.4567', 'DECIMAL_PLACES_1')).after.number, '123.4');
  assert.equal((await afterOf('14', 'PRIME')).after.number, '17');
  assert.equal((await afterOf('-14', 'PRIME')).after, null, 'PRIME is not below zero');
});

test('owned imaginary jars with soul replacement replace the imaginary part when parts match', async () => {
  const analyseSoul = number => {
    const clean = String(number).replace(/\s+/g, '');
    const badges = clean.endsWith('+145i+8j+1k') ? ['HCOMPLEX_2_3_IMAGINARY_BASE_1_LOW_BALL'] : [];
    return { number, ep: 1000 + badges.length * 9000, badges, trashestPenalty: 0 };
  };
  const extra = {
    z: {
      resolveBadge: id => (id === 'HCOMPLEX_2_3_IMAGINARY_BASE_1_LOW_BALL'
        ? { id, label: 'Quaternion k · Low Ball · 1', emoji: '🔷', ep: 9000 }
        : null),
      fixedBadgeIds: () => ['HCOMPLEX_2_3_IMAGINARY_BASE_1_LOW_BALL'],
    },
  };
  const world = page({ analyse: analyseSoul, extra });
  jars({
    full: [{
      id: 'q1',
      badge: { id: 'HCOMPLEX_2_3_IMAGINARY_BASE_1_LOW_BALL' },
      steps: ["Replaces its imaginary part with the soul's, 145i+8j+1k."],
    }],
  });
  const quat = await world.best({ number: '573951.678+4i+5j+0k', owned: true });
  assert.equal(quat.rows[0].number, '573951.678+145i+8j+1k');
  assert.equal(quat.rows[0].badges[0].guess, false);
  // An octonion has different imaginary parts than a quaternion soul, so it must not apply.
  const oct = await world.best({ number: '573951+2e_1+3e_2+4e_3+5e_4+6e_5+7e_6+8e_7', owned: true });
  assert.equal(oct.rows.length, 0);
});

test('a complex, quaternion, octonion or higher number is rewritten in its first number; the imaginary part stays', async () => {
  assert.equal((await afterOf('573951+4i', 'DOUBLE_NINE')).after.number, '573999+4i');
  assert.equal((await afterOf('573951.678+4i+5j+0k', 'MEANING')).after.number, '573942.678+4i+5j+0k');
  const octonion = '573951.678+2e_1+3e_2+4e_3+5e_4+6e_5+7e_6+8e_7';
  assert.equal((await afterOf(octonion, 'DOUBLE_NINE')).after.number, '573999.678+2e_1+3e_2+4e_3+5e_4+6e_5+7e_6+8e_7');
  const sedenion = '573951+1e_1+2e_2-3e_15';
  assert.equal((await afterOf(sedenion, 'MEANING')).after.number, '573942+1e_1+2e_2-3e_15');
  const bestOct = await ruleWorld().best({ number: octonion, leaveOut: {} });
  assert.equal(bestOct.ok, true);
  assert.ok(bestOct.rows.some(row => row.number === '573999.678+2e_1+3e_2+4e_3+5e_4+6e_5+7e_6+8e_7'));
});

test('an imaginary jar on an octonion or sedenion rewrites the targeted e_k part', async () => {
  const analyseHyper = number => {
    const clean = String(number).replace(/\s+/g, '');
    const badges = [];
    if (/(?:^|[+\-])99e_6(?=[+\-]|$)/.test(clean)) badges.push('HCOMPLEX_3_6_IMAGINARY_X');
    if (/(?:^|[+\-])42e_15(?=[+\-]|$)/.test(clean)) badges.push('HCOMPLEX_4_15_IMAGINARY_X');
    return { number, ep: 1000 + badges.length * 5000, badges, trashestPenalty: 0 };
  };
  const extra = {
    z: {
      resolveBadge: id => ({
        HCOMPLEX_3_6_IMAGINARY_X: { id: 'HCOMPLEX_3_6_IMAGINARY_X', label: 'Octonion e_6 · Imaginary X', emoji: '🔷', ep: 5000 },
        HCOMPLEX_4_15_IMAGINARY_X: { id: 'HCOMPLEX_4_15_IMAGINARY_X', label: 'Sedenion e_15 · Imaginary X', emoji: '🔷', ep: 5000 },
      }[id] ?? null),
      fixedBadgeIds: () => ['HCOMPLEX_3_6_IMAGINARY_X', 'HCOMPLEX_4_15_IMAGINARY_X'],
    },
  };
  const world = page({ analyse: analyseHyper, extra });
  const octHit = await world.jar('12+2e_1+3e_2+4e_3+5e_4+6e_5+98e_6+8e_7', 'HCOMPLEX_3_6_IMAGINARY_X');
  assert.equal(octHit.after.number, '12+2e_1+3e_2+4e_3+5e_4+6e_5+99e_6+8e_7');
  const sedHit = await world.jar('12+2e_1+41e_15', 'HCOMPLEX_4_15_IMAGINARY_X');
  assert.equal(sedHit.after.number, '12+2e_1+42e_15');
  // Best jar with owned imaginary octonion/sedenion jar finds it too.
  jars({ full: [{ id: 'j1', badge: { id: 'HCOMPLEX_3_6_IMAGINARY_X' }, steps: [] }] });
  const ownedBest = await world.best({ number: '12+2e_1+3e_2+4e_3+5e_4+6e_5+98e_6+8e_7', owned: true });
  assert.equal(ownedBest.rows[0].number, '12+2e_1+3e_2+4e_3+5e_4+6e_5+99e_6+8e_7');
});

test('the best jars list the numbers jars would make, best first, with the badges that make each', async () => {
  const best = await ruleWorld().best({ number: '573951.678', leaveOut: {} });
  assert.equal(best.ok, true);
  assert.ok(best.rows.length > 3);
  assert.ok(best.rows.every((row, index) => index === 0 || best.rows[index - 1].ep >= row.ep), 'ranked by the EP of the number');
  assert.ok(best.rows.every(row => row.ep > best.ep && row.gain === row.ep - best.ep));
  const nine = best.rows.find(row => row.number === '573999.678');
  assert.deepEqual(nine.badges.map(badge => badge.id), ['DOUBLE_NINE']);
  assert.equal(nine.badges[0].guess, false, 'its rule was seen on a real jar');
  const confirmed = await ruleWorld().best({ number: '7.14159', leaveOut: {} });
  assert.equal(confirmed.rows.find(row => row.number === '3.14159').badges.find(badge => badge.id === 'DIGIT_THREE').guess, false);
  const guessed = await ruleWorld().best({ number: '1234', leaveOut: {} });
  assert.equal(guessed.rows.find(row => row.number === '1111').badges.find(badge => badge.id === 'HOMOGENEOUS').guess, true);
});

test('constants, two-number badges, across the point and set places can be left out of the best jars', async () => {
  const ids = result => result.rows.flatMap(row => row.badges.map(badge => badge.id));
  const withAll = ids(await ruleWorld().best({ number: '3.14158', leaveOut: {} }));
  assert.ok(withAll.includes('CONSTANT_PI_5'), 'ranked by default');
  assert.equal(ids(await ruleWorld().best({ number: '3.14158', leaveOut: { constants: true } })).includes('CONSTANT_PI_5'), false);
  const across = ids(await ruleWorld().best({ number: '1.23455', leaveOut: {} }));
  assert.ok(across.includes('DECIMAL_CROSS_BRIDGE_ASCENT_1_5'));
  assert.equal(ids(await ruleWorld().best({ number: '1.23455', leaveOut: { across: true } })).includes('DECIMAL_CROSS_BRIDGE_ASCENT_1_5'), false);
  assert.equal(ids(await ruleWorld().best({ number: '1.23455', leaveOut: { arrows: true } })).includes('DECIMAL_CROSS_BRIDGE_ASCENT_1_5'), false, 'the ↔ badge is a two-number badge');
});

test('only jars I have uses the jars in the game’s own list, with the rule written on each card', async () => {
  const ask = (response, status) => { const game = ruleWorld(); jars(response, status); return game.best({ number: '8620.5', owned: true }); };
  const reply = await ask({
    empty: 3,
    full: [
      { id: 'a', badge: { id: 'DOUBLE_NINE', name: 'Double Nine' }, steps: ['Writes 2 nines over the last 2 digits before the point (adds digits if shorter).'] },
      { id: 'b', badge: { id: 'DOUBLE_NINE', name: 'Double Nine' }, steps: ['Writes 2 nines over the last 2 digits before the point (adds digits if shorter).'] },
      { id: 'c', badge: { id: 'MEANING', name: 'Meaning of Life' }, steps: ['Writes 42 over the last 2 digits before the point (adds digits if shorter).'] },
      { id: 'd', badge: { id: 'SQUARE', name: '2nd Power' }, steps: ['Becomes the nearest square number, keeping decimals and imaginary part (not below zero).'] },
    ],
    spent: 2, opened: [], algorithm: [],
  });
  assert.equal(reply.ok, true);
  assert.equal(reply.jars, 4);
  const byBadge = Object.fromEntries(reply.rows.flatMap(row => row.badges.map(badge => [badge.id, { number: row.number, count: badge.count, guess: badge.guess }])));
  assert.deepEqual(byBadge, {
    DOUBLE_NINE: { number: '8699.5', count: 2, guess: false },
    MEANING: { number: '8642.5', count: 1, guess: false },
    SQUARE: { number: '8649.5', count: 1, guess: false },
  });
  const signedOut = await ask({ error: 'Sign in to use the shop.' }, 401);
  assert.deepEqual([signedOut.ok, /Sign in/.test(signedOut.error)], [false, true]);
  assert.deepEqual((await ask({ empty: 0, full: [], spent: 0, opened: [], algorithm: [] })).rows, [], 'no jars, nothing to rank');
});
