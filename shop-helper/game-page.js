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

// Every badge a jar could hold, for the jar checker's search box: the game's named badges, its decimal
// and imaginary badges, and the families whose badges take numbers (such as "Ascending Across the Point
// · 2↔3" or "Decimal Prime Number · 5 places"). Those are returned once, as a pattern with {a}, {b} or
// {n} in the id and in the label, so the player can choose the numbers. The game's own lookup is the
// authority on which ids exist: nothing is listed unless it resolves, and the kinds and the constants
// are found from the game's own file rather than written down here.
export async function listBadgesInPage() {
  const fail = error => ({ ok: false, error });
  try {
    const entryUrl = [...document.scripts].map(script => script.src).find(src => /\/assets\/index-[\w-]+\.js(?:\?|$)/.test(src));
    if (!entryUrl) return fail('The game is still loading. Wait a moment and try again.');
    const entry = await import(entryUrl);
    let badges = null, rules = null;
    for (const name of Object.keys(entry)) {
      try {
        const value = entry[name];
        if (!value || typeof value !== 'object') continue;
        if (typeof value.resolveBadge === 'function' && typeof value.fixedBadgeIds === 'function') badges = value;
        if (typeof value.isFractionalBadgeId === 'function' && typeof value.isImaginaryBadgeId === 'function') rules = value;
      } catch { /* skip */ }
    }
    if (!badges || !rules) return fail('The game changed in a way this version cannot read. Check for an extension update.');

    const text = await (await fetch(entryUrl)).text();
    const tokens = [...new Set(text.match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*\b/g) ?? [])].filter(token => token.length <= 40);
    const fixed = [...badges.fixedBadgeIds()].map(String);
    const get = id => { try { const badge = badges.resolveBadge(id); return badge && typeof badge.label === 'string' ? badge : null; } catch { return null; } };
    const isDecimal = (id, badge) => !!badge?.decimal || rules.isFractionalBadgeId(id) || (id.startsWith('NEG_') && rules.isFractionalBadgeId(id.slice(4)));
    const isImaginary = (id, badge) => !!badge?.imaginary || rules.isImaginaryBadgeId(id);
    const groupOf = (id, badge) => (isImaginary(id, badge) ? 'imaginary' : isDecimal(id, badge) ? 'decimal' : 'other');
    const plain = (id, badge) => ({ id, label: badge.label, emoji: String(badge.emoji ?? ''), ep: Number(badge.ep) || 0, family: typeof badge.family === 'string' ? badge.family : '', group: groupOf(id, badge) });

    const list = [];
    const seen = new Set();
    const add = (id, badge, entryOnly = false) => {
      if (seen.has(id)) return;
      if (entryOnly && groupOf(id, badge) === 'other') return;
      seen.add(id);
      list.push(plain(id, badge));
    };
    for (const id of fixed) { const badge = get(id); if (badge) add(id, badge); }
    for (const id of fixed) { const badge = get(`DEC_${id}`); if (badge) add(`DEC_${id}`, badge); }
    // Named decimal and imaginary badges that are not in the fixed list (e.g. "Halfway There").
    for (const token of tokens) { if (!seen.has(token)) { const badge = get(token); if (badge) add(token, badge, true); } }

    // A family whose badges take numbers. `build` makes an id from the numbers; the first numbers that
    // resolve give the label, in which they are swapped for {a}, {b} or {n}.
    const swap = (label, shown, template) => {
      const at = label.lastIndexOf(shown);
      return at < 0 ? null : label.slice(0, at) + template + label.slice(at + shown.length);
    };
    const withNumber = (build, idTemplate) => {
      const first = [5, 3, 2, 4, 6, 1, 0, 7, 8, 9, 10].find(n => get(build(n)));
      if (first === undefined) return;
      const badge = get(build(first));
      const label = swap(badge.label, String(first), '{n}');
      const min = [0, 1, 2, 3, 4, 5].find(n => get(build(n))) ?? first;
      const max = [99, 60, 40, 20, 10].find(n => get(build(n))) ?? first;
      if (!label || seen.has(idTemplate)) return;
      seen.add(idTemplate);
      list.push({ ...plain(idTemplate, badge), label, params: [{ key: 'n', min, max, value: first }] });
    };
    const withPair = (build, idTemplate) => {
      const pairs = [[2, 2], [1, 1], [2, 1], [1, 2], [2, 3], [3, 3], [3, 4], [4, 4], [4, 5], [6, 6]];
      const first = pairs.find(([a, b]) => get(build(a, b)));
      if (!first) return;
      const badge = get(build(first[0], first[1]));
      const label = swap(badge.label, `${first[0]}↔${first[1]}`, '{a}↔{b}');
      if (!label || seen.has(idTemplate)) return;
      seen.add(idTemplate);
      list.push({ ...plain(idTemplate, badge), label, params: [{ key: 'a', min: 1, max: 99, value: first[0] }, { key: 'b', min: 1, max: 99, value: first[1] }] });
    };

    for (const prefix of ['DECIMAL_CROSS', 'IMAGINARY_CROSS', 'IMAGINARY_PAIR', 'IMAGINARY_LINK', 'IMAGINARY_MATH']) {
      for (const kind of tokens) {
        // Kinds need different sizes to exist (an echo needs equal lengths, a quartet needs four digits).
        const probe = [[3, 3], [4, 4], [2, 4], [6, 6], [2, 2], [5, 5]].some(([a, b]) => get(`${prefix}_${kind}_${a}_${b}`));
        if (!probe) continue;
        withPair((a, b) => `${prefix}_${kind}_${a}_${b}`, `${prefix}_${kind}_{a}_{b}`);
        if (prefix === 'DECIMAL_CROSS') withPair((a, b) => `NEG_${prefix}_${kind}_${a}_${b}`, `NEG_${prefix}_${kind}_{a}_{b}`);
      }
    }
    withPair((a, b) => `DECIMAL_SOLID_${a}_${b}`, 'DECIMAL_SOLID_{a}_{b}');
    withPair((a, b) => `NEG_DECIMAL_SOLID_${a}_${b}`, 'NEG_DECIMAL_SOLID_{a}_{b}');

    for (const id of fixed) {
      withNumber(n => `DEC_AT_${n}_${id}`, `DEC_AT_{n}_${id}`);
      withNumber(n => `IMAGINARY_BASE_${n}_${id}`, `IMAGINARY_BASE_{n}_${id}`);
      withNumber(n => `IMAGINARY_FRACTION_BASE_${n}_${id}`, `IMAGINARY_FRACTION_BASE_{n}_${id}`);
    }
    for (const token of tokens) if (get(`CONSTANT_${token}_5`)) withNumber(n => `CONSTANT_${token}_${n}`, `CONSTANT_${token}_{n}`);
    for (const stem of ['DECIMAL_PLACES', 'DECIMAL_INTEGER_DIGITS', 'DECIMAL_PI', 'IMAGINARY_EXACT', 'IMAGINARY_REAL_DIGITS', 'IMAGINARY_LENGTH']) {
      withNumber(n => `${stem}_${n}`, `${stem}_{n}`);
    }
    return { ok: true, badges: list };
  } catch (error) {
    return fail(error?.message || 'Could not read the game’s badges.');
  }
}

// The jar checker. The game's Full Soul Jar gives its one badge to the number you roll, if that
// number can hold it ("a badge of a decimal part, a minus sign or an imaginary part only goes to a
// number of that kind, and a number that already has it cannot take it"). The game's own scoring
// function that totals a badge list is not exported, so this repeats its sum (best badge per family,
// then the four kinds of badge added together, capped) and only trusts it after it has reproduced
// the game's own total for this very number from the number's own badges.
export async function checkJarInPage(number, badgeId) {
  const fail = error => ({ ok: false, error });
  const unreadable = 'The game changed in a way this version cannot read. Check for an extension update.';
  try {
    const entryUrl = [...document.scripts].map(script => script.src).find(src => /\/assets\/index-[\w-]+\.js(?:\?|$)/.test(src));
    if (!entryUrl) return fail('The game is still loading. Wait a moment and try again.');
    const entry = await import(entryUrl);
    const source = await (await fetch(entryUrl)).text();
    const chunk = source.match(/analyse-number-[\w-]{8}\.js/)?.[0];
    if (!chunk) return fail(unreadable);
    const { analyseNumber } = await import(new URL(chunk, entryUrl).href);
    if (typeof analyseNumber !== 'function') return fail(unreadable);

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
    if (!badges || !rules || !negativeOnly) return fail(unreadable);

    const analysis = analyseNumber(number);
    const shown = String(analysis?.number ?? number);
    const ep = Number(analysis?.ep);
    const have = Array.isArray(analysis?.badges) ? analysis.badges.map(String) : [];
    const badge = badges.resolveBadge(String(badgeId));
    if (!badge || typeof badge.label !== 'string') return fail('The game has no badge like that. If it takes numbers, try other numbers.');
    const tierOf = score => { try { const tier = rarityOf?.(score, shown); return typeof tier === 'string' && tier ? (tier === 'transcendant' ? 'transcendent' : tier) : null; } catch { return null; } };

    const CAP = 1e307, TRASHEST_EP = 1760;
    const add = (a, b) => Math.min(CAP, a + b);
    const total = ids => {
      const best = new Map(), counted = [];
      for (const id of ids) {
        const def = badges.resolveBadge(id);
        if (def?.family) { if (!best.has(def.family) || (Number(def.ep) || 0) > best.get(def.family).ep) best.set(def.family, { id, ep: Number(def.ep) || 0 }); } else counted.push(id);
      }
      for (const { id } of best.values()) counted.push(id);
      const sum = list => list.reduce((t, id) => add(t, Number(badges.resolveBadge(id)?.ep) || 0), 0);
      const plain = sum(counted.filter(id => !negativeOnly.has(id) && !rules.isFractionalBadgeId(id) && !rules.isImaginaryBadgeId(id)));
      const negative = sum(counted.filter(id => negativeOnly.has(id)));
      const fractional = sum(counted.filter(id => rules.isFractionalBadgeId(id)));
      const imaginary = sum(counted.filter(id => rules.isImaginaryBadgeId(id)));
      const all = Math.min(CAP, plain + negative + fractional + imaginary);
      return all > 0 && all <= TRASHEST_EP ? 0 : all;
    };

    const text = shown.replace(/\s+/g, '');
    const kind = {
      decimal: /\d\.\d/.test(text),
      negative: /^[-−]/.test(text),
      imaginary: /\d[ijk]|[ijk]$|[ijk]\d/.test(text) && !/^(NaN|∅)$/.test(text),
      hyper: /\d[jk]|[jk]$|[jk]\d/.test(text),
    };
    const isDecimalBadge = !!badge.decimal || rules.isFractionalBadgeId(badge.id) || (badge.id.startsWith('NEG_') && rules.isFractionalBadgeId(badge.id.slice(4)));
    const isImaginaryBadge = rules.isImaginaryBadgeId(badge.id);
    // "A minus sign": the negative-only badges, the plain Negative Number badge and the NEG_ versions.
    const isNegativeBadge = negativeOnly.has(badge.id) || badge.id === 'NEGATIVE_NUMBER' || badge.id.startsWith('NEG_');
    let reason = '';
    if (have.includes(badge.id)) reason = 'already';
    else if (isDecimalBadge && !kind.decimal) reason = 'needsDecimal';
    else if (isNegativeBadge && !kind.negative) reason = 'needsNegative';
    else if (isImaginaryBadge && !kind.imaginary) reason = 'needsImaginary';
    else if (badge.id.startsWith('HCOMPLEX_') && !kind.hyper) reason = 'needsHyper';

    const withoutTrashest = have.filter(id => id !== 'TRASHEST');
    const reproduced = Number.isFinite(ep) && analysis.trashestPenalty === 0 && total(withoutTrashest) === ep;
    // A negative imaginary part scales some imaginary badges in the game's total; not repeated here.
    const unsure = isImaginaryBadge && /[-−]\d*\.?\d*[ijk]/.test(text);
    let after = null;
    if (!reason && reproduced && !unsure) {
      const score = total([...withoutTrashest, badge.id]);
      after = { ep: score, rarity: tierOf(score) };
    }
    return {
      ok: true, number: shown, ep, rarity: tierOf(ep), reason, estimated: !!after, after,
      badge: { id: badge.id, label: badge.label, emoji: String(badge.emoji ?? ''), ep: Number(badge.ep) || 0, family: typeof badge.family === 'string' ? badge.family : '' },
    };
  } catch (error) {
    return fail(error?.message || 'The game could not analyze this number.');
  }
}
