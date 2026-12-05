// The Jar checker in the Checker tab: pick a number and the badge a Full Soul Jar holds, and see whether
// the jar could give it and what the number would score with it. The game's own engine does the
// work (in the game tab, through the background worker); this only shows the answer.
//
// A badge in the list is either plain or a pattern whose id and label hold {a}, {b} or {n}: the numbers
// in "Ascending Across the Point · 2↔3" or "Decimal Prime Number · 5 places". The player chooses those
// numbers below the list. Imaginary badges can also be the quaternion, octonion or sedenion version.
import { make, send } from './popup-format.js';
import { rarityPill } from './popup-rarity.js';

const t = (key, params) => globalThis.shopHelperI18n?.t(key, params) ?? key;
const $ = id => globalThis.document?.getElementById(id) ?? null;
const el = {
  form: $('jar-form'), number: $('jar-number'), search: $('jar-search'), group: $('jar-group'), picked: $('jar-picked'),
  params: $('jar-params'), imag: $('jar-imag'), type: $('jar-type'), part: $('jar-part'), partField: $('jar-part-field'),
  list: $('jar-list'), count: $('jar-count'), empty: $('jar-list-empty'), button: $('jar-button'), result: $('jar-result'),
};
const MAX_SHOWN = 40;
const grouped = value => Number(value).toLocaleString('en-US', { maximumFractionDigits: 0 });

// Number types an imaginary badge can belong to: the game's hypercomplex levels and their parts.
export const TYPES = { complex: null, quaternion: { level: 2, parts: 3 }, octonion: { level: 3, parts: 7 }, sedenion: { level: 4, parts: 15 } };

const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''));
export const labelFor = (badge, values) => fill(badge.label, values);

// The id the game knows the badge by, once its numbers (and number type) are chosen.
export function badgeIdFor(badge, values, type = 'complex', part = 0) {
  const id = fill(badge.id, values);
  const hyper = badge.group === 'imaginary' ? TYPES[type] : null;
  return hyper ? `HCOMPLEX_${hyper.level}_${part}_${id}` : id;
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

const defaults = badge => Object.fromEntries((badge.params ?? []).map(param => [param.key, param.value]));

function renderPicked() {
  el.picked.textContent = chosen
    ? t('checker.jarPicked', { badge: `${chosen.emoji} ${labelFor(chosen, values)}`.trim() })
    : t('checker.jarNonePicked');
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
    pick.append(make('span', 'jar-pick-name', `${badge.emoji} ${labelFor(badge, defaults(badge))}`.trim()), make('span', 'jar-pick-ep', t('checker.jarBadgeEp', { ep: grouped(badge.ep) })));
    item.append(pick);
    el.list.append(item);
  }
}

const PARAM_LABELS = { a: 'checker.jarParamA', b: 'checker.jarParamB', n: 'checker.jarParamN' };

// The number boxes for a badge that takes numbers, and the type choice for an imaginary one.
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
  el.imag.hidden = chosen?.group !== 'imaginary';
  const type = TYPES[el.type.value];
  el.partField.hidden = !type;
  if (type) {
    el.part.max = String(type.parts);
    if (Number(el.part.value) > type.parts) el.part.value = '0';
  }
}

function pickBadge(next) {
  chosen = next;
  values = next ? defaults(next) : {};
  renderPicked();
  renderOptions();
  renderList();
}

// The result sits below the badge list, which can be taller than the window: bring it into view.
function reveal() {
  el.result.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
}

function message(className, text) {
  el.result.replaceChildren(make('p', className, text));
  reveal();
}

async function loadBadges() {
  if (badges.length || loading) return;
  loading = true;
  message('checker-loading', t('checker.jarBadgesLoading'));
  const reply = await send({ type: 'JAR_BADGES' });
  loading = false;
  if (reply.ok && Array.isArray(reply.badges) && reply.badges.length) {
    badges = reply.badges;
    el.result.replaceChildren();
  } else {
    message('checker-error', t('checker.jarBadgesFailed', { error: reply.error || '' }));
  }
  renderList();
}

function block(label, ep, rarity, extra) {
  const box = make('div', 'jar-block');
  const number = make('strong', 'jar-ep', t('checker.jarEpValue', { ep: grouped(ep) }));
  box.append(make('span', 'checker-result-label', label), number);
  if (rarity) box.append(rarityPill(rarity, { small: true }));
  if (extra) box.append(make('span', 'jar-gain', extra));
  return box;
}

export function render(result) {
  const out = make('div', 'jar-answer');
  const holds = !result.reason;
  const verdict = make('p', holds ? 'jar-verdict is-good' : 'jar-verdict is-bad',
    holds ? t('checker.jarCan', { number: result.number }) : t(`checker.jar${result.reason[0].toUpperCase()}${result.reason.slice(1)}`, { number: result.number }));
  out.append(make('p', 'jar-for', t('checker.jarFor', { number: result.number })), make('p', 'jar-badge', `${result.badge.emoji} ${result.badge.label}`.trim()), verdict);
  const blocks = make('div', 'jar-blocks');
  blocks.append(block(t('checker.jarNow'), result.ep, result.rarity));
  if (holds && result.after) {
    const gain = result.after.ep - result.ep;
    blocks.append(block(t('checker.jarAfter'), result.after.ep, result.after.rarity, gain > 0 ? t('checker.jarGain', { gain: grouped(gain) }) : t('checker.jarSame')));
  }
  out.append(blocks);
  if (holds && !result.after) out.append(make('p', 'fine-print', t('checker.jarNoEstimate')));
  el.result.replaceChildren(out);
  reveal();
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
  event.preventDefault();
  const number = el.number.value.trim();
  if (!number) { message('checker-error', t('checker.jarNeedNumber')); el.number.focus(); return; }
  if (!chosen) { message('checker-error', t('checker.jarNeedBadge')); el.search.focus(); return; }
  const problem = readValues();
  if (problem) { message('checker-error', problem); return; }
  const part = Number(el.part.value);
  const hyper = chosen.group === 'imaginary' ? TYPES[el.type.value] : null;
  if (hyper && !(Number.isInteger(part) && part >= 0 && part <= hyper.parts)) { message('checker-error', t('checker.jarRange', { min: 0, max: hyper.parts })); return; }
  el.button.disabled = true;
  message('checker-loading', t('checker.jarChecking'));
  const reply = await send({ type: 'CHECK_JAR', number, badge: badgeIdFor(chosen, values, el.type.value, part) });
  el.button.disabled = false;
  if (reply.ok && reply.result) render(reply.result);
  else message('checker-error', reply.error || 'Could not check that.');
}

if (el.form) {
  el.form.addEventListener('submit', check);
  el.search.addEventListener('input', renderList);
  el.group.addEventListener('change', renderList);
  el.search.addEventListener('focus', () => { void loadBadges(); });
  el.list.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest('button[data-id]') : null;
    if (button) pickBadge(badges.find(badge => badge.id === button.dataset.id) ?? null);
  });
  el.params.addEventListener('input', event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.dataset.key) return;
    values[input.dataset.key] = input.value === '' ? NaN : Number(input.value);
    renderPicked();
  });
  el.type.addEventListener('change', renderOptions);
  globalThis.shopHelperI18n?.onChange?.(() => { renderPicked(); renderOptions(); renderList(); });
  // The Checker tab is the only place this shows, so the badges load when it is first used.
  document.getElementById('tab-checker')?.addEventListener('click', () => { void loadBadges(); });
}
