// Persistence helpers for the four Checker screens (Number, Jar, Find in rolls, Best jar).
// Pure functions so saved inputs and results can be validated and unit-tested without Chrome APIs.

export const CHECKER_NUMBER_KEY = 'checkerNumberState';
export const CHECKER_JAR_KEY = 'checkerJarState';
export const CHECKER_ROLLS_KEY = 'checkerRollsState';

const MAX_NUMBER_CHARS = 4000;
const MAX_QUERY_CHARS = 200;
const MAX_BADGES = 200;
const MAX_BEST_ROWS = 40;
const MAX_ROLL_ITEMS = 500;

const str = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const num = value => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const whole = (value, max = 999999) => (Number.isInteger(value) && value >= 0 && value <= max ? value : 0);

function normalizeRarity(value) {
  if (!value || typeof value !== 'object') return null;
  const tier = str(value.tier, 40);
  const label = str(value.label, 40);
  return tier ? { tier, label: label || tier } : null;
}

function normalizeNumberResult(value) {
  if (!value || typeof value !== 'object') return null;
  const number = str(value.number, MAX_NUMBER_CHARS);
  const totalScore = num(value.totalScore);
  if (!number || totalScore === null || !Array.isArray(value.badges)) return null;
  return {
    number,
    totalScore,
    rarity: normalizeRarity(value.rarity),
    badges: value.badges.slice(0, MAX_BADGES).filter(b => b && typeof b === 'object').map(b => ({
      id: str(b.id, 140),
      label: str(b.label || b.id, 120),
      emoji: str(b.emoji, 8),
      score: num(b.score) ?? 0,
      isScoring: b.isScoring !== false,
      multiplier: b.multiplier == null ? null : (num(b.multiplier) ?? (str(b.multiplier, 20) || null)),
    })),
  };
}

export function normalizeNumberState(value) {
  if (!value || typeof value !== 'object') return { input: '', result: null };
  return {
    input: str(value.input, MAX_NUMBER_CHARS),
    result: normalizeNumberResult(value.result),
  };
}

function normalizeBadgeSummary(item) {
  if (!item || typeof item !== 'object') return null;
  const id = str(item.id, 160);
  const label = str(item.label, 120);
  if (!id || !label) return null;
  const group = ['decimal', 'imaginary'].includes(item.group) ? item.group : 'other';
  return {
    id,
    label,
    emoji: str(item.emoji, 8),
    ep: num(item.ep) ?? 0,
    family: str(item.family, 80),
    group,
  };
}

function normalizeChosenBadge(item) {
  const base = normalizeBadgeSummary(item);
  if (!base) return null;
  const params = Array.isArray(item.params)
    ? item.params.slice(0, 2)
      .filter(p => p && ['a', 'b', 'n'].includes(p.key) && Number.isInteger(p.min) && Number.isInteger(p.max) && Number.isInteger(p.value))
      .map(p => ({ key: p.key, min: p.min, max: p.max, value: p.value }))
    : [];
  return { ...base, negative: item.negative === true, ...(params.length ? { params } : {}) };
}

function normalizeOutcome(item) {
  if (!item || typeof item !== 'object') return null;
  const number = str(item.number, MAX_NUMBER_CHARS);
  const ep = num(item.ep);
  if (!number || ep === null) return null;
  return {
    number,
    ep,
    rarity: normalizeRarity(item.rarity),
    edits: whole(item.edits, 999),
    random: item.random === true,
  };
}

function normalizeJarResult(value) {
  if (!value || typeof value !== 'object') return null;
  const number = str(value.number, MAX_NUMBER_CHARS);
  const ep = num(value.ep);
  const badge = normalizeBadgeSummary(value.badge);
  if (!number || ep === null || !badge) return null;
  const reasons = ['already', 'needsDecimal', 'needsNegative', 'needsImaginary', 'needsHyper'];
  return {
    number,
    ep,
    rarity: normalizeRarity(value.rarity),
    reason: reasons.includes(value.reason) ? value.reason : '',
    complete: value.complete !== false,
    rule: typeof value.rule?.text === 'string'
      ? { text: value.rule.text.slice(0, 400), sure: value.rule.sure === true, random: value.rule.random === true }
      : null,
    after: normalizeOutcome(value.after),
    badge,
  };
}

function normalizeBestResult(value) {
  if (!value || typeof value !== 'object') return null;
  const number = str(value.number, MAX_NUMBER_CHARS);
  const ep = num(value.ep);
  if (!number || ep === null || !Array.isArray(value.rows)) return null;
  const rows = value.rows.slice(0, MAX_BEST_ROWS).map(row => {
    const out = normalizeOutcome(row);
    if (!out || !Array.isArray(row.badges)) return null;
    const badges = row.badges.slice(0, 6).map(b => {
      const s = normalizeBadgeSummary(b);
      if (!s) return null;
      return { ...s, edits: whole(b.edits, 999), guess: b.guess === true, count: whole(b.count, 9999) };
    }).filter(Boolean);
    if (!badges.length) return null;
    return { ...out, gain: num(row.gain) ?? (out.ep - ep), more: whole(row.more, 999), badges };
  }).filter(Boolean);
  return {
    number,
    ep,
    rarity: normalizeRarity(value.rarity),
    looked: whole(value.looked, 999999),
    complete: value.complete !== false,
    rows,
    ...(Number.isInteger(value.jars) && value.jars >= 0 ? { jars: value.jars } : {}),
  };
}

const VALID_GROUPS = new Set(['all', 'decimal', 'imaginary', 'other']);
const VALID_TYPES = new Set(['complex', 'quaternion', 'octonion', 'sedenion', 'pathion', 'chingon', 'routon', 'voudon', 'higher']);

export function normalizeJarState(value) {
  if (!value || typeof value !== 'object') {
    return { number: '', search: '', group: 'all', chosen: null, values: {}, negative: false, type: 'complex', level: 9, part: 0, result: null, bestResult: null };
  }
  const values = {};
  if (value.values && typeof value.values === 'object') {
    for (const key of ['a', 'b', 'n']) {
      if (Number.isInteger(value.values[key])) values[key] = value.values[key];
    }
  }
  const level = Number.isInteger(Number(value.level)) ? Math.min(16, Math.max(2, Number(value.level))) : 9;
  const part = Number.isInteger(Number(value.part)) && Number(value.part) >= 0 ? Math.min(65535, Number(value.part)) : 0;
  return {
    number: str(value.number, MAX_NUMBER_CHARS),
    search: str(value.search, 120),
    group: VALID_GROUPS.has(value.group) ? value.group : 'all',
    chosen: normalizeChosenBadge(value.chosen),
    values,
    negative: value.negative === true,
    type: VALID_TYPES.has(value.type) ? value.type : 'complex',
    level,
    part,
    result: normalizeJarResult(value.result),
    bestResult: normalizeBestResult(value.bestResult),
  };
}

function normalizeRollsResult(value) {
  if (!value || typeof value !== 'object') return null;
  const total = whole(value.total, 10_000_000);
  if (total <= 0) return null;
  const scanned = Math.min(total, whole(value.scanned, 10_000_000));
  const items = Array.isArray(value.items)
    ? value.items.slice(0, MAX_ROLL_ITEMS)
      .filter(item => item && Number.isInteger(item.index) && item.index >= 0 && typeof item.number === 'string')
      .map(item => ({ index: item.index, number: item.number.slice(0, MAX_NUMBER_CHARS) }))
    : [];
  const count = Math.max(items.length, whole(value.count, 10_000_000));
  return { items, scanned, total, count, done: value.done === true };
}

export function normalizeRollsState(value) {
  if (!value || typeof value !== 'object') return { query: '', result: null };
  return {
    query: str(value.query, MAX_QUERY_CHARS),
    result: normalizeRollsResult(value.result),
  };
}
