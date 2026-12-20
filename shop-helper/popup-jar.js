// The jar tools in the Checker tab. A Full Soul Jar gives one badge to the number you roll. Two screens:
//
//   Jar       type a number, pick the badge on the jar, check: shows the EP the number would have with it.
//   Best jar  type a number and see which badges would earn it the most EP, best first.
//
// The game's own engine does the work (in the game tab, through the background worker); this only
// shows the answer.
//
// A badge in the list is either plain or a pattern whose id and label hold {a}, {b} or {n}: the numbers
// in "Ascending Across the Point · 2↔3" or "Decimal Prime Number · 5 places". The player chooses those
// numbers below the list. Imaginary badges can also be the quaternion, octonion or sedenion version, and
// a badge with a negative version can be taken as that version.
import { CHECKER_JAR_KEY, normalizeJarState } from './checker-state.js';
import { make, send } from './popup-format.js';
import { formatCompactEP } from './ep-format.js';
import { normalizeRarity, rarityPill, setRarity } from './popup-rarity.js';

const t = (key, params) => globalThis.shopHelperI18n?.t(key, params) ?? key;
const $ = id => globalThis.document?.getElementById(id) ?? null;
const el = {
  form: $('jar-form'), number: $('jar-number'), search: $('jar-search'), group: $('jar-group'),
  picker: $('jar-picker'), chosen: $('jar-chosen'), chosenName: $('jar-chosen-name'), chosenEp: $('jar-chosen-ep'), change: $('jar-change'),
  negative: $('jar-negative'), negativeField: $('jar-negative-field'),
  params: $('jar-params'), imag: $('jar-imag'), type: $('jar-type'), level: $('jar-level'), levelField: $('jar-level-field'), part: $('jar-part'), partField: $('jar-part-field'),
  list: $('jar-list'), count: $('jar-count'), empty: $('jar-list-empty'), button: $('jar-button'), result: $('jar-result'),
  bestForm: $('best-form'), bestNumber: $('best-number'), bestGroup: $('best-group'),
  bestButton: $('best-button'), bestResult: $('best-result'),
  leaveBox: $('best-leave'), leaveConstants: $('best-leave-constants'), leaveArrows: $('best-leave-arrows'), leaveRare: $('best-leave-rare'), leaveAcross: $('best-leave-across'), leavePlaces: $('best-leave-places'), bestOwned: $('best-owned'),
};
const MAX_SHOWN = 40;
const grouped = value => Number(value).toLocaleString('en-US', { maximumFractionDigits: 0 });
// Whole numbers while they are short; the very big ones in scientific form.
const full = value => (Math.abs(Number(value)) >= 1e21 ? Number(value).toExponential(3) : grouped(value));
const short = value => formatCompactEP(value);

// Number types an imaginary badge can belong to: the game's hypercomplex levels and their parts.
export const TYPES = {
  complex: null,
  quaternion: { level: 2, parts: 3 },
  octonion: { level: 3, parts: 7 },
  sedenion: { level: 4, parts: 15 },
  pathion: { level: 5, parts: 31 },
  chingon: { level: 6, parts: 63 },
  routon: { level: 7, parts: 127 },
  voudon: { level: 8, parts: 255 },
  higher: null,
};

export function hyperMeta(type, customLevel = null) {
  if (type === 'higher') {
    const level = Number(customLevel);
    return Number.isInteger(level) && level >= 2 && level <= 16 ? { level, parts: (2 ** level) - 1 } : null;
  }
  return TYPES[type] ?? null;
}

const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''));
export const labelFor = (badge, values) => fill(badge.label, values);

// The id the game knows the badge by, once its numbers (and number type) are chosen.
export function badgeIdFor(badge, values, type = 'complex', part = 0, customLevel = null) {
  const id = fill(badge.id, values);
  const hyper = badge.group === 'imaginary' ? hyperMeta(type, customLevel) : null;
  return hyper ? `HCOMPLEX_${hyper.level}_${part}_${id}` : id;
}

// Finds a listed badge from the id of a concrete one (a jar the player owns): plain ids match directly,
// numbered ones through their pattern, and the NEG_ and HCOMPLEX_ forms are peeled off first.
export function locateBadge(list, id) {
  let rest = String(id);
  let negative = false, type = 'complex', part = 0, level = null;
  if (rest.startsWith('NEG_')) { negative = true; rest = rest.slice(4); }
  const hyper = /^HCOMPLEX_(\d+)_(\d+)_(.+)$/.exec(rest);
  if (hyper) {
    const parsedLevel = Number(hyper[1]);
    const name = Object.keys(TYPES).find(key => TYPES[key]?.level === parsedLevel);
    if (name) { type = name; part = Number(hyper[2]); rest = hyper[3]; }
    else if (Number.isInteger(parsedLevel) && parsedLevel >= 2 && parsedLevel <= 16) {
      type = 'higher'; level = parsedLevel; part = Number(hyper[2]); rest = hyper[3];
    }
  }
  if (rest.startsWith('NEG_')) { negative = true; rest = rest.slice(4); }
  const pack = (badge, values) => ({ badge, values, negative, type, part, ...(level !== null ? { level } : {}) });
  const exact = list.find(badge => badge.id === rest);
  if (exact) return pack(exact, {});
  for (const badge of list) {
    if (!badge.params?.length) continue;
    const keys = [];
    let source = '^';
    badge.id.split(/\{(\w+)\}/).forEach((piece, index) => {
      if (index % 2) { keys.push(piece); source += '(\\d+)'; } else source += piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    });
    const match = new RegExp(source + '$').exec(rest);
    if (match) return pack(badge, Object.fromEntries(keys.map((key, index) => [key, Number(match[index + 1])])));
  }
  return null;
}

// Search ignores case and accents, looks at the badge's name and id, and skips the {a}/{b}/{n} marks.
export function filterBadges(list, query, limit = MAX_SHOWN, group = 'all') {
  const fold = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const words = fold(query).split(/\s+/).filter(Boolean);
  const text = badge => fold(`${badge.label.replace(/\{\w+\}/g, '')} ${badge.id.replace(/\{\w+\}/g, '').replaceAll('_', ' ')}`);
  const inGroup = list.filter(badge => group === 'all' || badge.group === group);
  const hits = words.length ? inGroup.filter(badge => words.every(word => text(badge).includes(word))) : inGroup;
  return { shown: hits.slice(0, limit), total: hits.length };
}

let badges = [];
let loading = false;
let chosen = null;
let values = {};
let lastResult = null;
let lastBestResult = null;
let readyToSave = false;

function saveJarState() {
  if (!readyToSave || !el.form) return;
  const payload = normalizeJarState({
    number: el.number.value,
    search: el.search.value,
    group: el.group.value,
    chosen,
    values,
    negative: el.negative.checked,
    type: el.type.value,
    level: el.level ? Number(el.level.value) : 9,
    part: Number(el.part.value),
    result: lastResult,
    bestResult: lastBestResult,
  });
  chrome.storage?.local.set({ [CHECKER_JAR_KEY]: payload }).catch(() => {});
}

const defaults = badge => Object.fromEntries((badge.params ?? []).map(param => [param.key, param.value]));
const negativeChosen = () => !!chosen?.negative && !!el.negative?.checked;

function renderChosen() {
  el.picker.hidden = !!chosen;
  el.chosen.hidden = !chosen;
  if (!chosen) return;
  el.chosenName.textContent = `${chosen.emoji} ${labelFor(chosen, values)}`.trim();
  el.chosenEp.textContent = t('checker.jarBadgeEp', { ep: grouped(chosen.ep) });
}

function renderList() {
  const { shown, total } = filterBadges(badges, el.search.value, MAX_SHOWN, el.group.value);
  el.list.replaceChildren();
  el.empty.hidden = total > 0 || loading;
  el.count.textContent = total > shown.length ? t('checker.jarShowing', { shown: shown.length, total: grouped(total) }) : '';
  for (const badge of shown) {
    const item = make('li');
    const pick = make('button', 'jar-pick');
    pick.type = 'button';
    pick.dataset.id = badge.id;
    pick.setAttribute('aria-pressed', String(chosen?.id === badge.id));
    pick.append(make('span', 'jar-pick-name', `${badge.emoji} ${labelFor(badge, defaults(badge))}`.trim()), make('span', 'jar-pick-ep', t('checker.jarBadgeEp', { ep: short(badge.ep) })));
    item.append(pick);
    el.list.append(item);
  }
}

const PARAM_LABELS = { a: 'checker.jarParamA', b: 'checker.jarParamB', n: 'checker.jarParamN' };

// The number boxes for a badge that takes numbers, the negative choice, and the type choice for an imaginary one.
function renderOptions() {
  el.params.replaceChildren();
  el.params.hidden = !chosen?.params?.length;
  for (const param of chosen?.params ?? []) {
    const label = make('label', 'field-label');
    const input = make('input');
    Object.assign(input, { type: 'number', min: String(param.min), max: String(param.max), step: '1', value: String(values[param.key]) });
    input.inputMode = 'numeric';
    input.dataset.key = param.key;
    label.append(make('span', '', t(PARAM_LABELS[param.key])), input);
    el.params.append(label);
  }
  el.negativeField.hidden = !chosen?.negative;
  if (!chosen?.negative) el.negative.checked = false;
  el.imag.hidden = chosen?.group !== 'imaginary';
  if (el.levelField) el.levelField.hidden = el.type.value !== 'higher';
  const type = hyperMeta(el.type.value, el.level?.value);
  el.partField.hidden = !type;
  if (type) {
    el.part.max = String(type.parts);
    if (Number(el.part.value) > type.parts) el.part.value = '0';
  }
}

function pickBadge(next, { negative = false, persist = true } = {}) {
  chosen = next;
  values = next ? defaults(next) : {};
  if (el.negative) el.negative.checked = negative && !!next?.negative;
  renderOptions();
  renderChosen();
  renderList();
  if (persist) saveJarState();
}

// The result sits below the form, which can be taller than the window: bring it into view.
function reveal(target) {
  target.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
}

function message(target, className, text) {
  target.replaceChildren(make('p', className, text));
  reveal(target);
}

async function loadBadges() {
  if (badges.length || loading) return;
  loading = true;
  el.count.textContent = t('checker.jarBadgesLoading');
  const reply = await send({ type: 'JAR_BADGES' });
  loading = false;
  el.count.textContent = '';
  if (reply.ok && Array.isArray(reply.badges) && reply.badges.length) {
    badges = reply.badges;
  } else {
    message(el.result, 'checker-error', t('checker.jarBadgesFailed', { error: reply.error || '' }));
  }
  renderList();
}

// The big summary card shared by both screens: the number, and the EP it would have.
function summaryCard({ number, rarity, label, ep, gain, was }) {
  const card = make('div', 'checker-summary jar-summary');
  const numberBlock = make('div', 'checker-number-block');
  numberBlock.append(make('span', 'checker-result-label', t(was ? 'checker.jarResult' : 'checker.jarNumber')));
  const row = make('div', 'checker-number-row');
  const tier = normalizeRarity(rarity);
  setRarity(row.appendChild(make('strong', 'checker-number', String(number))), tier);
  if (tier) row.append(rarityPill(tier));
  numberBlock.append(row);
  if (was) numberBlock.append(make('span', 'checker-score-compact', t('checker.jarWas', { number: was })));
  const scoreBlock = make('div', 'checker-score-block');
  scoreBlock.append(make('span', 'checker-score-label', label), make('strong', 'checker-score', t('checker.jarEpValue', { ep: full(ep) })), make('span', 'checker-score-compact', `≈ ${short(ep)} EP`));
  if (gain) scoreBlock.append(make('span', 'jar-gain', gain));
  card.append(numberBlock, scoreBlock);
  return card;
}

export function render(result, target = el.result, { scroll = true } = {}) {
  const out = make('div', 'jar-answer');
  const holds = !result.reason;
  const after = holds ? result.after : null;
  const gain = after ? after.ep - result.ep : 0;
  // The number after the jar is the main figure; the number you typed is the small "was" line.
  out.append(summaryCard({
    number: after ? after.number : result.number,
    was: after && after.number !== result.number ? result.number : '',
    rarity: after ? after.rarity : result.rarity,
    label: after ? t('checker.jarAfter') : t('checker.jarNow'),
    ep: after ? after.ep : result.ep,
    gain: after ? (gain > 0 ? t('checker.jarGain', { gain: short(gain) }) : gain < 0 ? t('checker.jarLoss', { loss: short(-gain) }) : t('checker.jarSame')) : '',
  }));
  const verdict = make('p', holds ? 'jar-verdict is-good' : 'jar-verdict is-bad',
    holds ? t('checker.jarCan', { number: result.number }) : t(`checker.jar${result.reason[0].toUpperCase()}${result.reason.slice(1)}`, { number: result.number }));
  const detail = make('div', 'jar-detail');
  detail.append(make('p', 'jar-badge', `${result.badge.emoji} ${result.badge.label}`.trim()), verdict);
  if (after) {
    if (after.edits > 0) detail.append(make('p', 'jar-changes', t('checker.jarChanges', { count: after.edits, from: result.number, to: after.number })));
    const before = make('p', 'jar-before');
    before.append(make('span', 'checker-result-label', t('checker.jarNow')), make('strong', '', t('checker.jarEpValue', { ep: full(result.ep) })));
    detail.append(before);
  }
  if (result.rule) {
    detail.append(make('p', 'jar-rule', t('checker.jarRule', { rule: result.rule.text })), make('p', 'fine-print', t(result.rule.sure ? 'checker.jarRuleGame' : 'checker.jarRuleGuess')));
    if (after?.random) detail.append(make('p', 'fine-print', t('checker.jarRandom')));
  }
  if (holds && !after) detail.append(make('p', 'fine-print', t('checker.jarUnknown')));
  out.append(detail);
  target.replaceChildren(out);
  if (scroll) reveal(target);
}

// The numbers the player typed, or an error saying what range is allowed.
function readValues() {
  for (const param of chosen.params ?? []) {
    const number = Number(values[param.key]);
    if (!Number.isInteger(number) || number < param.min || number > param.max) return t('checker.jarRange', { min: param.min, max: param.max });
  }
  return '';
}

async function check(event) {
  event?.preventDefault();
  const number = el.number.value.trim();
  if (!number) { message(el.result, 'checker-error', t('checker.jarNeedNumber')); el.number.focus(); return; }
  if (!chosen) { message(el.result, 'checker-error', t('checker.jarNeedBadge')); el.search.focus(); return; }
  const problem = readValues();
  if (problem) { message(el.result, 'checker-error', problem); return; }
  const customLevel = el.type.value === 'higher' ? Number(el.level?.value) : null;
  if (chosen.group === 'imaginary' && el.type.value === 'higher' && (!Number.isInteger(customLevel) || customLevel < 2 || customLevel > 16)) {
    message(el.result, 'checker-error', t('checker.jarRange', { min: 2, max: 16 }));
    return;
  }
  const part = Number(el.part.value);
  const hyper = chosen.group === 'imaginary' ? hyperMeta(el.type.value, customLevel) : null;
  if (hyper && !(Number.isInteger(part) && part >= 0 && part <= hyper.parts)) { message(el.result, 'checker-error', t('checker.jarRange', { min: 0, max: hyper.parts })); return; }
  el.button.disabled = true;
  message(el.result, 'checker-loading', t('checker.jarChecking'));
  const reply = await send({ type: 'CHECK_JAR', number, badge: badgeIdFor(chosen, values, el.type.value, part, customLevel), negative: negativeChosen() });
  el.button.disabled = false;
  if (reply.ok && reply.result) { lastResult = reply.result; saveJarState(); render(reply.result); }
  else message(el.result, 'checker-error', reply.error || t('checker.jarFailed'));
}

// ----- Best jar -----

export function renderBest(result, target = el.bestResult, { scroll = true } = {}) {
  const out = make('div', 'jar-answer');
  out.append(summaryCard({ number: result.number, rarity: result.rarity, label: t('checker.jarNow'), ep: result.ep }));
  if (!result.rows.length) {
    out.append(make('p', 'fine-print', t(result.jars === undefined ? 'checker.bestNone' : 'checker.bestOwnedNone')));
    target.replaceChildren(out);
    if (scroll) reveal(target);
    return;
  }
  out.append(make('p', 'best-intro', result.jars === undefined ? t('checker.bestIntro') : t('checker.bestOwnedSummary', { jars: result.jars })));
  const list = make('ol', 'best-list');
  result.rows.forEach((row, index) => {
    const item = make('li');
    const pick = make('button', 'best-row');
    pick.type = 'button';
    pick.dataset.index = String(index);
    pick.title = t('checker.bestOpen');
    const head = make('span', 'best-head');
    const tier = normalizeRarity(row.rarity);
    const number = make('strong', 'best-number', row.number);
    setRarity(number, tier);
    head.append(make('span', 'best-rank', String(index + 1)), number);
    if (tier) head.append(rarityPill(tier, { small: true }));
    const figures = make('span', 'best-figures');
    figures.append(make('strong', 'best-gain', `+${short(row.gain)} EP`), make('span', 'best-after', t('checker.jarEpValue', { ep: short(row.ep) })), make('span', 'best-after', t('checker.bestEdits', { count: row.edits })));
    if (row.random) figures.append(make('span', 'best-after', t('checker.bestRandom')));
    const names = row.badges.map(badge => `${badge.emoji} ${badge.label}${badge.guess ? '*' : ''}${badge.count > 1 ? ` ×${badge.count}` : ''}`.trim());
    if (row.more) names.push(t('checker.bestMore', { count: row.more }));
    pick.append(head, figures, make('span', 'best-badges', names.join(' · ')));
    item.append(pick);
    list.append(item);
  });
  out.append(list, make('p', 'fine-print', t('checker.bestLooked', { count: grouped(result.looked) })));
  if (result.rows.some(row => row.badges.some(badge => badge.guess))) out.append(make('p', 'fine-print', t('checker.bestGuessNote')));
  target.replaceChildren(out);
  if (scroll) reveal(target);
}

let bestRows = [];

async function findBest(event) {
  event?.preventDefault();
  const number = el.bestNumber.value.trim();
  if (!number) { message(el.bestResult, 'checker-error', t('checker.jarNeedNumber')); el.bestNumber.focus(); return; }
  el.bestButton.disabled = true;
  message(el.bestResult, 'checker-loading', t('checker.bestSearching'));
  const leaveOut = { constants: el.leaveConstants.checked, arrows: el.leaveArrows.checked, rare: el.leaveRare.checked, across: el.leaveAcross.checked, places: el.leavePlaces.checked };
  const reply = await send({ type: 'BEST_JARS', number, group: el.bestGroup.value, leaveOut, owned: el.bestOwned.checked });
  el.bestButton.disabled = false;
  if (reply.ok && reply.result) { bestRows = reply.result.rows; lastBestResult = reply.result; saveJarState(); renderBest(reply.result); }
  else message(el.bestResult, 'checker-error', reply.error || t('checker.jarFailed'));
}

// Tapping a ranked number opens its first badge in the Jar checker with the same number, and checks it.
async function openRow(row) {
  await loadBadges();
  const target = locateBadge(badges, row.badges[0]?.id);
  if (!target?.badge) return;
  el.number.value = el.bestNumber.value;
  pickBadge(target.badge, { negative: target.negative, persist: false });
  Object.assign(values, target.values);
  el.type.value = target.type;
  if (el.level && target.level !== undefined) el.level.value = String(target.level);
  el.part.value = String(target.part);
  renderOptions();
  renderChosen();
  saveJarState();
  document.getElementById('subtab-jar')?.click();
  await check();
}

if (el.form) {
  el.form.addEventListener('submit', check);
  el.search.addEventListener('input', () => { renderList(); saveJarState(); });
  el.group.addEventListener('change', () => { renderList(); saveJarState(); });
  el.search.addEventListener('focus', () => { void loadBadges(); });
  el.list.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest('button[data-id]') : null;
    if (button) pickBadge(badges.find(badge => badge.id === button.dataset.id) ?? null);
  });
  el.change.addEventListener('click', () => {
    pickBadge(null);
    void loadBadges();
    el.search.focus({ preventScroll: true });
  });
  el.negative.addEventListener('change', saveJarState);
  el.params.addEventListener('input', event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.dataset.key) return;
    values[input.dataset.key] = input.value === '' ? NaN : Number(input.value);
    renderChosen();
    saveJarState();
  });
  el.type.addEventListener('change', () => { renderOptions(); saveJarState(); });
  el.level?.addEventListener('input', () => { renderOptions(); saveJarState(); });
  el.part.addEventListener('input', saveJarState);
  document.getElementById('jar-examples')?.addEventListener('click', event => {
    const chip = event.target instanceof Element ? event.target.closest('[data-jar-example]') : null;
    if (!chip) return;
    el.number.value = chip.dataset.jarExample;
    el.bestNumber.value = el.number.value;
    saveJarState();
    el.number.focus({ preventScroll: true });
  });
  // One starting number for both screens.
  el.number.addEventListener('input', () => { el.bestNumber.value = el.number.value; saveJarState(); });
  el.bestNumber.addEventListener('input', () => { el.number.value = el.bestNumber.value; saveJarState(); });

  // A new key, so everyone starts with the four leave-out options on.
  const OPTIONS_KEY = 'bestJarOptions2';
  const options = { group: el.bestGroup, constants: el.leaveConstants, arrows: el.leaveArrows, rare: el.leaveRare, across: el.leaveAcross, places: el.leavePlaces, owned: el.bestOwned };
  const syncOptions = () => {
    const owned = el.bestOwned.checked;
    el.bestGroup.disabled = owned;
    el.leaveBox.disabled = owned;
  };
  const saveOptions = () => {
    syncOptions();
    const saved = Object.fromEntries(Object.entries(options).map(([key, input]) => [key, input.type === 'checkbox' ? input.checked : input.value]));
    chrome.storage?.local.set({ [OPTIONS_KEY]: saved }).catch(() => {});
  };
  chrome.storage?.local.get(OPTIONS_KEY).then(({ [OPTIONS_KEY]: saved }) => {
    for (const [key, input] of Object.entries(options)) {
      if (saved?.[key] === undefined) continue;
      if (input.type === 'checkbox') input.checked = saved[key] === true; else input.value = String(saved[key]);
    }
    syncOptions();
  }).catch(() => {});
  for (const input of Object.values(options)) input.addEventListener('change', saveOptions);

  // Restore saved Jar and Best jar inputs and results when the popup reopens.
  Promise.all([
    globalThis.shopHelperI18n?.ready ?? Promise.resolve(),
    chrome.storage?.local.get([CHECKER_JAR_KEY, 'uiTab', 'uiCheckerSub']).catch(() => ({})),
  ]).then(([, stored]) => {
    const saved = normalizeJarState(stored?.[CHECKER_JAR_KEY]);
    if (saved.number && !el.number.value) { el.number.value = saved.number; el.bestNumber.value = saved.number; }
    if (saved.search && !el.search.value) el.search.value = saved.search;
    el.group.value = saved.group;
    if (saved.chosen) {
      chosen = saved.chosen;
      values = { ...defaults(saved.chosen), ...saved.values };
    }
    el.negative.checked = saved.negative;
    el.type.value = saved.type;
    if (el.level) el.level.value = String(saved.level);
    el.part.value = String(saved.part);
    renderOptions();
    renderChosen();
    renderList();
    if (saved.result) { lastResult = saved.result; render(saved.result, el.result, { scroll: false }); }
    if (saved.bestResult) { lastBestResult = saved.bestResult; bestRows = saved.bestResult.rows; renderBest(saved.bestResult, el.bestResult, { scroll: false }); }
    if (stored?.uiTab === 'checker' && stored?.uiCheckerSub === 'jar' && !chosen) void loadBadges();
    readyToSave = true;
  }).catch(() => { readyToSave = true; });

  el.bestForm.addEventListener('submit', findBest);
  el.bestResult.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest('button[data-index]') : null;
    const row = button ? bestRows[Number(button.dataset.index)] : null;
    if (row) void openRow(row);
  });

  globalThis.shopHelperI18n?.onChange?.(() => {
    renderChosen();
    renderOptions();
    renderList();
    if (lastResult) render(lastResult, el.result, { scroll: false });
    if (lastBestResult) renderBest(lastBestResult, el.bestResult, { scroll: false });
  });
  // The Checker tab is the only place this shows, so the badges load when it is first used.
  document.getElementById('tab-checker')?.addEventListener('click', () => { void loadBadges(); });
  document.getElementById('subtab-jar')?.addEventListener('click', () => { void loadBadges(); });
  renderChosen();
}
