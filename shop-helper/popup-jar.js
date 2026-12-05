// The Jar checker in the Checker tab: pick a number and the badge a Full Soul Jar holds, and see whether
// the jar could give it and what the number would score with it. The game's own engine does the
// work (in the game tab, through the background worker); this only shows the answer.
import { make, send } from './popup-format.js';
import { rarityPill } from './popup-rarity.js';

const t = (key, params) => globalThis.shopHelperI18n?.t(key, params) ?? key;
const $ = id => globalThis.document?.getElementById(id) ?? null;
const el = {
  form: $('jar-form'), number: $('jar-number'), search: $('jar-search'), picked: $('jar-picked'),
  list: $('jar-list'), empty: $('jar-list-empty'), button: $('jar-button'), result: $('jar-result'),
};
const MAX_SHOWN = 40;
const grouped = value => Number(value).toLocaleString('en-US', { maximumFractionDigits: 0 });

let badges = [];
let loading = false;
let chosen = null;

// Search ignores case and accents, and looks at the badge's name and its id.
export function filterBadges(list, query, limit = MAX_SHOWN) {
  const words = String(query ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/\s+/).filter(Boolean);
  const text = badge => `${badge.label} ${badge.id.replaceAll('_', ' ')}`.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const hits = words.length ? list.filter(badge => words.every(word => text(badge).includes(word))) : list;
  return hits.slice(0, limit);
}

function renderPicked() {
  el.picked.textContent = chosen ? t('checker.jarPicked', { badge: `${chosen.emoji} ${chosen.label}`.trim() }) : t('checker.jarNonePicked');
}

function renderList() {
  const shown = filterBadges(badges, el.search.value);
  el.list.replaceChildren();
  el.empty.hidden = shown.length > 0 || loading;
  for (const badge of shown) {
    const item = make('li');
    const pick = make('button', 'jar-pick');
    pick.type = 'button';
    pick.dataset.id = badge.id;
    pick.setAttribute('aria-pressed', String(chosen?.id === badge.id));
    pick.append(make('span', 'jar-pick-name', `${badge.emoji} ${badge.label}`.trim()), make('span', 'jar-pick-ep', t('checker.jarBadgeEp', { ep: grouped(badge.ep) })));
    item.append(pick);
    el.list.append(item);
  }
}

function message(className, text) {
  el.result.replaceChildren(make('p', className, text));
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
  out.append(make('p', 'jar-badge', `${result.badge.emoji} ${result.badge.label}`.trim()), verdict);
  if (holds) {
    const blocks = make('div', 'jar-blocks');
    blocks.append(block(t('checker.jarNow'), result.ep, result.rarity));
    if (result.after) {
      const gain = result.after.ep - result.ep;
      blocks.append(block(t('checker.jarAfter'), result.after.ep, result.after.rarity, gain > 0 ? t('checker.jarGain', { gain: grouped(gain) }) : t('checker.jarSame')));
    }
    out.append(blocks);
    if (!result.after) out.append(make('p', 'fine-print', t('checker.jarNoEstimate')));
  } else {
    const blocks = make('div', 'jar-blocks');
    blocks.append(block(t('checker.jarNow'), result.ep, result.rarity));
    out.append(blocks);
  }
  el.result.replaceChildren(out);
}

async function check(event) {
  event.preventDefault();
  const number = el.number.value.trim();
  if (!number) { message('checker-error', t('checker.jarNeedNumber')); el.number.focus(); return; }
  if (!chosen) { message('checker-error', t('checker.jarNeedBadge')); el.search.focus(); return; }
  el.button.disabled = true;
  message('checker-loading', t('checker.jarChecking'));
  const reply = await send({ type: 'CHECK_JAR', number, badge: chosen.id });
  el.button.disabled = false;
  if (reply.ok && reply.result) render(reply.result);
  else message('checker-error', reply.error || 'Could not check that.');
}

if (el.form) {
  el.form.addEventListener('submit', check);
  el.search.addEventListener('input', renderList);
  el.search.addEventListener('focus', () => { void loadBadges(); });
  el.list.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest('button[data-id]') : null;
    if (!button) return;
    chosen = badges.find(badge => badge.id === button.dataset.id) ?? null;
    renderPicked();
    renderList();
  });
  globalThis.shopHelperI18n?.onChange?.(() => { renderPicked(); renderList(); });
  // The Checker tab is the only place this shows, so the badges load when it is first used.
  document.getElementById('tab-checker')?.addEventListener('click', () => { void loadBadges(); });
}
