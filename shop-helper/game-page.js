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
      if (isElement(badge.id)) {
        const places = /\.(\d+)/.exec(s.shown)?.[1].length ?? 0;
        const exact = /^(?:NEG_)?DEC_AT_(\d+)_/.exec(badge.id);
        if (exact ? Number(exact[1]) !== places : /^(?:NEG_)?DEC_/.test(badge.id) && places > 2) return 'keepsLength';
      }
      return '';
    };

    // What the badges' own descriptions ask for, read from the game so new badges are picked up too.
    const rules_ = (() => {
      const byId = new Map();
      const words = { zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
      const zeros = { a: 1, double: 2, triple: 3, four: 4, five: 5 };
      const ascending = '0123456789';
      const descending = '9876543210';
      for (const raw of badges.fixedBadgeIds()) {
        const text = String(get(String(raw))?.description ?? '');
        const found = { exact: new Set(), contains: new Set(), suffix: new Set(), one: new Set() };
        byId.set(String(raw), found);
        const quoted = [...text.matchAll(/"(\d+)"/g)].map(match => match[1]);
        let match;
        if (/^Exactly/.test(text) || /^The number e \(/.test(text)) {
          if (quoted.length) quoted.forEach(item => found.exact.add(item));
          else if ((match = /\(([\d, or]+)\)/.exec(text))) (match[1].match(/\d+/g) ?? []).forEach(item => found.exact.add(item));
          else if ((match = /^Exactly (\d+(?:\.\d+)?)/.exec(text))) found.exact.add(match[1]);
        } else if ((match = /^The number (zero|one|two|three|four|five|six|seven|eight|nine)\.$/.exec(text))) {
          found.exact.add(words[match[1]]);
        } else if (/^Contains exactly one "\d"/.test(text)) {
          found.one.add(quoted[0]);
        } else if (/^Contains /.test(text)) {
          quoted.forEach(item => found.contains.add(item));
          if (/^Contains both/.test(text) && quoted.length === 2) { found.contains.add(quoted.join('')); found.contains.add([...quoted].reverse().join('')); }
          if ((match = /^Contains the number (\d+)/.exec(text)) || (match = /^Contains (\d{3,})/.exec(text))) found.contains.add(match[1]);
          if ((match = /sequence of (\d+) consecutive digits/.exec(text))) {
            const length = Number(match[1]);
            for (let at = 0; at + length <= 10; at++) { found.contains.add(ascending.slice(at, at + length)); found.contains.add(descending.slice(at, at + length)); }
          }
        } else if (/^Ends in/.test(text)) {
          quoted.forEach(item => found.suffix.add(item));
          if ((match = /^Ends in (\d+)\./.exec(text)) || (match = /^Ends in a (\d)\./.exec(text))) found.suffix.add(match[1]);
          if ((match = /^Ends in (a|double|triple|four|five) zeros?\./.exec(text))) found.suffix.add('0'.repeat(zeros[match[1]]));
        }
      }
      return byId;
    })();

    const baseId = id => id.replace(/^(NEG_)?(DEC_AT_\d+_|DEC_)/, '');
    // The element jars ("Contains exactly one 1" and the like) keep the number of digits: they swap digits in place.
    const isElement = id => (rules_.get(baseId(id))?.one.size ?? 0) > 0;
    // Heterogeneous and Homogeneous keep the digits they can; a number cannot have more than 10 different digits.
    const isKeepLength = id => /^(HETEROGENEOUS|HOMOGENEOUS)$/.test(baseId(id));
    const shapeOf = text => { const m = /^[-−+]?(\d+)(?:\.(\d+))?$/.exec(text); return m ? `${m[1].length}.${(m[2] ?? '').length}` : ''; };
    // Every action on the number costs 1: removing a digit, adding one, or changing one. The jar picks the
    // rewrite with the fewest actions, and mostly by removing; among equals this prefers changes further
    // to the right, then the number nearest the original. Powers and magnitudes are different: the jar makes
    // the NEAREST number that has the badge, so those are found by walking outwards from the original.
    // A rewrite too big for either search comes back as unknown, never as a guess.
    const BUDGET_MS = 5000;
    const SCAN_MS = 2500;
    const SCAN_REACH = 600;
    const NEAREST = /POWER|MAGNITUDE|OUROBOROS/;
    const isNearest = id => NEAREST.test(id) || /magnitude|power|ouroboros/i.test(get(id)?.label ?? '');
    const pause = () => new Promise(resolve => setTimeout(resolve, 0));
    const better = (a, b) => {
      if (!b) return true;
      // Equal actions: removals keep the leftmost digits; changes and additions give the nearest number.
      for (const key of a.soft === 0 ? ['edits', 'soft', 'rank', 'dist'] : ['edits', 'soft', 'dist', 'rank']) if (a[key] !== b[key]) return a[key] < b[key];
      return a.ep > b.ep;
    };
    // The number a jar rewrites. For a complex, quaternion or higher number the game scores the first number
    // (before the imaginary part) like a number of its own, so that is what is rewritten and the imaginary part
    // stays as it is. part 1, 2, 3 picks the i, j or k coefficient instead (for the badges about those digits).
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
    const search = async (s, radius, wanted, part = 0) => {
      const started = Date.now();
      const found = new Map();
      let complete = true;
      const target = splitTarget(s.shown, part);
      const base = target.base;
      const compose = piece => target.prefix + piece + target.suffix;
      const budget = wanted ? 3500 : BUDGET_MS;
      // A power or magnitude is found by the nearest-number walk below, so the digit search is skipped for it.
      const onlyNearest = !!wanted && [...wanted].every(id => isNearest(id));
      const plain = /^([-−+]?)(\d+)(?:\.(\d+))?$/.exec(base);
      const asValue = text => Number(text.replace('−', '-'));
      const startValue = plain ? asValue(base) : 0;
      const startShape = shapeOf(base);
      const startLengths = plain ? [plain[2].length, (plain[3] ?? '').length] : [0, 0];
      const keepsShape = (kind, text) => {
        const m = /^[-−+]?(\d+)(?:\.(\d+))?$/.exec(text);
        if (!m) return false;
        const limit = kind === 'HETEROGENEOUS' ? 10 : Infinity;
        return m[1].length === Math.min(startLengths[0], limit) && (m[2] ?? '').length === Math.min(startLengths[1], limit);
      };
      const evaluate = candidate => {
        try {
          const analysis = analyseNumber(compose(candidate));
          const ep = Number(analysis?.ep);
          return Array.isArray(analysis?.badges) && Number.isFinite(ep) ? { number: String(analysis.number ?? compose(candidate)), ep, badges: analysis.badges.map(String) } : null;
        } catch { return null; }
      };
      const commonStart = text => { let at = 0; while (at < text.length && text[at] === base[at]) at++; return at; };
      const consider = (candidate, edits, soft) => {
        const result = evaluate(candidate);
        if (!result) return;
        const rank = -commonStart(candidate);
        const dist = plain ? Math.abs(asValue(candidate) - startValue) : 0;
        for (const id of result.badges) {
          if (s.have.has(id) || (wanted && !wanted.has(id))) continue;
          if (plain && isElement(id) && shapeOf(candidate) !== startShape) continue;
          if (plain && isKeepLength(id) && !keepsShape(baseId(id), candidate)) continue;
          // Ranking keeps to rewrites whose added or changed digits stay within the search depth (removals are free).
          // Heterogeneous and Homogeneous are exempt: on a long number they have to change many digits.
          if (!wanted && soft > radius && !isKeepLength(id)) continue;
          const entry = { number: result.number, ep: result.ep, edits, soft, rank, dist };
          if (better(entry, found.get(id))) found.set(id, entry);
        }
      };
      // Whole in Disguise: every fractional digit becomes zero, however many there are.
      if (plain && /\.\d/.test(base)) {
        const zeroed = base.replace(/(\d)\.(\d+)/g, (_, whole, digits) => `${whole}.${'0'.repeat(digits.length)}`);
        const changed = [...base].filter((ch, i) => ch !== zeroed[i]).length;
        if (changed) consider(zeroed, changed, changed);
      }
      const seen = new Set([base]);
      const buckets = [[{ text: base, soft: 0 }]];
      const valid = text => (plain ? /^[-−+]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text) : !/^[-−+]?0\d/.test(text));
      const add = (text, cost, soft) => {
        if (seen.has(text) || !valid(text)) return;
        seen.add(text);
        (buckets[cost] ??= []).push({ text, soft });
        consider(text, cost, soft);
      };
      function* neighbours(text, op) {
        for (let i = 0; i < text.length; i++) {
          if (op === 'ins') {
            for (let digit = 0; digit <= 9; digit++) yield text.slice(0, i) + digit + text.slice(i);
          } else if (/\d/.test(text[i])) {
            if (op === 'del') yield text.slice(0, i) + text.slice(i + 1);
            else for (let digit = 0; digit <= 9; digit++) if (String(digit) !== text[i]) yield text.slice(0, i) + digit + text.slice(i + 1);
          }
        }
        if (op === 'ins') for (let digit = 0; digit <= 9; digit++) yield text + digit;
      }
      let calls = 0;
      const timeUp = async limit => {
        if (++calls % 200) return false;
        await pause();
        return Date.now() - started > limit;
      };
      // Longer cuts: any digits of one part left out (when it is short enough to try them all), or the end of
      // each part cut off. "Single digit" turns 573951.678 into 5.678 this way.
      const deep = [];
      if (plain) {
        const [, sign, whole, decimals = ''] = plain;
        const keeps = (digits, prefixOnly) => {
          const out = new Set();
          for (let keep = 1; keep < digits.length; keep++) out.add(digits.slice(0, keep));
          if (!prefixOnly && digits.length <= 9) {
            for (let mask = 1; mask < (1 << digits.length) - 1; mask++) {
              let text = '';
              for (let i = 0; i < digits.length; i++) if (mask & (1 << i)) text += digits[i];
              out.add(text);
            }
          }
          return [...out];
        };
        const pairs = [];
        for (const w of keeps(whole, false)) pairs.push([w, decimals]);
        if (decimals) for (const d of keeps(decimals, false)) pairs.push([whole, d]);
        if (decimals) for (const w of keeps(whole, true)) for (const d of keeps(decimals, true)) pairs.push([w, d]);
        for (const [w, d] of pairs) {
          const cost = whole.length - w.length + decimals.length - d.length;
          const text = sign + w + (d ? '.' + d : '');
          if (cost > 0 && !seen.has(text) && valid(text)) { deep.push({ text, cost }); add(text, cost, 0); }
        }
      }
      // Rules read from the badges' own descriptions ("Exactly 1984", "Contains 666", "Ends in 99", "Contains
      // exactly one 1", only digits 0 to 4 ...). The digit search cannot reach those when many digits must
      // change, so the number is built directly and the game's scoring says what it has.
      if (plain && !onlyNearest) {
        const [, sign, whole, decimals = ''] = plain;
        const ruleSet = { exact: new Set(), contains: new Set(), suffix: new Set(), one: new Set() };
        for (const [id, entry] of rules_) {
          if (wanted && ![...wanted].some(name => name.replace(/^(NEG_)?(DEC_AT_\d+_|DEC_)/, '') === id)) continue;
          for (const key of Object.keys(ruleSet)) entry[key].forEach(value => ruleSet[key].add(value));
        }
        const levenshtein = (a, b) => {
          let row = Array.from({ length: b.length + 1 }, (_, i) => i);
          for (let i = 1; i <= a.length; i++) {
            const next = [i];
            for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            row = next;
          }
          return row[b.length];
        };
        const variantsOf = part => {
          const out = new Set();
          const digits = [...part];
          for (const text of ruleSet.exact) out.add(text);
          for (const text of ruleSet.contains) {
            for (let at = 0; at + text.length <= part.length; at++) out.add(part.slice(0, at) + text + part.slice(at + text.length));
            for (let at = 0; at <= part.length; at++) out.add(part.slice(0, at) + text + part.slice(at));
          }
          for (const text of ruleSet.suffix) {
            if (part.length > text.length) out.add(part.slice(0, part.length - text.length) + text);
            out.add(part + text);
            out.add(text);
          }
          for (const digit of ruleSet.one) {
            if (digits.filter(ch => ch === digit).length < 2) continue;
            let seenOne = false;
            out.add(digits.filter(ch => ch !== digit || (!seenOne && (seenOne = true))).join(''));
            for (const step of [1, 9]) {
              seenOne = false;
              out.add(digits.map(ch => (ch !== digit || (!seenOne && (seenOne = true)) ? ch : String((Number(digit) + step) % 10))).join(''));
            }
          }
          for (const allowed of [[0, 1, 2, 3, 4], [5, 6, 7, 8, 9], [0, 1], [1, 2, 3, 4, 5, 6, 7, 8, 9], [0, 3, 6, 9]]) {
            const near = digit => allowed.reduce((best, a) => (Math.abs(a - digit) < Math.abs(best - digit) ? a : best), allowed[0]);
            out.add(digits.map(ch => (allowed.includes(Number(ch)) ? ch : String(near(Number(ch))))).join(''));
            out.add(digits.filter(ch => allowed.includes(Number(ch))).join(''));
          }
          if (digits.length > 1) {
            const counts = new Map();
            for (const ch of digits) counts.set(ch, (counts.get(ch) ?? 0) + 1);
            const common = [...counts.entries()].sort((a, b) => b[1] - a[1] || Number(a[0]) - Number(b[0]))[0][0];
            out.add(common.repeat(digits.length));
            out.add(digits.map(ch => (Number(ch) % 2 ? String(Number(ch) - 1) : ch)).join(''));
            out.add(digits.map(ch => (Number(ch) % 2 ? ch : String(Number(ch) + 1))).join(''));
            // Heterogeneous keeping as many digits as it can (at most 10): the surplus repeats are dropped and
            // the other repeats become the unused digits nearest to them.
            const repeats = [];
            const firstSeen = new Set();
            digits.forEach((ch, i) => { if (firstSeen.has(ch)) repeats.push(i); else firstSeen.add(ch); });
            const surplus = digits.length - 10;
            const dropped = new Set(surplus > 0 ? repeats.slice(repeats.length - surplus) : []);
            const left = digits.filter((ch, i) => !dropped.has(i));
            const taken = new Set();
            const unused = [...'0123456789'].filter(d => !left.includes(d));
            out.add(left.map(ch => {
              if (!taken.has(ch)) { taken.add(ch); return ch; }
              if (!unused.length) return ch;
              unused.sort((a, b) => Math.abs(a - ch) - Math.abs(b - ch) || a - b);
              return unused.shift();
            }).join(''));
            out.add([...new Set(digits)].join(''));
            const half = Math.ceil(digits.length / 2);
            out.add(part.slice(0, half) + [...part.slice(0, Math.floor(digits.length / 2))].reverse().join(''));
            out.add([...part.slice(digits.length - half)].reverse().join('').slice(0, Math.floor(digits.length / 2)) + part.slice(digits.length - half));
            if (digits.length % 2 === 0) out.add(part.slice(0, digits.length / 2).repeat(2));
          }
          out.delete('');
          return [...out];
        };
        const seenBuilt = new Set([base]);
        const build = text => {
          if (seenBuilt.has(text) || !valid(text)) return;
          seenBuilt.add(text);
          const cost = levenshtein(base, text);
          const soft = Math.max(0, cost - Math.max(0, base.length - text.length));
          consider(text, cost, soft);
        };
        for (const text of variantsOf(whole)) build(sign + text + (decimals ? '.' + decimals : ''));
        for (const text of ruleSet.exact) if (text.includes('.')) build(sign + text);
        if (decimals) {
          for (const text of variantsOf(decimals)) build(`${sign}${whole}.${text}`);
          // The decimal-only shapes: exactly one half or quarter, and trailing zeros.
          for (let length = 1; length <= decimals.length + 1; length++) {
            for (const lead of ['5', '25', '75']) if (lead.length <= length) build(`${sign}${whole}.${lead.padEnd(length, '0')}`);
          }
          for (let zeros = 1; zeros <= decimals.length; zeros++) build(`${sign}${whole}.${decimals.slice(0, decimals.length - zeros)}${'0'.repeat(zeros)}`);
          for (let extra = 1; extra <= 3; extra++) build(`${sign}${whole}.${decimals}${'0'.repeat(extra)}`);
        }
      }
      outer: for (let level = 1; level <= (onlyNearest ? 0 : radius); level++) {
        for (const op of plain ? ['del', 'sub', 'ins'] : ['sub']) {
          for (const { text, soft } of buckets[level - 1] ?? []) {
            for (const next of neighbours(text, op)) {
              add(next, level, soft + (op === 'del' ? 0 : 1));
              if (await timeUp(budget)) { complete = false; break outer; }
            }
          }
        }
        if (wanted && [...wanted].every(id => (found.get(id)?.edits ?? Infinity) <= level)) break;
      }
      // A longer cut, then one more change on top of it.
      if (complete && !onlyNearest && !(wanted && [...wanted].every(id => (found.get(id)?.edits ?? Infinity) <= radius))) {
        deepLoop: for (const { text, cost } of deep) {
          if (cost < radius) continue;
          for (const op of ['del', 'sub']) {
            for (const next of neighbours(text, op)) {
              add(next, cost + 1, op === 'del' ? 0 : 1);
              if (await timeUp(budget)) { complete = false; break deepLoop; }
            }
          }
        }
      }
      // Powers and magnitudes: the nearest number that has the badge, by walking out from the original.
      if (plain && (!wanted || [...wanted].some(id => isNearest(id)))) {
        const [, sign, whole, decimals = ''] = plain;
        const scanStarted = Date.now();
        const nearest = new Map();
        const differs = text => [...text].reduce((count, ch, i) => count + (ch === base[i] ? 0 : 1), 0) + Math.abs(text.length - base.length);
        const wholeValue = Number(whole);
        const decimalValue = decimals.length && decimals.length <= 15 ? Number(decimals) : null;
        const visit = (text, forDecimal, gap) => {
          const result = evaluate(text);
          if (!result) return;
          for (const id of result.badges) {
            if (!isNearest(id) || s.have.has(id) || (wanted && !wanted.has(id)) || (nearest.get(id)?.gap ?? Infinity) <= gap) continue;
            const badge = get(id);
            if (!badge || isDecimalBadge(badge) !== forDecimal) continue;
            const edits = differs(text);
            nearest.set(id, { number: result.number, ep: result.ep, edits, soft: edits, rank: 0, dist: 0, gap });
          }
        };
        // Numbers near a value that are powers or triangular: a handful of candidates cover the far ones.
        const around = value => {
          const out = new Set();
          if (value > 0) {
            for (let k = 2; k <= 20; k++) {
              const root = Math.round(value ** (1 / k));
              for (const r of [root - 1, root, root + 1]) if (r >= 0) out.add(r ** k);
            }
            for (const base of [2, 3, 5, 6, 7, 10, 11, 12, 13]) {
              const e = Math.round(Math.log(value) / Math.log(base));
              for (const x of [e - 1, e, e + 1]) if (x >= 0) out.add(base ** x);
            }
            const m = Math.round((Math.sqrt(8 * value + 1) - 1) / 2);
            for (const x of [m - 1, m, m + 1]) if (x >= 0) out.add(x * (x + 1) / 2);
          }
          return [...out].filter(v => Number.isSafeInteger(v) && v >= 0);
        };
        if (whole.length <= 15) for (const v of around(wholeValue)) if (v !== wholeValue) visit(sign + String(v) + (decimals ? '.' + decimals : ''), false, Math.abs(v - wholeValue));
        if (decimalValue !== null) for (const v of around(decimalValue)) if (v !== decimalValue && v < 10 ** decimals.length) visit(`${sign}${whole}.${String(v).padStart(decimals.length, '0')}`, true, Math.abs(v - decimalValue));
        // Ouroboros: n to the power n. The game awards it for n well past the 7 its description mentions
        // (it gives 10 000 000 000 = 10^10 too), so the nearest few are tried.
        const selfPowers = [];
        for (let n = 1; n <= 25; n++) selfPowers.push(BigInt(n) ** BigInt(n));
        const gapOf = (a, b) => (a > b ? a - b : b - a);
        const nearestSelf = value => [...selfPowers].sort((a, b) => { const da = gapOf(a, value); const db = gapOf(b, value); return da < db ? -1 : da > db ? 1 : 0; }).slice(0, 2);
        if (whole.length <= 40) {
          const w = BigInt(whole);
          for (const v of nearestSelf(w)) if (v !== w) visit(sign + v.toString() + (decimals ? '.' + decimals : ''), false, Number(gapOf(v, w)));
        }
        if (decimals && decimals.length <= 40) {
          const d = BigInt(decimals);
          for (const v of nearestSelf(d)) if (v !== d && v.toString().length <= decimals.length) visit(`${sign}${whole}.${v.toString().padStart(decimals.length, '0')}`, true, Number(gapOf(v, d)));
        }
        for (let offset = 1; offset <= SCAN_REACH; offset++) {
          if (whole.length <= 15) {
            visit(sign + String(wholeValue + offset) + (decimals ? '.' + decimals : ''), false, offset);
            if (wholeValue - offset >= 0) visit(sign + String(wholeValue - offset) + (decimals ? '.' + decimals : ''), false, offset);
          }
          if (decimalValue !== null) {
            const top = 10 ** decimals.length;
            if (decimalValue + offset < top) visit(`${sign}${whole}.${String(decimalValue + offset).padStart(decimals.length, '0')}`, true, offset);
            if (decimalValue - offset >= 0) visit(`${sign}${whole}.${String(decimalValue - offset).padStart(decimals.length, '0')}`, true, offset);
          }
          if (offset % 25 === 0) {
            await pause();
            if (Date.now() - scanStarted > SCAN_MS) { complete = false; break; }
          }
        }
        for (const id of [...found.keys()]) if (isNearest(id)) found.delete(id);
        for (const [id, entry] of nearest) found.set(id, entry);
      }
      return { found, complete };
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
      let { found, complete } = await search(s, 2, new Set([badge.id]));
      if (!found.get(badge.id) && isImaginaryBadge(badge)) {
        // A badge about the imaginary digits cannot come from the first number: try the matching coefficient.
        const given = /^(?:NEG_)?HCOMPLEX_\d+_(\d+)_/.exec(badge.id);
        const part = given ? Number(given[1]) : 1;
        if (part >= 1 && part <= 3) {
          const more = await search(s, 2, new Set([badge.id]), part);
          for (const [id, entry] of more.found) if (better(entry, found.get(id))) found.set(id, entry);
          complete = complete && more.complete;
        }
      }
      const hit = found.get(badge.id);
      return { ...answer, estimated: !!hit, complete, after: hit ? { ep: hit.ep, rarity: tierOf(hit.ep, hit.number), number: hit.number, edits: hit.edits } : null };
    }

    // The badges on the jars this player owns, read from the game the way the game's own bag does.
    // The answer's exact shape is not relied on: every jar is an entry of the first list in it, and a
    // jar's badge is any text in that entry the game recognises as a badge.
    const ownedBadges = async () => {
      let response;
      try { response = await fetch('/api/items/jars', { credentials: 'include' }); } catch { return { error: 'Could not reach the game to read your jars.' }; }
      if (response.status === 401 || response.status === 403) return { error: 'Sign in to RNGidle in the open tab to use your own jars.' };
      if (!response.ok) return { error: 'The game would not list your jars right now. Try again in a moment.' };
      let body;
      try { body = await response.json(); } catch { return { error: 'The game’s list of jars could not be read.' }; }
      const firstList = (node, depth = 0) => {
        if (Array.isArray(node)) return node;
        if (!node || typeof node !== 'object' || depth > 2) return null;
        for (const value of Object.values(node)) { const found = firstList(value, depth + 1); if (found) return found; }
        return null;
      };
      const strings = (node, found, depth = 0) => {
        if (typeof node === 'string') found.push(node);
        else if (node && typeof node === 'object' && depth < 5) for (const value of Object.values(node)) strings(value, found, depth + 1);
        return found;
      };
      const jars = firstList(body) ?? [];
      const counts = new Map();
      for (const jar of jars) {
        const ids = new Set(strings(jar, []).filter(text => /^[A-Za-z0-9_]{1,140}$/.test(text) && get(text)));
        for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      return { jars: jars.length, counts };
    };

    if (op === 'best') {
      const s = subjectOf(String(input.number));
      const radius = Math.min(3, Math.max(1, Math.floor(Number(input.radius)) || 2));
      const group = ['decimal', 'imaginary', 'other'].includes(input.group) ? input.group : 'all';
      const leave = input.leaveOut && typeof input.leaveOut === 'object' ? input.leaveOut : {};
      // Badges hardly anyone has: the constants, the ones that take two numbers (_↔_), NaN and nothingness,
      // and the "across the point" family.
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
      const { found, complete } = await search(s, radius, owned ? new Set(owned.counts.keys()) : null);
      // One row per number the jars would make: many badges lead to the same number.
      const byNumber = new Map();
      for (const [id, hit] of found) {
        const badge = get(id);
        if (!badge || !(hit.ep > s.ep) || judge(s, badge) || (!owned && ((group !== 'all' && groupOf(badge) !== group) || rare(badge)))) continue;
        const row = byNumber.get(hit.number) ?? { number: hit.number, ep: hit.ep, edits: hit.edits, rarity: tierOf(hit.ep, hit.number), badges: [] };
        row.edits = Math.min(row.edits, hit.edits);
        row.badges.push({ ...summary(badge), edits: hit.edits, ...(owned ? { count: owned.counts.get(id) } : {}) });
        byNumber.set(hit.number, row);
      }
      const rows = [...byNumber.values()].sort((a, b) => b.ep - a.ep).slice(0, 40).map(row => {
        const badges = row.badges.sort((a, b) => a.edits - b.edits || b.ep - a.ep);
        return { ...row, gain: row.ep - s.ep, more: Math.max(0, badges.length - 6), badges: badges.slice(0, 6) };
      });
      return { ok: true, number: s.shown, ep: s.ep, rarity: tierOf(s.ep, s.shown), rows, looked: found.size, radius, complete, ...(owned ? { jars: owned.jars } : {}) };
    }
    return fail('Unknown request.');
  } catch (error) {
    return fail(error?.message || 'The game could not analyze this number.');
  }
}
