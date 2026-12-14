// Code that runs inside the game page (world MAIN), reached through chrome.scripting.executeScript.
//
// The game is a Vite build: its files are /assets/<name>-<hash>.js, where the hash is 8 characters
// of base64url (letters, digits, "-" and "_") taken from the file's content. It is the same for
// every visitor and changes when the game is rebuilt, so nothing here may spell a hashed file
// name. The entry bundle is found from the page's own <script> tag, other chunks from the names
// inside it, and everything exported is recognised by what it is, never by its minified name.
//
// Chrome serialises each function, so each one has to be fully self-contained. Dynamic import()
// is only written as "import(" in code, because the tests swap it for a fake loader.

// Turns a number or expression into what the checker shows: the score, every badge, the rarity.
export async function checkNumberInPage(number) {
  const fail = error => ({ ok: false, error });
  try {
    const entryUrl = [...document.scripts].map(script => script.src).find(src => /\/assets\/index-[\w-]+\.js(?:\?|$)/.test(src));
    if (!entryUrl) return fail('The game is still loading. Wait a moment and try again.');
    const entry = await import(entryUrl);
    const source = await (await fetch(entryUrl)).text();
    const chunk = source.match(/analyse-number-[\w-]{8}\.js/)?.[0];
    if (!chunk) return fail('The game changed in a way this version cannot read. Check for an extension update.');
    const { analyseNumber } = await import(new URL(chunk, entryUrl).href);
    if (typeof analyseNumber !== 'function') return fail('The game changed in a way this version cannot read. Check for an extension update.');

    const analysis = analyseNumber(number);
    const totalScore = Number(analysis?.ep);
    const shown = String(analysis?.number ?? number);

    // The number card's rarity function takes (score, number). It is short, mentions "trashest" and
    // "trash", and is confirmed by what it does: the special numbers 404 and 666 get their own tiers.
    // (A near neighbour that takes a badge id instead would pass the text test and fail this one.)
    // A wrong rarity is worse than none, so nothing matching means no rarity.
    let rarity = null;
    for (const name of Object.keys(entry)) {
      try {
        const candidate = entry[name];
        if (typeof candidate !== 'function' || candidate.length !== 2) continue;
        const text = Function.prototype.toString.call(candidate);
        if (text.length > 600 || !text.includes('"trashest"') || !text.includes('"trash"')) continue;
        if (candidate(5, '404') !== 'error' || candidate(5, '666') !== 'devilish') continue;
        const tier = candidate(totalScore, shown);
        if (typeof tier === 'string' && tier) { rarity = { tier: tier === 'transcendant' ? 'transcendent' : tier, label: '' }; break; }
      } catch { rarity = null; }
    }

    const views = Array.isArray(analysis?.views) ? analysis.views : [];
    return {
      ok: true,
      rarity,
      result: {
        number: shown,
        totalScore,
        badges: views.map(view => ({
          id: String(view?.id ?? ''), label: String(view?.label ?? view?.id ?? ''), emoji: String(view?.emoji ?? ''),
          score: Number(view?.score) || 0, isScoring: !!view?.isScoring, multiplier: view?.multiplier ?? null,
        })),
      },
    };
  } catch (error) {
    return fail(error?.message || 'The game could not analyze this number.');
  }
}

// Compares the prices the extension buys with against the game's own item definitions.
// `expected` is [{ id, name, price }]. Anything that differs, is missing, or is defined twice with
// different prices counts as a change, so a doubtful answer never lets a purchase through.
export async function checkCatalogInPage(expected) {
  const fail = error => ({ ok: false, error });
  try {
    const entryUrl = [...document.scripts].map(script => script.src).find(src => /\/assets\/index-[\w-]+\.js(?:\?|$)/.test(src));
    if (!entryUrl) return fail('The game is still loading.');
    const entry = await import(entryUrl);
    const live = new Map();
    const conflicts = new Set();
    for (const name of Object.keys(entry)) {
      let list;
      try { list = entry[name]; } catch { continue; }
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!item || typeof item !== 'object' || typeof item.id !== 'string' || typeof item.price !== 'number') continue;
        const seen = live.get(item.id);
        if (!seen) live.set(item.id, { name: item.name, price: item.price });
        else if (seen.price !== item.price) conflicts.add(item.id);
      }
    }
    if (!live.size) return fail('The game changed in a way this version cannot read. Check for an extension update.');
    const changed = [];
    for (const want of Array.isArray(expected) ? expected : []) {
      const have = live.get(want?.id);
      if (!have || conflicts.has(want.id) || have.price !== want.price || have.name !== want.name) changed.push(String(want?.id));
    }
    return { ok: true, checked: Array.isArray(expected) ? expected.length : 0, changed: changed.slice(0, 20) };
  } catch (error) {
    return fail(error?.message || 'Could not read the game’s items.');
  }
}

// ---------------------------------------------------------------------------------------------
// The jar tools. One function so the list, the check and the ranking share the game's rules; it runs
// in the game page (chrome.scripting, world MAIN), so it has to be completely self-contained.
//
//   jarInPage('list')                                 every badge a jar could hold
//   jarInPage('check', { number, badge, negative })   what one badge would do to a number
//   jarInPage('best',  { number, negatives, cap, group })   badges ranked by the EP they add
//
// The game's Full Soul Jar gives its one badge to the number you roll, if that number can hold it ("a
// badge of a decimal part, a minus sign or an imaginary part only goes to a number of that kind, and
// a number that already has it cannot take it"). The game's own function that totals a badge list is
// not exported, so this repeats its sum (best badge per family, then the four kinds of badge added
// together, capped) and only trusts it for a number after reproducing the game's own total from that
// number's own badges. The game's lookup is the authority on which badge ids exist.
// ---------------------------------------------------------------------------------------------
export async function jarInPage(op, input = {}) {
  const fail = error => ({ ok: false, error });
  const unreadable = 'The game changed in a way this version cannot read. Check for an extension update.';
  try {
    const entryUrl = [...document.scripts].map(script => script.src).find(src => /\/assets\/index-[\w-]+\.js(?:\?|$)/.test(src));
    if (!entryUrl) return fail('The game is still loading. Wait a moment and try again.');
    const entry = await import(entryUrl);
    const source = await (await fetch(entryUrl)).text();

    let badges = null, rules = null, negativeOnly = null, rarityOf = null;
    for (const name of Object.keys(entry)) {
      let value;
      try { value = entry[name]; } catch { continue; }
      try {
        if (typeof value === 'function') {
          if (rarityOf || value.length !== 2) continue;
          const text = Function.prototype.toString.call(value);
          if (text.length > 600 || !text.includes('"trashest"') || !text.includes('"trash"')) continue;
          if (value(5, '404') === 'error' && value(5, '666') === 'devilish') rarityOf = value;
        } else if (value instanceof Set) {
          if (value.has('NEGATIVE_PRIME') && value.has('ABSOLUTE_ZERO')) negativeOnly = value;
        } else if (value && typeof value === 'object') {
          if (typeof value.resolveBadge === 'function' && typeof value.fixedBadgeIds === 'function') badges = value;
          if (typeof value.isFractionalBadgeId === 'function' && typeof value.isImaginaryBadgeId === 'function') rules = value;
        }
      } catch { /* skip this export */ }
    }
    if (!badges || !rules) return fail(unreadable);

    const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key]));
    const get = id => { try { const badge = badges.resolveBadge(id); return badge && typeof badge.label === 'string' ? badge : null; } catch { return null; } };
    // The negative version of a badge, if the game has one: it takes the badge itself, not its id.
    const negativeOf = badge => {
      try {
        const made = badges.negativeVersionOf?.(badge);
        return made && typeof made.id === 'string' && made.id !== badge.id && !made.id.includes('undefined') ? get(made.id) : null;
      } catch { return null; }
    };
    const isDecimalBadge = badge => !!badge.decimal || rules.isFractionalBadgeId(badge.id) || (badge.id.startsWith('NEG_') && rules.isFractionalBadgeId(badge.id.slice(4)));
    const isImaginaryBadge = badge => rules.isImaginaryBadgeId(badge.id);
    // "A minus sign": the negative-only badges, the plain Negative Number badge and the NEG_ versions.
    const isNegativeBadge = badge => negativeOnly.has(badge.id) || badge.id === 'NEGATIVE_NUMBER' || badge.id.startsWith('NEG_');
    const groupOf = badge => (isImaginaryBadge(badge) ? 'imaginary' : isDecimalBadge(badge) ? 'decimal' : 'other');
    const summary = badge => ({ id: badge.id, label: badge.label, emoji: String(badge.emoji ?? ''), ep: Number(badge.ep) || 0, family: typeof badge.family === 'string' ? badge.family : '', group: groupOf(badge) });

    // ----- the list of badges a jar could hold -----
    const buildList = () => {
      const tokens = [...new Set(source.match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*\b/g) ?? [])].filter(token => token.length <= 40);
      const fixed = [...badges.fixedBadgeIds()].map(String);
      const list = [];
      const seen = new Set();
      // `badge` is the badge itself, or for a pattern a sample of it; `label` has {a}, {b} or {n} in a pattern.
      const push = (id, label, badge, params) => {
        if (seen.has(id)) return;
        seen.add(id);
        list.push({ ...summary(badge), id, label, negative: !!negativeOf(badge), ...(params ? { params } : {}) });
      };
      for (const id of fixed) { const badge = get(id); if (badge) push(id, badge.label, badge); }
      for (const id of fixed) { const badge = get(`DEC_${id}`); if (badge) push(`DEC_${id}`, badge.label, badge); }
      // Named decimal and imaginary badges that are not in the fixed list (e.g. "Halfway There").
      for (const token of tokens) {
        if (seen.has(token) || token.startsWith('NEG_')) continue;
        const badge = get(token);
        if (badge && groupOf(badge) !== 'other') push(token, badge.label, badge);
      }
      // A family whose badges take numbers. The first numbers that resolve give the label, in which they
      // are swapped for {a}, {b} or {n}.
      const swap = (label, shown, template) => {
        const at = label.lastIndexOf(shown);
        return at < 0 ? null : label.slice(0, at) + template + label.slice(at + shown.length);
      };
      const withNumber = (build, idTemplate) => {
        const first = [5, 3, 2, 4, 6, 1, 0, 7, 8, 9, 10].find(n => get(build(n)));
        if (first === undefined) return;
        const badge = get(build(first));
        const label = swap(badge.label, String(first), '{n}');
        if (!label) return;
        const min = [0, 1, 2, 3, 4, 5].find(n => get(build(n))) ?? first;
        const max = [99, 60, 40, 20, 10].find(n => get(build(n))) ?? first;
        push(idTemplate, label, badge, [{ key: 'n', min, max, value: first }]);
      };
      const withPair = (build, idTemplate) => {
        const first = [[2, 2], [1, 1], [2, 1], [1, 2], [2, 3], [3, 3], [3, 4], [4, 4], [4, 5], [6, 6]].find(([a, b]) => get(build(a, b)));
        if (!first) return;
        const badge = get(build(first[0], first[1]));
        const label = swap(badge.label, `${first[0]}↔${first[1]}`, '{a}↔{b}');
        if (!label) return;
        push(idTemplate, label, badge, [{ key: 'a', min: 1, max: 99, value: first[0] }, { key: 'b', min: 1, max: 99, value: first[1] }]);
      };
      for (const prefix of ['DECIMAL_CROSS', 'IMAGINARY_CROSS', 'IMAGINARY_PAIR', 'IMAGINARY_LINK', 'IMAGINARY_MATH']) {
        for (const kind of tokens) {
          // Kinds need different sizes to exist (an echo needs equal lengths, a quartet needs four digits).
          if (![[3, 3], [4, 4], [2, 4], [6, 6], [2, 2], [5, 5]].some(([a, b]) => get(`${prefix}_${kind}_${a}_${b}`))) continue;
          withPair((a, b) => `${prefix}_${kind}_${a}_${b}`, `${prefix}_${kind}_{a}_{b}`);
        }
      }
      withPair((a, b) => `DECIMAL_SOLID_${a}_${b}`, 'DECIMAL_SOLID_{a}_{b}');
      for (const id of fixed) {
        withNumber(n => `DEC_AT_${n}_${id}`, `DEC_AT_{n}_${id}`);
        withNumber(n => `IMAGINARY_BASE_${n}_${id}`, `IMAGINARY_BASE_{n}_${id}`);
        withNumber(n => `IMAGINARY_FRACTION_BASE_${n}_${id}`, `IMAGINARY_FRACTION_BASE_{n}_${id}`);
      }
      for (const token of tokens) if (get(`CONSTANT_${token}_5`)) withNumber(n => `CONSTANT_${token}_${n}`, `CONSTANT_${token}_{n}`);
      for (const stem of ['DECIMAL_PLACES', 'DECIMAL_INTEGER_DIGITS', 'DECIMAL_PI', 'IMAGINARY_EXACT', 'IMAGINARY_REAL_DIGITS', 'IMAGINARY_LENGTH']) {
        withNumber(n => `${stem}_${n}`, `${stem}_{n}`);
      }
      return list;
    };

    if (op === 'list') return { ok: true, badges: buildList() };
    if (!negativeOnly) return fail(unreadable);

    const chunk = source.match(/analyse-number-[\w-]{8}\.js/)?.[0];
    if (!chunk) return fail(unreadable);
    const { analyseNumber } = await import(new URL(chunk, entryUrl).href);
    if (typeof analyseNumber !== 'function') return fail(unreadable);

    const subjectOf = number => {
      const analysis = analyseNumber(number);
      const shown = String(analysis?.number ?? number);
      const text = shown.replace(/\s+/g, '');
      return {
        shown,
        ep: Number(analysis?.ep),
        have: new Set(Array.isArray(analysis?.badges) ? analysis.badges.map(String) : []),
        kind: {
          decimal: /\d\.\d/.test(text),
          negative: /^[-−]/.test(text),
          imaginary: /\d[ijk]|[ijk]$|[ijk]\d/.test(text) && !/^(NaN|∅)$/.test(text),
          hyper: /\d[jk]|[jk]$|[jk]\d/.test(text),
        },
      };
    };
    const tierOf = (score, shown) => {
      try { const tier = rarityOf?.(score, shown); return typeof tier === 'string' && tier ? (tier === 'transcendant' ? 'transcendent' : tier) : null; } catch { return null; }
    };
    // Why this number cannot take the badge ('' when it can).
    const judge = (s, badge) => {
      if (s.have.has(badge.id)) return 'already';
      if (isDecimalBadge(badge) && !s.kind.decimal) return 'needsDecimal';
      if (isNegativeBadge(badge) && !s.kind.negative) return 'needsNegative';
      if (isImaginaryBadge(badge) && !s.kind.imaginary) return 'needsImaginary';
      if (badge.id.startsWith('HCOMPLEX_') && !s.kind.hyper) return 'needsHyper';
      return '';
    };

    // ===== How a jar rewrites a number =====
    // From the game's own jar cards ("steps") and its description of the algorithm: a jar applies its badge's
    // ONE rule, written in words on its card, to the number's first number (the imaginary part stays). The game
    // scores the result once; if it earns the badge, it replaces the number, otherwise the jar stays full. A badge
    // with no simple rule, or whose rule cannot change the number (a power on a negative number), tries up to 180
    // small changes instead (never for a badge that writes digits over the end), keeping signs and the point, and
    // keeps the smallest that earns it.
    const pause = () => new Promise(resolve => setTimeout(resolve, 0));
    const GENERIC = 'Changes your number as little as possible until it earns this badge.';
    const SIGNED_TAIL = ', keeping any minus sign, decimals and imaginary part.';
    const PLAIN_TAIL = ', keeping decimals and imaginary part (not below zero).';
    const ORDINAL = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9 };
    const COUNT_WORD = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
    const nearestOf = (name, signed) => `Becomes the nearest ${name}${signed ? SIGNED_TAIL : PLAIN_TAIL}`;
    const nextOf = name => `Counts up to the next ${name}${SIGNED_TAIL}`;
    // Rules seen on real jars, by the badge's own id (its NEG_ and decimal versions follow from these).
    const KNOWN = {
      SCRAMBLE: GENERIC, SPY: GENERIC, AUTOMORPHIC_MAGNITUDE: GENERIC,
      TWIN_PRIME_MAGNITUDE: nextOf('twin prime'),
      PRIME_DIGIT_SUM_MAGNITUDE: nextOf('number whose digits add up to a prime'),
      PALINDROMIC_PRIME_MAGNITUDE: nextOf('prime palindrome'),
      SOPHIE_GERMAIN_MAGNITUDE: nextOf('Sophie Germain prime'),
      PERNICIOUS_MAGNITUDE: nextOf('number with a prime count of 1s in binary'),
      SIGNED_CATALAN: nearestOf('catalan number', true), SIGNED_PELL: nearestOf('pell number', true),
      SIGNED_MERSENNE: nearestOf('mersenne number', true), SIGNED_PRIMORIAL: nearestOf('primorial number', true),
      SIGNED_BELL: nearestOf('bell number', true), NEGATIVE_REPUNIT: nearestOf('number made only of 1s', true),
      SQUARE: nearestOf('square number'), CUBE: nearestOf('cube'), FIBONACCI: nearestOf('Fibonacci number'),
      POWER_OF_TWO: nearestOf('power of 2'), POWER_OF_TEN: nearestOf('power of 10'),
      HYPER_EXPONENT: nearestOf('perfect power (like 81 = 3⁴)'),
      ONE_DIGIT: 'Keeps only the first digit before the point.',
      HETEROGENEOUS: 'Turns each repeated digit before the point into the smallest digit not used yet.',
      DOUBLE_NINE: 'Writes 2 nines over the last 2 digits before the point (adds digits if shorter).',
      MEANING: 'Writes 42 over the last 2 digits before the point (adds digits if shorter).',
      PI_CONTAINS_3: 'Writes 314 over the last 3 digits before the point (adds digits if shorter).',
      SEMI_CLEAN: 'Writes a 5 over the last digit before the point.',
      PAIR: 'Copies the first digit before the point onto the last (adds random digits if shorter).',
      CONTIGUOUS_PAIR: 'Copies the second-to-last digit before the point onto the last (adds random digits if shorter).',
      CONTIGUOUS_SIXES: 'Copies the sixth-to-last digit before the point onto the last 5 (adds random digits if shorter).',
      POCKET_MIRROR: 'Copies the 2 digits before the point before the last 2 onto them, in reverse (adds random digits if shorter).',
      PALINDROME: 'Mirrors the first half of its digits before the point onto the second half (adds random digits if shorter).',
      IDEA_BAZAAR_6: 'Changes each digit before the point to the nearest one that switches between prime (2, 3, 5, 7) and not (4, 6, 8, 9).',
      TRINITY: 'Keeps 3 kinds of digit: later kinds become its first digit, or end repeats new digits (adds random digits if shorter).',
      QUARTET: 'Keeps 4 kinds of digit: later kinds become its first digit, or end repeats new digits (adds random digits if shorter).',
      GAP_ONE: 'Sets the last digit before the point to the first plus 1 (minus 1 after a 9) (adds random digits if shorter).',
      ODD: 'Raises the last digit before the point by 1.',
      SEQUENCE_4: 'Makes the last 3 digits before the point count up by 1 from the one before (down near 9) (adds random digits if shorter).',
      MINI_SCRAMBLE: 'Makes the last 2 digits before the point count up by 1 from the one before (down near 9) (adds random digits if shorter).',
      ASCENSION: 'Sorts its digits before the point from low to high, dropping repeats and a 0.',
      LOW_BALL: 'Lowers every digit before the point above 4 to 4.',
      BINARY_SOUL: 'Lowers every digit before the point above 1 to 1.',
      DIVISIBLE_BY_THREE: 'Rounds every digit before the point to the nearest 0, 3, 6 or 9 (never a leading 0).',
      STROBOGRAMMATIC: 'Makes its digits before the point read the same upside down by mirroring the first half (2/3 become 1, 4/5 become 6, 7 becomes 8).',
      DECIMAL_WHOLE: 'Turns every decimal into 0.',
      SELF_COUNT_1_7: 'Turns each 1 into 2, then writes a 1 over the last digit before the point.',
    };
    for (const word of ['SIX', 'THREE', 'TWO', 'FOUR', 'FIVE']) KNOWN[`${word}_DIGITS`] = `Keeps ${COUNT_WORD[word.toLowerCase()]} digits before the point: cuts the extra ones, or adds random digits if shorter.`;
    const POWER_WORDS = { FOURTH: 'fourth', FIFTH: 'fifth', SIXTH: 'sixth', SEVENTH: 'seventh', EIGHTH: 'eighth', NINTH: 'ninth', TENTH: 'tenth', ELEVENTH: 'eleventh', THIRTEENTH: 'thirteenth', SEVENTEENTH: 'seventeenth', NINETEENTH: 'nineteenth' };
    for (const [key, word] of Object.entries(POWER_WORDS)) KNOWN[`${key}_POWER`] = nearestOf(`${word} power`);
    const CONFIRMED = new Set(Object.keys(KNOWN));

    const splitId = id => {
      const m = /^(NEG_)?(?:DEC_AT_(\d+)_|DEC_)?(.*)$/.exec(id);
      return { neg: !!m[1], at: m[2] ? Number(m[2]) : 0, decimal: /^(?:NEG_)?DEC_/.test(id), base: m[3] };
    };
    const wordOf = badge => String(badge.label ?? '').replace(/ Magnitude$| Number$/i, '').replace(/^Decimal /, '').toLowerCase();
    // The rule of one plain badge, in the game's wording: known from real jars, or worked out from its description.
    const baseSentence = (base, badge) => {
      if (KNOWN[base]) return { text: KNOWN[base], sure: true };
      if (/^DECIMAL_CROSS_/.test(base)) return { text: GENERIC, sure: true };
      if (base === 'DUALITY') return { text: 'Keeps 2 kinds of digit: later kinds become its first digit, or end repeats new digits (adds random digits if shorter).', sure: false };
      const run = /^CONTIGUOUS_(TRIPS|QUADS|FIVES)$/.exec(base);
      if (run) { const n = { TRIPS: 3, QUADS: 4, FIVES: 5 }[run[1]]; const word = Object.keys(ORDINAL).find(key => ORDINAL[key] === n); return { text: `Copies the ${word}-to-last digit before the point onto the last ${n - 1} (adds random digits if shorter).`, sure: false }; }
      if (/^POLYGON_/.test(base)) return { text: nearestOf(`${wordOf(badge).replace(/ magnitude$/, '')} number`), sure: true };
      const description = String(get(base)?.description ?? badge.description ?? '');
      let m;
      if ((m = /^Has exactly (one|two|three|four|five|six|seven|eight|nine) digits?\.$/.exec(description))) return { text: COUNT_WORD[m[1]] === 1 ? KNOWN.ONE_DIGIT : `Keeps ${COUNT_WORD[m[1]]} digits before the point: cuts the extra ones, or adds random digits if shorter.`, sure: false };
      if (/^Ends in a zero\.$/.test(description)) return { text: 'Writes 0 over the last digit before the point.', sure: false };
      if ((m = /^Ends in (?:a |")?(\d+)"?\.$/.exec(description))) return { text: `Writes ${m[1]} over the last ${m[1].length} digits before the point (adds digits if shorter).`, sure: false };
      if ((m = /^Ends in (double|triple|four|five) zeros\.$/.exec(description))) { const n = { double: 2, triple: 3, four: 4, five: 5 }[m[1]]; return { text: `Writes ${'0'.repeat(n)} over the last ${n} digits before the point (adds digits if shorter).`, sure: false }; }
      if ((m = /^Contains "(\d+)"\.$/.exec(description))) return { text: `Writes ${m[1]} over the last ${m[1].length} digits before the point (adds digits if shorter).`, sure: false };
      if ((m = /^Contains exactly one "(\d)"\.$/.exec(description))) return { text: `Keeps one ${m[1]}: turns each extra ${m[1]} after the first into the next digit, or writes a ${m[1]} over the last digit if there is none.`, sure: false };
      if ((m = /^Exactly "(\d+)"\.$/.exec(description)) || (m = /^Exactly (\d+)[:.]/.exec(description))) return { text: `Becomes exactly ${m[1]}, keeping decimals and imaginary part.`, sure: false };
      if ((m = /^The number (zero|one|two|three|four|five|six|seven|eight|nine)\.$/.exec(description))) return { text: `Becomes exactly ${['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'].indexOf(m[1])}, keeping decimals and imaginary part.`, sure: false };
      if (/^HOMOGENEOUS$/.test(base)) return { text: 'Turns every digit before the point into its first digit.', sure: false };
      if (/^(PRIME|EMIRP_MAGNITUDE|SAFE_PRIME_MAGNITUDE|HAPPY_MAGNITUDE|HAPPY_PRIME_MAGNITUDE)$/.test(base)) return { text: nextOf(`${wordOf(badge)} number`), sure: false };
      if (/^(SIGNED_|.*_POWER$|FACTORIAL$|PRONIC$|PERFECT_NUMBER$|OUROBOROS$|HYPER_)/.test(base)) return { text: nearestOf(`${wordOf(badge)} number`, /^SIGNED_/.test(base)), sure: false };
      return { text: GENERIC, sure: false };
    };
    const decimalClause = text => text
      .replace(/^Becomes the nearest (.+?), keeping any minus sign, decimals and imaginary part\.$/, 'turns its decimals into the nearest $1.')
      .replace(/^Becomes the nearest (.+?), keeping decimals and imaginary part \(not below zero\)\.$/, 'turns its decimals into the nearest $1 (not below zero).')
      .replace(/digits before the point/g, 'decimals').replace(/digit before the point/g, 'decimal')
      .replace(/^Turns each repeated digit/, 'Turns each repeated decimal').replace(/^Lowers every digit/, 'Lowers every decimal').replace(/^Rounds every digit/, 'Rounds every decimal')
      .replace(/^./, c => c.toLowerCase());
    // The sentence the game shows on a jar of this badge.
    const sentenceFor = badge => {
      const { neg, at, decimal, base } = splitId(badge.id);
      const { text, sure } = baseSentence(base, badge);
      if (text === GENERIC) return { text, sure };
      let sentence = text;
      if (neg && sentence.endsWith(PLAIN_TAIL)) sentence = sentence.slice(0, -PLAIN_TAIL.length) + SIGNED_TAIL;
      if (/^Turns every decimal into 0\./.test(sentence)) return { text: sentence, sure };
      if (decimal) {
        const clause = decimalClause(sentence);
        sentence = at ? `With ${at} decimals (cuts extras or adds random digits), ${clause}` : `With at most 2 decimals (cuts extras), ${clause}`;
      }
      return { text: sentence, sure };
    };

    // ----- numbers -----
    const parseNumber = text => { const m = /^([-−+]?)(\d+)(?:\.(\d+))?$/.exec(text); return m ? { sign: m[1], whole: m[2], dec: m[3] ?? '' } : null; };
    const levenshtein = (a, b) => {
      let row = Array.from({ length: b.length + 1 }, (_, i) => i);
      for (let i = 1; i <= a.length; i++) {
        const next = [i];
        for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        row = next;
      }
      return row[b.length];
    };
    const memo = new Map();
    const evaluate = text => {
      if (memo.has(text)) return memo.get(text);
      let result = null;
      try {
        const analysis = analyseNumber(text);
        const ep = Number(analysis?.ep);
        if (Array.isArray(analysis?.badges) && Number.isFinite(ep)) result = { number: String(analysis.number ?? text), ep, badges: new Set(analysis.badges.map(String)) };
      } catch { /* not a number the game can read */ }
      memo.set(text, result);
      return result;
    };
    const splitTarget = (shown, part) => {
      const text = shown.replace(/\s+/g, '');
      const m = /^([-−+]?\d+(?:\.\d+)?)?((?:[+\-−]?\d+(?:\.\d+)?[ijk])+)$/.exec(text);
      if (!m) return { base: text, prefix: '', suffix: '' };
      const real = m[1] ?? '';
      const tail = m[2];
      if (part >= 1 && part <= 3) {
        const letter = 'ijk'[part - 1];
        for (const term of tail.matchAll(/([+\-−]?)(\d+(?:\.\d+)?)([ijk])/g)) {
          if (term[3] !== letter) continue;
          const start = real.length + term.index + term[1].length;
          return { base: term[2], prefix: text.slice(0, start), suffix: text.slice(start + term[2].length) };
        }
      }
      return real ? { base: real, prefix: '', suffix: tail } : { base: '0', prefix: '', suffix: /^[+\-−]/.test(tail) ? tail : '+' + tail };
    };

    // ----- rules that rewrite digits -----
    let seed = 1;
    let usedRandom = false;
    const randomDigits = count => {
      usedRandom = true;
      let out = '';
      for (let i = 0; i < count; i++) { seed = (seed * 1664525 + 1013904223) % 4294967296; out += String(Math.floor((seed / 4294967296) * 10)); }
      return out;
    };
    const lastDigits = (w, k, text) => (w.length >= k ? w.slice(0, w.length - k) + text : text);
    const PRIME_DIGITS = new Set([2, 3, 5, 7]);
    const COMPOSITE_DIGITS = new Set([4, 6, 8, 9]);
    const nearestIn = (digit, allowed) => allowed.reduce((best, a) => (Math.abs(a - digit) < Math.abs(best - digit) ? a : best), allowed[0]);
    // [wording, how to make the function] - each function turns the digits of one part into new digits.
    const DIGIT_RULES = [
      [/^Keeps only the first digit before the point\.$/, () => w => w.slice(0, 1)],
      [/^Keeps (\d+) digits before the point: cuts the extra ones, or adds random digits if shorter\.$/, m => w => (w.length >= +m[1] ? w.slice(0, +m[1]) : w + randomDigits(+m[1] - w.length))],
      [/^Writes (\d+) nines over the last (\d+) digits before the point/, m => w => lastDigits(w, +m[2], '9'.repeat(+m[1]))],
      [/^Writes an? (\d) over the last digit before the point\./, m => w => lastDigits(w, 1, m[1])],
      [/^Writes (\d+) over the last (\d+) digits before the point/, m => w => lastDigits(w, +m[2], m[1])],
      [/^Copies the first digit before the point onto the last(?: (\d+))? /, m => w => {
        const k = m[1] ? +m[1] : 1;
        const x = w.length > k ? w : w + randomDigits(k + 1 - w.length);
        return x.slice(0, x.length - k) + x[0].repeat(k);
      }],
      [/^Copies the (second|third|fourth|fifth|sixth|seventh|eighth|ninth)-to-last digit before the point onto the last(?: (\d+))? /, m => w => {
        const n = ORDINAL[m[1]];
        const k = m[2] ? +m[2] : 1;
        const x = w.length >= n ? w : randomDigits(n - w.length) + w;
        return x.slice(0, x.length - k) + x[x.length - n].repeat(k);
      }],
      [/^Copies the (\d+) digits before the point before the last (\d+) onto them, in reverse/, m => w => {
        const a = +m[1], b = +m[2];
        const x = w.length >= a + b ? w : randomDigits(a + b - w.length) + w;
        return x.slice(0, x.length - b) + [...x.slice(x.length - b - a, x.length - b)].reverse().join('').slice(0, b);
      }],
      [/^Mirrors the first half of its digits before the point onto the second half/, () => w => {
        if (w.length < 2) return w;
        const half = Math.ceil(w.length / 2);
        return w.slice(0, half) + [...w.slice(0, Math.floor(w.length / 2))].reverse().join('');
      }],
      [/^Turns each repeated digit before the point into the smallest digit not used yet/, () => w => {
        const used = new Set(w.split('').filter((ch, i) => w.indexOf(ch) === i));
        const seen = new Set();
        return [...w].map(ch => {
          if (!seen.has(ch)) { seen.add(ch); return ch; }
          const free = [...'0123456789'].find(d => !used.has(d));
          if (free === undefined) return ch;
          used.add(free);
          return free;
        }).join('');
      }],
      [/^Keeps (\d+) kinds of digit: later kinds become its first digit, or end repeats new digits/, m => w => {
        const k = +m[1];
        const order = [...new Set(w)];
        if (order.length > k) { const keep = new Set(order.slice(0, k)); return [...w].map(ch => (keep.has(ch) ? ch : w[0])).join(''); }
        const digits = [...w];
        const used = new Set(digits);
        let need = k - used.size;
        for (let i = digits.length - 1; i > 0 && need > 0; i--) {
          if (digits.indexOf(digits[i]) === i) continue;
          const free = [...'0123456789'].find(d => !used.has(d));
          if (free === undefined) break;
          digits[i] = free; used.add(free); need--;
        }
        return digits.join('') + (need > 0 ? randomDigits(need) : '');
      }],
      [/^Sets the last digit before the point to the first plus 1 \(minus 1 after a 9\)/, () => w => {
        const x = w.length > 1 ? w : w + randomDigits(1);
        const first = Number(x[0]);
        return x.slice(0, -1) + String(first === 9 ? 8 : first + 1);
      }],
      [/^Raises the last digit before the point by 1\./, () => w => w.slice(0, -1) + String((Number(w.slice(-1)) + 1) % 10)],
      [/^Makes the last (\d+) digits before the point count up by 1 from the one before \(down near 9\)/, m => w => {
        const n = +m[1];
        const x = w.length > n ? w : randomDigits(n + 1 - w.length) + w;
        let prev = Number(x[x.length - n - 1]);
        // Counts up, or down when there is no room above (near 9).
        const step = prev + n <= 9 ? 1 : -1;
        let tail = '';
        for (let i = 0; i < n; i++) { prev = Math.min(9, Math.max(0, prev + step)); tail += prev; }
        return x.slice(0, x.length - n) + tail;
      }],
      [/^Sorts its digits before the point from low to high, dropping repeats and a 0\./, () => w => [...new Set(w)].filter(d => d !== '0').sort().join('') || '1'],
      [/^Lowers every digit before the point above (\d) to \1\./, m => w => [...w].map(ch => (Number(ch) > +m[1] ? m[1] : ch)).join('')],
      [/^Rounds every digit before the point to the nearest 0, 3, 6 or 9 \(never a leading 0\)\./, () => w => [...w].map((ch, i) => { const d = nearestIn(Number(ch), [0, 3, 6, 9]); return String(i === 0 && d === 0 && w.length > 1 ? 3 : d); }).join('')],
      [/^Changes each digit before the point to the nearest one that switches between prime/, () => w => {
        let prevPrime = null;
        return [...w].map(ch => {
          const d = Number(ch);
          let pool;
          if (prevPrime === null) pool = PRIME_DIGITS.has(d) || COMPOSITE_DIGITS.has(d) ? [d] : [2, 3, 5, 7, 4, 6, 8, 9];
          else pool = prevPrime ? [...COMPOSITE_DIGITS] : [...PRIME_DIGITS];
          const next = nearestIn(d, pool);
          prevPrime = PRIME_DIGITS.has(next);
          return String(next);
        }).join('');
      }],
      [/^Makes its digits(?: before the point)? read the same upside down by mirroring the first half/, () => w => {
        const flip = { 0: '0', 1: '1', 8: '8', 6: '9', 9: '6' };
        const near = { 2: '1', 3: '1', 4: '6', 5: '6', 7: '8' };
        const half = Math.floor(w.length / 2);
        const first = [...w.slice(0, half)].map(ch => (flip[ch] !== undefined ? ch : near[ch]));
        const middle = w.length % 2 ? [flip[w[half]] === w[half] ? w[half] : (near[w[half]] === '6' ? '8' : near[w[half]] ?? '1')] : [];
        return first.join('') + middle.join('') + [...first].reverse().map(ch => flip[ch]).join('');
      }],
      [/^Turns every decimal into 0\./, () => w => '0'.repeat(w.length)],
      [/^Turns each (\d) into (\d), then writes an? (\d) over the last digit before the point\./, m => w => lastDigits([...w].map(ch => (ch === m[1] ? m[2] : ch)).join(''), 1, m[3])],
      [/^Turns every digit before the point into its first digit\./, () => w => w[0].repeat(w.length)],
      [/^Keeps one (\d): turns each extra \1 after the first into the next digit, or writes a \1 over the last digit if there is none\./, m => w => {
        let seen = false;
        const x = [...w].map(ch => { if (ch !== m[1]) return ch; if (!seen) { seen = true; return ch; } return String((Number(ch) + 1) % 10); }).join('');
        return seen ? x : x.slice(0, -1) + m[1];
      }],
    ];
    // What a sentence asks for: { kind, ... } or null (nothing the checker can follow).
    const compile = sentence => {
      let m;
      if (sentence === GENERIC) return { kind: 'generic' };
      if (/^Turns every decimal into 0\.$/.test(sentence)) return { kind: 'digits', fn: w => '0'.repeat(w.length), decimals: { atMost: true, n: Infinity }, writes: false };
      if ((m = /^Becomes the nearest (.+?), keeping (any minus sign, )?decimals and imaginary part(?: \(not below zero\))?\.$/.exec(sentence))) return { kind: 'nearest', signed: !!m[2] };
      if (/^Counts up to the next .+, keeping any minus sign, decimals and imaginary part\.$/.test(sentence)) return { kind: 'next' };
      if ((m = /^Becomes exactly (\d+), keeping decimals and imaginary part\.$/.exec(sentence))) return { kind: 'exact', value: m[1] };
      let decimals = null;
      let clause = sentence;
      if ((m = /^With (at most )?(\d+) decimals \((?:cuts extras|cuts extras or adds random digits)\), (.+)$/.exec(sentence))) {
        decimals = { atMost: !!m[1], n: +m[2] };
        clause = m[3];
        if (/^turns its decimals into the nearest (.+?)(?: \(not below zero\))?\.$/.test(clause)) return { kind: 'nearestDecimals', decimals };
        clause = clause.replace(/\bdecimals\b/g, 'digits before the point').replace(/\bdecimal\b/g, 'digit before the point').replace(/^./, c => c.toUpperCase());
      }
      for (const [pattern, make] of DIGIT_RULES) {
        const hit = pattern.exec(clause);
        if (hit) return { kind: 'digits', fn: make(hit), decimals, writes: /^(Writes|Copies)\b/.test(clause) };
      }
      return null;
    };

    // ----- the numbers a jar can count to or step towards -----
    const bitLength = n => n.toString(2).length;
    const isqrt = n => { if (n < 2n) return n; let x = 1n << BigInt((bitLength(n) + 1) >> 1); for (;;) { const y = (x + n / x) >> 1n; if (y >= x) return x; x = y; } };
    const iroot = (n, k) => {
      if (n < 2n) return n;
      const K = BigInt(k);
      let x = 1n << BigInt(Math.ceil(bitLength(n) / k));
      for (;;) { const y = ((K - 1n) * x + n / x ** (K - 1n)) / K; if (y >= x) return x; x = y; }
    };
    // Values of the sparse families (powers, polygonal numbers, Fibonacci ...) just below and above w.
    const sparseAround = w => {
      const out = new Set();
      const keep = v => { if (v >= 0n) out.add(v); };
      const nearIn = (generate, cap = 400) => { let prev = null; let n = 0; for (const v of generate()) { if (v >= w) { if (prev !== null) keep(prev); keep(v); return; } prev = v; if (++n > cap) return; } if (prev !== null) keep(prev); };
      for (let k = 2; k <= 40; k++) { const r = iroot(w, k); for (let d = -1n; d <= 2n; d++) if (r + d >= 0n) keep((r + d) ** BigInt(k)); }
      for (const b of [2n, 3n, 5n, 6n, 7n, 10n, 11n, 12n, 13n]) nearIn(function* () { let v = 1n; for (;;) { yield v; v *= b; } }, 260);
      for (let sides = 3n; sides <= 40n; sides++) { const k0 = isqrt((2n * w) / (sides - 2n) + 1n); for (let d = -2n; d <= 2n; d++) { const k = k0 + d; if (k >= 1n) keep((k * ((sides - 2n) * k - (sides - 4n))) / 2n); } }
      const t0 = iroot(6n * w, 3); for (let d = -2n; d <= 2n; d++) { const k = t0 + d; if (k >= 0n) keep((k * (k + 1n) * (k + 2n)) / 6n); }
      const p0 = isqrt(w); for (let d = -2n; d <= 2n; d++) { const k = p0 + d; if (k >= 0n) keep(k * (k + 1n)); }
      nearIn(function* () { let a = 0n, b = 1n; for (;;) { yield a; [a, b] = [b, a + b]; } });
      nearIn(function* () { let a = 0n, b = 1n; for (;;) { yield a; [a, b] = [b, 2n * b + a]; } });
      nearIn(function* () { let a = 2n, b = 1n; for (;;) { yield a; [a, b] = [b, a + b]; } });
      nearIn(function* () { let c = 1n; for (let n = 0n; ; n++) { yield c; c = (c * 2n * (2n * n + 1n)) / (n + 2n); } });
      nearIn(function* () { let row = [1n]; for (;;) { yield row[0]; const next = [row[row.length - 1]]; for (const v of row) next.push(next[next.length - 1] + v); row = next; } }, 60);
      nearIn(function* () { let v = 1n; for (let p = 2n; ; p++) { let prime = true; for (let q = 2n; q * q <= p; q++) if (p % q === 0n) { prime = false; break; } if (prime) { v *= p; yield v; } } });
      nearIn(function* () { for (let k = 1n; ; k++) yield 2n ** k - 1n; });
      nearIn(function* () { for (let k = 0n; k < 9n; k++) yield 2n ** (2n ** k) + 1n; }, 12);
      nearIn(function* () { let f = 1n; for (let k = 1n; ; k++) { f *= k; yield f; } });
      nearIn(function* () { for (let k = 1n; ; k++) yield (10n ** k - 1n) / 9n; });
      nearIn(function* () { for (let k = 1n; ; k++) yield k ** k; }, 60);
      for (const v of [6n, 28n, 496n, 8128n, 33550336n, 8589869056n, 137438691328n, 2305843008139952128n]) if (v >= w / 2n && v <= w * 2n + 10n) keep(v);
      return out;
    };

    // ----- the three searches shared by every badge -----
    // Each tries numbers once, asks the game what they earn, and remembers the first number that earns a badge.
    const scanNearest = async (target, want, reach = 60) => {
      const found = new Map();
      const p = parseNumber(target.base);
      if (!p) return found;
      const W = BigInt(p.whole);
      const gaps = new Map();
      const add = v => { if (v >= 0n && v !== W) gaps.set(v, v > W ? v - W : W - v); };
      for (const v of sparseAround(W)) add(v);
      for (let k = 1n; k <= BigInt(reach); k++) { add(W - k); add(W + k); }
      const ordered = [...gaps.entries()].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[0] < b[0] ? -1 : 1));
      let n = 0;
      for (const [v] of ordered) {
        const text = target.prefix + p.sign + v.toString() + (p.dec ? '.' + p.dec : '') + target.suffix;
        const r = evaluate(text);
        if (r) for (const id of r.badges) if (want(id) && !found.has(id)) found.set(id, { number: r.number, ep: r.ep });
        if (++n % 100 === 0) await pause();
      }
      return found;
    };
    const scanNearestDecimals = async (target, want, limit) => {
      const found = new Map();
      const p = parseNumber(target.base);
      if (!p || !p.dec) return found;
      const dec = p.dec.slice(0, limit);
      const top = 10n ** BigInt(dec.length);
      const D = BigInt(dec);
      const gaps = new Map();
      const add = v => { if (v >= 0n && v < top && v !== D) gaps.set(v, v > D ? v - D : D - v); };
      for (const v of sparseAround(D)) add(v);
      for (let k = 1n; k <= 60n; k++) { add(D - k); add(D + k); }
      const ordered = [...gaps.entries()].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[0] < b[0] ? -1 : 1));
      for (const [v] of ordered) {
        const text = target.prefix + p.sign + p.whole + '.' + v.toString().padStart(dec.length, '0') + target.suffix;
        const r = evaluate(text);
        if (r) for (const id of r.badges) if (want(id) && !found.has(id)) found.set(id, { number: r.number, ep: r.ep });
      }
      return found;
    };
    const scanNext = async (target, want) => {
      const found = new Map();
      const p = parseNumber(target.base);
      if (!p) return found;
      const W = BigInt(p.whole);
      const started = Date.now();
      for (let k = 1n; k <= 4000n; k++) {
        const text = target.prefix + p.sign + (W + k).toString() + (p.dec ? '.' + p.dec : '') + target.suffix;
        const r = evaluate(text);
        if (r) for (const id of r.badges) if (want(id) && !found.has(id)) found.set(id, { number: r.number, ep: r.ep });
        if (k % 100n === 0n) { await pause(); if (Date.now() - started > 2000) break; }
      }
      return found;
    };
    // "Changes your number as little as possible": up to 180 small digit changes, the point and sign kept.
    const scanGeneric = async (target, want) => {
      const found = new Map();
      const base = target.base;
      const sign = /^[-−+]/.test(base) ? base[0] : '';
      const body = base.slice(sign.length);
      const spots = [...body].flatMap((ch, i) => (/\d/.test(ch) ? [i] : []));
      const original = BigInt(body.replace('.', ''));
      const candidates = [];
      const change = (text, edits) => {
        if (/^0\d/.test(text)) return;
        candidates.push({ text, edits, gap: ((x, y) => (x > y ? x - y : y - x))(BigInt(text.replace('.', '')), original) });
      };
      for (const i of spots) for (let d = 0; d <= 9; d++) if (String(d) !== body[i]) change(body.slice(0, i) + d + body.slice(i + 1), 1);
      candidates.sort((a, b) => (a.gap < b.gap ? -1 : a.gap > b.gap ? 1 : 0));
      let list = candidates.slice(0, 180);
      if (list.length < 180) {
        const doubles = [];
        for (let a = 0; a < spots.length; a++) for (let b = a + 1; b < spots.length; b++) for (let da = 0; da <= 9; da++) for (let db = 0; db <= 9; db++) {
          if (String(da) === body[spots[a]] || String(db) === body[spots[b]]) continue;
          const chars = [...body]; chars[spots[a]] = String(da); chars[spots[b]] = String(db);
          const text = chars.join('');
          if (/^0\d/.test(text)) continue;
          doubles.push({ text, edits: 2, gap: ((x, y) => (x > y ? x - y : y - x))(BigInt(text.replace('.', '')), original) });
        }
        doubles.sort((a, b) => (a.gap < b.gap ? -1 : a.gap > b.gap ? 1 : 0));
        list = list.concat(doubles.slice(0, 180 - list.length));
      }
      list.sort((a, b) => a.edits - b.edits || (a.gap < b.gap ? -1 : a.gap > b.gap ? 1 : 0));
      for (const c of list) {
        const r = evaluate(target.prefix + sign + c.text + target.suffix);
        if (r) for (const id of r.badges) if (want(id) && !found.has(id)) found.set(id, { number: r.number, ep: r.ep });
      }
      return found;
    };

    // The result of one jar on one number, or null when the jar would stay full.
    const makeRewriter = (s, part) => {
      const target = splitTarget(s.shown, part);
      const p = parseNumber(target.base);
      const compose = (sign, whole, dec) => target.prefix + sign + whole + (dec ? '.' + dec : '') + target.suffix;
      const shared = { nearest: null, nearestDec: new Map(), next: null, generic: null };
      const wantFrom = jobs => id => jobs.has(id);
      // Digit rules: a few random tries when the rule adds random digits.
      const runDigits = (rule, badge) => {
        if (!p) return null;
        const results = [];
        for (let attempt = 0; attempt < 6; attempt++) {
          seed = 7919 * (attempt + 1);
          usedRandom = false;
          let whole = p.whole;
          let dec = p.dec;
          if (rule.decimals) {
            if (!dec) return null;
            const { atMost, n } = rule.decimals;
            dec = dec.length > n ? dec.slice(0, n) : dec;
            if (!atMost && dec.length < n) dec += randomDigits(n - dec.length);
            dec = rule.fn(dec);
          } else whole = rule.fn(whole);
          if (!/^(0|[1-9]\d*)$/.test(whole)) return null;
          const text = compose(p.sign, whole, dec);
          const r = evaluate(text);
          if (r?.badges.has(badge.id) && text !== s.shown.replace(/\s+/g, '')) results.push({ number: r.number, ep: r.ep, random: usedRandom });
          if (!usedRandom) break;
        }
        if (!results.length) return null;
        results.sort((a, b) => a.ep - b.ep);
        return results[Math.floor(results.length / 2)];
      };
      const prepare = async (jobs) => {
        // jobs: Map(badge id -> compiled rule), run each shared search once for the badges that need it.
        const kinds = k => new Set([...jobs].filter(([, rule]) => rule.kind === k).map(([id]) => id));
        const nearest = kinds('nearest');
        if (nearest.size && !shared.nearest) shared.nearest = await scanNearest(target, wantFrom(nearest));
        const nearestDec = [...jobs].filter(([, rule]) => rule.kind === 'nearestDecimals');
        for (const limit of new Set(nearestDec.map(([, rule]) => (rule.decimals.atMost ? rule.decimals.n : rule.decimals.n)))) {
          const ids = new Set(nearestDec.filter(([, rule]) => rule.decimals.n === limit).map(([id]) => id));
          if (ids.size && !shared.nearestDec.has(limit)) shared.nearestDec.set(limit, await scanNearestDecimals(target, wantFrom(ids), limit));
        }
        const next = kinds('next');
        if (next.size && !shared.next) shared.next = await scanNext(target, wantFrom(next));
        const generic = new Set([...jobs].filter(([, rule]) => rule.kind === 'generic' || !rule.writes).map(([id]) => id));
        if (generic.size && !shared.generic) shared.generic = await scanGeneric(target, wantFrom(generic));
      };
      const apply = (badge, rule) => {
        const own = s.shown.replace(/\s+/g, '');
        const neg = !!p && p.sign !== '' && /^[-−]/.test(p.sign);
        let hit = null;
        if (rule.kind === 'nearest') hit = neg && !rule.signed ? null : shared.nearest?.get(badge.id) ?? null;
        else if (rule.kind === 'nearestDecimals') hit = shared.nearestDec.get(rule.decimals.n)?.get(badge.id) ?? null;
        else if (rule.kind === 'next') hit = shared.next?.get(badge.id) ?? null;
        else if (rule.kind === 'exact') {
          if (p) { const text = compose(p.sign, rule.value, p.dec); const r = evaluate(text); if (r?.badges.has(badge.id) && text !== own) hit = { number: r.number, ep: r.ep }; }
        } else if (rule.kind === 'digits') hit = runDigits(rule, badge);
        else if (rule.kind === 'generic') hit = shared.generic?.get(badge.id) ?? null;
        // A rule that did not work falls back to the small changes, never for a badge that writes digits over the end.
        if (!hit && rule.kind !== 'generic' && !rule.writes) hit = shared.generic?.get(badge.id) ?? null;
        return hit && hit.number !== own ? { ...hit, edits: levenshtein(target.base, parseNumber(splitTarget(hit.number, part).base) ? splitTarget(hit.number, part).base : hit.number) } : null;
      };
      return { prepare, apply, target };
    };

    if (op === 'check') {
      const base = get(String(input.badge));
      if (!base) return fail('The game has no badge like that. If it takes numbers, try other numbers.');
      const badge = input.negative ? negativeOf(base) : base;
      if (!badge) return fail('That badge has no negative version.');
      const s = subjectOf(String(input.number));
      const reason = judge(s, badge);
      const answer = { ok: true, number: s.shown, ep: s.ep, rarity: tierOf(s.ep, s.shown), reason, badge: summary(badge) };
      if (reason) return { ...answer, estimated: false, complete: true, after: null };
      const { text, sure } = sentenceFor(badge);
      const rule = compile(text) ?? { kind: 'generic' };
      const part = isImaginaryBadge(badge) ? Number(/^(?:NEG_)?HCOMPLEX_\d+_(\d+)_/.exec(badge.id)?.[1] ?? 1) || 1 : 0;
      const rewriter = makeRewriter(s, part >= 1 && part <= 3 ? part : 0);
      const jobs = new Map([[badge.id, isImaginaryBadge(badge) ? { kind: 'generic' } : rule]]);
      await rewriter.prepare(jobs);
      const hit = rewriter.apply(badge, jobs.get(badge.id));
      return { ...answer, estimated: !!hit, complete: true, rule: { text, sure: sure && !isImaginaryBadge(badge), random: !!hit?.random }, after: hit ? { ep: hit.ep, rarity: tierOf(hit.ep, hit.number), number: hit.number, edits: hit.edits, random: !!hit.random } : null };
    }

    // The jars this player holds, read from the game's own list (GET /api/items/jars: { full: [...] }, each jar
    // with the badge it gives and the rule sentence on its card).
    const ownedBadges = async () => {
      let response;
      try { response = await fetch('/api/items/jars', { credentials: 'include' }); } catch { return { error: 'Could not reach the game to read your jars.' }; }
      if (response.status === 401 || response.status === 403) return { error: 'Sign in to RNGidle in the open tab to use your own jars.' };
      if (!response.ok) return { error: 'The game would not list your jars right now. Try again in a moment.' };
      let body;
      try { body = await response.json(); } catch { return { error: 'The game’s list of jars could not be read.' }; }
      const jars = Array.isArray(body?.full) ? body.full : Array.isArray(body) ? body : [];
      const kept = new Map();
      for (const jar of jars) {
        const id = String(jar?.badge?.id ?? '');
        if (!id || !get(id)) continue;
        const step = Array.isArray(jar.steps) ? jar.steps.find(text => typeof text === 'string') : undefined;
        const entry = kept.get(id) ?? { count: 0, sentence: typeof step === 'string' ? step : '' };
        entry.count++;
        kept.set(id, entry);
      }
      return { jars: jars.length, kept };
    };

    if (op === 'best') {
      const s = subjectOf(String(input.number));
      const group = ['decimal', 'imaginary', 'other'].includes(input.group) ? input.group : 'all';
      const leave = input.leaveOut && typeof input.leaveOut === 'object' ? input.leaveOut : {};
      // Badges hardly anyone has: the constants, the ones that take two numbers (_↔_), NaN and nothingness,
      // the "across the point" family and the decimal badges with a set number of places.
      const rare = badge => (leave.constants === true && /^(NEG_)?(CONSTANT_|DECIMAL_PI_)/.test(badge.id))
        || (leave.arrows === true && badge.label.includes('↔'))
        || (leave.rare === true && ['NOT_A_NUMBER', 'NOTHINGNESS', 'OG_NOTHINGNESS'].includes(badge.id))
        || (leave.across === true && (/^(NEG_)?DECIMAL_(CROSS|ACROSS)_/.test(badge.id) || /(across|through) the point|(rising|falling) point/i.test(badge.label)))
        || (leave.places === true && /^(NEG_)?DEC_AT_\d+_/.test(badge.id));
      let owned = null;
      if (input.owned === true) {
        owned = await ownedBadges();
        if (owned.error) return fail(owned.error);
      }
      const p = parseNumber(splitTarget(s.shown, 0).base);
      // The concrete badges to try: every listed badge, its numbered kinds filled in for this number.
      const concrete = new Map();
      const addBadge = badge => { if (badge && !concrete.has(badge.id)) concrete.set(badge.id, badge); };
      if (owned) for (const id of owned.kept.keys()) addBadge(get(id));
      else {
        for (const entry of buildList()) {
          const variants = [];
          if (!entry.params?.length) variants.push(entry.id);
          else if (/^DEC_AT_\{n\}_/.test(entry.id)) { if (leave.places !== true) for (let n = 1; n <= 8; n++) variants.push(fill(entry.id, { n })); }
          else if (entry.params.length === 2) variants.push(fill(entry.id, { a: p ? p.whole.length : 1, b: p ? p.dec.length || 1 : 1 }));
          else variants.push(fill(entry.id, { n: p ? Math.max(1, p.dec.length) : 1 }));
          for (const id of variants) {
            const badge = get(id);
            if (!badge) continue;
            addBadge(badge);
            if (s.kind.negative && entry.negative) addBadge(negativeOf(badge));
          }
        }
      }
      const rewriter = makeRewriter(s, 0);
      const jobs = new Map();
      const meta = new Map();
      for (const badge of concrete.values()) {
        if (judge(s, badge)) continue;
        if (!owned && ((group !== 'all' && groupOf(badge) !== group) || rare(badge))) continue;
        if (isImaginaryBadge(badge)) continue;
        const sentence = owned?.kept.get(badge.id)?.sentence ? { text: owned.kept.get(badge.id).sentence, sure: true } : sentenceFor(badge);
        const rule = compile(sentence.text) ?? { kind: 'generic' };
        jobs.set(badge.id, rule);
        meta.set(badge.id, { badge, sentence });
      }
      await rewriter.prepare(jobs);
      // One row per number the jars would make: many badges lead to the same number.
      const byNumber = new Map();
      for (const [id, rule] of jobs) {
        const hit = rewriter.apply(meta.get(id).badge, rule);
        if (!hit || !(hit.ep > s.ep)) continue;
        const { badge, sentence } = meta.get(id);
        const row = byNumber.get(hit.number) ?? { number: hit.number, ep: hit.ep, edits: hit.edits, rarity: tierOf(hit.ep, hit.number), random: !!hit.random, badges: [] };
        row.edits = Math.min(row.edits, hit.edits);
        row.badges.push({ ...summary(badge), edits: hit.edits, guess: !sentence.sure, ...(owned ? { count: owned.kept.get(id).count } : {}) });
        byNumber.set(hit.number, row);
      }
      const rows = [...byNumber.values()].sort((a, b) => b.ep - a.ep).slice(0, 40).map(row => {
        const badges = row.badges.sort((a, b) => a.edits - b.edits || b.ep - a.ep);
        return { ...row, gain: row.ep - s.ep, more: Math.max(0, badges.length - 6), badges: badges.slice(0, 6) };
      });
      return { ok: true, number: s.shown, ep: s.ep, rarity: tierOf(s.ep, s.shown), rows, looked: jobs.size, complete: true, ...(owned ? { jars: owned.jars } : {}) };
    }
    return fail('Unknown request.');
  } catch (error) {
    return fail(error?.message || 'The game could not analyze this number.');
  }
}

// Find a part in the numbers of the rolling session on screen (the roll grid of a bulk). The grid's own state
// holds every roll (BulkRoll.number); only a window of cards is drawn, so a hit is shown by scrolling the grid
// to its row. The scan runs in the page in chunks (so the page stays usable) and keeps its state on window, so
// the popup can poll it and jump to a hit while the scan is still going.
//   start { query }   status { from }   go { index }   stop
export function rollSearchInPage(op, input = {}) {
  const KEY = '__shRollSearch';
  const fiberOf = node => { const key = Object.keys(node).find(name => name.startsWith('__reactFiber$')); return key ? node[key] : null; };
  const findGrid = () => {
    const node = document.querySelector('.batch-grid-scroll');
    if (!node) return null;
    for (let fiber = fiberOf(node); fiber; fiber = fiber.return) {
      const bulk = fiber.memoizedProps?.bulk;
      if (bulk && Array.isArray(bulk.grid)) return { node, bulk };
    }
    return null;
  };
  const clean = text => String(text ?? '').replace(/\s+/g, '').replace(/−/g, '-');
  // A whole number ("314"), exact decimals (".314" starts the decimals), part of the first number ("12.31"),
  // or part of the imaginary side ("4i", "+5j").
  const parse = raw => {
    const q = clean(raw);
    if (!q || q.length > 60 || !/^[-+0-9.ijk]+$/.test(q)) return null;
    if (/[ijk]/.test(q)) return { kind: 'imag', q };
    if (/^\.\d+$/.test(q)) return { kind: 'dec', q: q.slice(1) };
    if (/^-?\d+\.\d+$/.test(q)) return { kind: 'text', q };
    if (/^\d+$/.test(q)) return { kind: 'whole', q };
    return null;
  };
  const hit = (query, number) => {
    const text = clean(number);
    const at = text.search(/[+\-]?\d+(?:\.\d+)?[ijk]/);
    const real = at < 0 ? text : text.slice(0, at);
    const tail = at < 0 ? '' : text.slice(at);
    if (query.kind === 'imag') return tail.includes(query.q);
    const [whole, decimals = ''] = real.replace(/^-/, '').split('.');
    if (query.kind === 'whole') return whole.includes(query.q);
    if (query.kind === 'dec') return decimals.startsWith(query.q);
    return real.includes(query.q);
  };
  const state = window[KEY];

  if (op === 'stop') { if (state) state.stop = true; return { ok: true }; }
  if (op === 'start') {
    if (state) state.stop = true;
    const query = parse(input.query);
    if (!query) return { ok: false, error: 'badQuery' };
    const found = findGrid();
    if (!found || !found.bulk.grid.length) return { ok: false, error: 'noRolls' };
    const s = { query, grid: found.bulk.grid, scanned: 0, total: found.bulk.grid.length, matches: [], done: false, stop: false };
    window[KEY] = s;
    const step = () => {
      if (s.stop) return;
      const end = Math.min(s.total, s.scanned + 1500);
      for (; s.scanned < end; s.scanned++) {
        const number = s.grid[s.scanned]?.number;
        if (typeof number === 'string' && hit(s.query, number)) s.matches.push(s.scanned);
      }
      if (s.scanned >= s.total) s.done = true; else setTimeout(step, 0);
    };
    step();
    return { ok: true, total: s.total };
  }
  if (!state) return { ok: false, error: 'noSearch' };
  if (op === 'status') {
    const from = Math.max(0, Math.floor(Number(input.from)) || 0);
    return {
      ok: true, scanned: state.scanned, total: state.total, done: state.done, count: state.matches.length,
      items: state.matches.slice(from, from + 300).map(index => ({ index, number: String(state.grid[index]?.number ?? '').slice(0, 80) })),
    };
  }
  if (op === 'go') {
    const index = Math.floor(Number(input.index));
    if (!Number.isInteger(index) || index < 0 || index >= state.total) return { ok: false, error: 'badIndex' };
    const found = findGrid();
    if (!found) return { ok: false, error: 'noRolls' };
    if (found.bulk.phase !== 'paused') return { ok: false, error: 'notPaused' };
    const { node } = found;
    // The grid's own layout (batch-layout.ts): 140 px columns, 64 px rows, 12 px gaps (112 / 54 / 8 at 480 px).
    const mobile = node.clientWidth <= 480;
    const gap = mobile ? 8 : 12;
    const rowHeight = mobile ? 54 : 64;
    const stride = rowHeight + gap;
    const columns = Math.max(1, Math.floor((Math.min(node.clientWidth, 1160) - gap + gap) / ((mobile ? 112 : 140) + gap)));
    const row = Math.floor(index / columns);
    const max = Math.max(0, node.scrollHeight - node.clientHeight);
    const fromTop = Math.min(max, Math.max(0, gap + row * stride - node.clientHeight / 2 + rowHeight / 2));
    // The paused grid is a reversed column: scrollTop is 0 at the bottom and negative going up.
    node.scrollTop = Math.min(0, Math.max(-max, fromTop - max));
    setTimeout(() => {
      const grid = node.querySelector('.batch-grid');
      const startRow = Math.round((grid?.previousElementSibling?.offsetHeight || 0) / stride);
      const card = grid?.children[index - startRow * columns];
      if (!card) return;
      card.style.outline = '3px solid #8b6cff';
      card.style.outlineOffset = '2px';
      setTimeout(() => { card.style.outline = ''; card.style.outlineOffset = ''; }, 2500);
    }, 350);
    return { ok: true };
  }
  return { ok: false, error: 'badOp' };
}
