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

    // ----- everything below works on one number -----
    const chunk = source.match(/analyse-number-[\w-]{8}\.js/)?.[0];
    if (!chunk) return fail(unreadable);
    const { analyseNumber } = await import(new URL(chunk, entryUrl).href);
    if (typeof analyseNumber !== 'function') return fail(unreadable);

    const CAP = 1e307, TRASHEST_EP = 1760;
    const total = ids => {
      const best = new Map(), counted = [];
      for (const id of ids) {
        const def = get(id);
        if (def?.family) { if (!best.has(def.family) || (Number(def.ep) || 0) > best.get(def.family).ep) best.set(def.family, { id, ep: Number(def.ep) || 0 }); } else counted.push(id);
      }
      for (const { id } of best.values()) counted.push(id);
      const sum = list => list.reduce((t, id) => Math.min(CAP, t + (Number(get(id)?.ep) || 0)), 0);
      const plain = sum(counted.filter(id => !negativeOnly.has(id) && !rules.isFractionalBadgeId(id) && !rules.isImaginaryBadgeId(id)));
      const negative = sum(counted.filter(id => negativeOnly.has(id)));
      const fractional = sum(counted.filter(id => rules.isFractionalBadgeId(id)));
      const imaginary = sum(counted.filter(id => rules.isImaginaryBadgeId(id)));
      const all = Math.min(CAP, plain + negative + fractional + imaginary);
      return all > 0 && all <= TRASHEST_EP ? 0 : all;
    };

    const subjectOf = number => {
      const analysis = analyseNumber(number);
      const shown = String(analysis?.number ?? number);
      const ep = Number(analysis?.ep);
      const have = Array.isArray(analysis?.badges) ? analysis.badges.map(String) : [];
      const without = have.filter(id => id !== 'TRASHEST');
      const text = shown.replace(/\s+/g, '');
      return {
        shown, ep, have, without,
        reproduced: Number.isFinite(ep) && analysis.trashestPenalty === 0 && total(without) === ep,
        kind: {
          decimal: /\d\.\d/.test(text),
          negative: /^[-−]/.test(text),
          imaginary: /\d[ijk]|[ijk]$|[ijk]\d/.test(text) && !/^(NaN|∅)$/.test(text),
          hyper: /\d[jk]|[jk]$|[jk]\d/.test(text),
        },
        // A negative imaginary part scales some imaginary badges in the game's total; not repeated here.
        negativeImaginary: /[-−]\d*\.?\d*[ijk]/.test(text),
      };
    };
    const tierOf = (score, shown) => {
      try { const tier = rarityOf?.(score, shown); return typeof tier === 'string' && tier ? (tier === 'transcendant' ? 'transcendent' : tier) : null; } catch { return null; }
    };
    // Why this number cannot take the badge ('' when it can).
    const judge = (s, badge) => {
      if (s.have.includes(badge.id)) return 'already';
      if (isDecimalBadge(badge) && !s.kind.decimal) return 'needsDecimal';
      if (isNegativeBadge(badge) && !s.kind.negative) return 'needsNegative';
      if (isImaginaryBadge(badge) && !s.kind.imaginary) return 'needsImaginary';
      if (badge.id.startsWith('HCOMPLEX_') && !s.kind.hyper) return 'needsHyper';
      return '';
    };
    const isWhole = badge => badge.id === 'DECIMAL_WHOLE' || badge.id === 'NEG_DECIMAL_WHOLE';
    const estimable = (s, badge) => s.reproduced && !(isImaginaryBadge(badge) && s.negativeImaginary);
    const scoreWith = (s, badge) => total([...s.without, badge.id]);
    // What the number would score with the badge, or null when that cannot be worked out. Whole in
    // Disguise makes every fractional digit zero, so the number becomes the same one with all-zero
    // decimals and is scored as that number (each zero is also a "redundant zero" badge in the game).
    const outcome = (s, badge) => {
      if (isWhole(badge)) {
        if (!s.kind.decimal) return null;
        const becomes = s.shown.replace(/(\d)\.(\d+)/g, (_, whole, digits) => `${whole}.${'0'.repeat(digits.length)}`);
        const ep = Number(analyseNumber(becomes)?.ep);
        return Number.isFinite(ep) ? { ep, rarity: tierOf(ep, becomes), becomes } : null;
      }
      if (!estimable(s, badge)) return null;
      const ep = scoreWith(s, badge);
      return { ep, rarity: tierOf(ep, s.shown) };
    };

    if (op === 'check') {
      const base = get(String(input.badge));
      if (!base) return fail('The game has no badge like that. If it takes numbers, try other numbers.');
      const badge = input.negative ? negativeOf(base) : base;
      if (!badge) return fail('That badge has no negative version.');
      const s = subjectOf(String(input.number));
      const reason = judge(s, badge);
      const result = reason ? null : outcome(s, badge);
      return {
        ok: true, number: s.shown, ep: s.ep, rarity: tierOf(s.ep, s.shown), reason, estimated: !!result,
        after: result ? { ep: result.ep, rarity: result.rarity } : null, ...(result?.becomes ? { becomes: result.becomes } : {}), badge: summary(badge),
      };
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
      const cap = Math.min(12, Math.max(2, Math.floor(Number(input.cap)) || 6));
      const group = ['decimal', 'imaginary', 'other'].includes(input.group) ? input.group : 'all';
      const leave = input.leaveOut && typeof input.leaveOut === 'object' ? input.leaveOut : {};
      // Badges hardly anyone has: the constants, the ones that take two numbers (_↔_), NaN and nothingness.
      const rare = entryOf => (leave.constants === true && /^(CONSTANT_|DECIMAL_PI_)/.test(entryOf.id))
        || (leave.arrows === true && entryOf.label.includes('↔'))
        || (leave.rare === true && ['NOT_A_NUMBER', 'NOTHINGNESS', 'OG_NOTHINGNESS'].includes(entryOf.id));
      const rows = new Map();
      const consider = (key, base, extra, negatives) => {
        for (const negative of negatives ? [false, true] : [false]) {
          const badge = negative ? negativeOf(base) : base;
          if (!badge || judge(s, badge)) continue;
          const result = outcome(s, badge);
          if (!result) continue;
          const gain = result.ep - s.ep;
          if (!(gain > 0)) continue;
          const id = key + (negative ? '|negative' : '');
          if (rows.get(id)?.gain >= gain) continue;
          rows.set(id, { ...summary(badge), ...extra, negative, after: result.ep, gain, rarity: result.rarity, ...(result.becomes ? { becomes: result.becomes } : {}) });
        }
      };
      let owned = null;
      if (input.owned === true) {
        owned = await ownedBadges();
        if (owned.error) return fail(owned.error);
        for (const [id, count] of owned.counts) consider(id, get(id), { template: id, values: {}, count, concrete: true }, false);
      } else {
        // Every way to fill in a pattern's numbers up to `cap` (an echo only exists for equal lengths, etc.).
        const combos = entryOf => {
          const params = entryOf.params ?? [];
          if (!params.length) return [{}];
          const ranges = params.map(param => { const out = []; for (let n = param.min; n <= Math.min(param.max, Math.max(cap, param.min)); n++) out.push(n); return out; });
          return params.length === 1
            ? ranges[0].map(a => ({ [params[0].key]: a }))
            : ranges[0].flatMap(a => ranges[1].map(b => ({ [params[0].key]: a, [params[1].key]: b })));
        };
        for (const entryOf of buildList()) {
          if ((group !== 'all' && entryOf.group !== group) || rare(entryOf)) continue;
          for (const values of combos(entryOf)) {
            const base = get(fill(entryOf.id, values));
            if (base) consider(entryOf.id, base, { template: entryOf.id, values }, input.negatives === true);
          }
        }
      }
      if (!rows.size && !s.reproduced && !owned) return fail('The game’s scoring for this number could not be repeated exactly, so its badges cannot be ranked. Try another number.');
      const ranked = [...rows.values()].sort((a, b) => b.gain - a.gain).slice(0, 60);
      return { ok: true, number: s.shown, ep: s.ep, rarity: tierOf(s.ep, s.shown), rows: ranked, looked: rows.size, exact: s.reproduced, ...(owned ? { jars: owned.jars } : {}) };
    }
    return fail('Unknown request.');
  } catch (error) {
    return fail(error?.message || 'The game could not analyze this number.');
  }
}
