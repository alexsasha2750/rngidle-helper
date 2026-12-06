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

    // A jar does not just add a badge: the game's release screen shows the number before and after, so
    // the number is rewritten until it has the badge. The server picks the rewrite and cannot be asked,
    // so this finds the numbers that differ in the fewest digits (signs and the point stay put) and
    // lets the game's own scoring say which badges each one has. Rewrites too big to find that way
    // (constants, exact numbers) come back as unknown instead of as a guess.
    const BUDGET_MS = 10000;
    const pause = () => new Promise(resolve => setTimeout(resolve, 0));
    const search = async (s, radius, wanted) => {
      const started = Date.now();
      const found = new Map();
      let complete = true;
      const consider = (candidate, edits) => {
        let analysis;
        try { analysis = analyseNumber(candidate); } catch { return; }
        const ep = Number(analysis?.ep);
        if (!Array.isArray(analysis?.badges) || !Number.isFinite(ep)) return;
        const number = String(analysis.number ?? candidate);
        for (const raw of analysis.badges) {
          const id = String(raw);
          if (s.have.has(id) || (wanted && !wanted.has(id))) continue;
          const now = found.get(id);
          if (!now || edits < now.edits || (edits === now.edits && ep > now.ep)) found.set(id, { number, ep, edits });
        }
      };
      // Whole in Disguise: every fractional digit becomes zero, however many there are.
      if (s.kind.decimal) {
        const zeroed = s.shown.replace(/(\d)\.(\d+)/g, (_, whole, digits) => `${whole}.${'0'.repeat(digits.length)}`);
        if (zeroed !== s.shown) consider(zeroed, [...s.shown].filter((ch, i) => ch !== zeroed[i]).length);
      }
      // Cost is the number of changes: each swapped digit, and each cut (the whole part cut to its first
      // digits; the decimals cut to two, the usual, or to one or three at a double cost). Jars cut numbers this way: "single digit"
      // turns 573951.678 into 5.678, and decimal jars keep at most two decimals.
      const seen = new Set([s.shown]);
      const buckets = [[s.shown]];
      const add = (candidate, cost) => {
        if (seen.has(candidate) || /^[-−+]?0\d/.test(candidate)) return;
        seen.add(candidate);
        (buckets[cost] ??= []).push(candidate);
        consider(candidate, cost);
      };
      const plain = /^([-−+]?)(\d+)(?:\.(\d+))?$/.exec(s.shown.replace(/\s+/g, ''));
      if (plain) {
        const [, sign, whole, decimals = ''] = plain;
        const wholes = [{ text: whole, cost: 0 }];
        for (let keep = 1; keep < whole.length; keep++) wholes.push({ text: whole.slice(0, keep), cost: 1 });
        const decs = [{ text: decimals, cost: 0 }];
        for (let keep = 1; keep < Math.min(4, decimals.length); keep++) decs.push({ text: decimals.slice(0, keep), cost: keep === 2 ? 1 : 2 });
        for (const w of wholes) for (const d of decs) {
          const cost = w.cost + d.cost;
          if (cost > 0 && cost <= radius) add(sign + w.text + (d.text ? '.' + d.text : ''), cost);
        }
      }
      let calls = 0;
      outer: for (let cost = 0; cost < radius; cost++) {
        for (const base of buckets[cost] ?? []) {
          for (let spot = 0; spot < base.length; spot++) {
            if (!/\d/.test(base[spot])) continue;
            for (let digit = 0; digit <= 9; digit++) {
              if (String(digit) === base[spot]) continue;
              add(base.slice(0, spot) + digit + base.slice(spot + 1), cost + 1);
              if (++calls % 200 === 0) {
                await pause();
                if (Date.now() - started > BUDGET_MS) { complete = false; break outer; }
              }
            }
          }
        }
        if (wanted && [...wanted].every(id => (found.get(id)?.edits ?? Infinity) <= cost + 1)) break;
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
      const { found, complete } = await search(s, 2, new Set([badge.id]));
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
      // Badges hardly anyone has: the constants, the ones that take two numbers (_↔_), NaN and nothingness.
      const rare = badge => (leave.constants === true && /^(NEG_)?(CONSTANT_|DECIMAL_PI_)/.test(badge.id))
        || (leave.arrows === true && badge.label.includes('↔'))
        || (leave.rare === true && ['NOT_A_NUMBER', 'NOTHINGNESS', 'OG_NOTHINGNESS'].includes(badge.id));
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
