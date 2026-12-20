// "Find in rolls" in the Checker tab: search the numbers of the rolling session on screen for a part and jump to
// the hits. The scan runs in the game page (game-page.js rollSearchInPage); this polls it, so hits show up and
// can be jumped to while the scan is still going.
import { CHECKER_ROLLS_KEY, normalizeRollsState } from './checker-state.js';
import { make, send } from './popup-format.js';

const t = (key, params) => globalThis.shopHelperI18n?.t(key, params) ?? key;
const $ = id => globalThis.document?.getElementById(id) ?? null;
const el = { form: $('rolls-form'), query: $('rolls-query'), button: $('rolls-button'), result: $('rolls-result') };
const SHOWN = 500;
const grouped = value => Number(value).toLocaleString('en-US');
const errorText = code => t(`checker.rolls${{ badQuery: 'BadQuery', noRolls: 'NoRolls', notPaused: 'NotPaused', noTab: 'NoTab' }[code] ?? 'Failed'}`);

let timer = 0;
let run = 0;
let shown = 0;
let ui = null;
let savedItems = [];
let lastStatus = null;
let readyToSave = false;

function saveRollsState() {
  if (!readyToSave || !el.form) return;
  const payload = normalizeRollsState({
    query: el.query.value,
    result: lastStatus ? { items: savedItems, ...lastStatus } : null,
  });
  chrome.storage?.local.set({ [CHECKER_ROLLS_KEY]: payload }).catch(() => {});
}

function appendItem(item) {
  const row = make('li');
  const go = make('button', 'best-row');
  go.type = 'button';
  go.dataset.index = String(item.index);
  go.title = t('checker.rollsGo');
  go.append(make('span', 'best-rank', t('checker.rollsPlace', { place: grouped(item.index + 1) })), make('strong', 'best-number', item.number));
  row.append(go);
  ui.list.append(row);
}

function renderStatus() {
  if (!ui || !lastStatus) return;
  const params = { scanned: grouped(lastStatus.scanned), total: grouped(lastStatus.total), count: grouped(lastStatus.count) };
  ui.status.textContent = lastStatus.done ? (lastStatus.count ? t('checker.rollsDone', params) : t('checker.rollsNone')) : t('checker.rollsSearching', params);
  ui.note.textContent = lastStatus.count > SHOWN ? t('checker.rollsMore', { shown: SHOWN, count: grouped(lastStatus.count) }) : '';
  if (lastStatus.done) ui.stop.hidden = true;
}

function build() {
  const status = make('p', 'best-intro');
  const stop = make('button', 'btn btn-ghost btn-small', t('checker.rollsStop'));
  stop.type = 'button';
  const head = make('div', 'jar-chosen-head');
  head.append(status, stop);
  const list = make('ol', 'rolls-list');
  const note = make('p', 'fine-print');
  const error = make('p', 'checker-error');
  error.hidden = true;
  el.result.replaceChildren(head, error, list, note);
  shown = 0;
  savedItems = [];
  lastStatus = null;
  ui = { status, stop, list, note, error };
  stop.addEventListener('click', () => {
    clearInterval(timer);
    void send({ type: 'ROLL_SEARCH', op: 'stop' });
    ui.stop.hidden = true;
    if (lastStatus) { lastStatus = { ...lastStatus, done: true }; renderStatus(); saveRollsState(); }
  });
  list.addEventListener('click', async event => {
    const button = event.target instanceof Element ? event.target.closest('button[data-index]') : null;
    if (!button) return;
    const reply = await send({ type: 'ROLL_SEARCH', op: 'go', index: Number(button.dataset.index) });
    ui.error.hidden = reply.ok;
    if (!reply.ok) ui.error.textContent = errorText(reply.error);
  });
}

async function poll(id) {
  const reply = await send({ type: 'ROLL_SEARCH', op: 'status', from: shown });
  if (id !== run || !ui) return;
  if (!reply.ok) {
    clearInterval(timer);
    ui.stop.hidden = true;
    if (lastStatus) {
      lastStatus = { ...lastStatus, done: true };
      renderStatus();
      saveRollsState();
      return;
    }
    ui.status.textContent = '';
    ui.error.hidden = false;
    ui.error.textContent = errorText(reply.error);
    return;
  }
  for (const item of reply.items ?? []) {
    if (shown >= SHOWN) break;
    appendItem(item);
    savedItems.push(item);
    shown++;
  }
  // Items past the shown cap are skipped, not queued: the count still says how many there are.
  if ((reply.items?.length ?? 0) && shown >= SHOWN) shown = reply.count;
  lastStatus = { scanned: reply.scanned, total: reply.total, count: reply.count, done: reply.done === true };
  renderStatus();
  saveRollsState();
  if (reply.done) clearInterval(timer);
}

async function search(event) {
  event.preventDefault();
  clearInterval(timer);
  const id = ++run;
  build();
  saveRollsState();
  const reply = await send({ type: 'ROLL_SEARCH', op: 'start', query: el.query.value });
  if (id !== run) return;
  if (!reply.ok) { ui.stop.hidden = true; ui.error.hidden = false; ui.error.textContent = errorText(reply.error); return; }
  await poll(id);
  if (!ui.stop.hidden) timer = setInterval(() => { void poll(id); }, 400);
}

if (el.form) {
  el.form.addEventListener('submit', search);
  el.query.addEventListener('input', saveRollsState);
  Promise.all([
    globalThis.shopHelperI18n?.ready ?? Promise.resolve(),
    chrome.storage?.local.get(CHECKER_ROLLS_KEY).catch(() => ({})),
  ]).then(([, stored]) => {
    const saved = normalizeRollsState(stored?.[CHECKER_ROLLS_KEY]);
    if (saved.query && !el.query.value) el.query.value = saved.query;
    if (saved.result) {
      const id = ++run;
      build();
      for (const item of saved.result.items) {
        if (shown >= SHOWN) break;
        appendItem(item);
        savedItems.push(item);
        shown++;
      }
      if (shown >= SHOWN) shown = saved.result.count;
      lastStatus = { scanned: saved.result.scanned, total: saved.result.total, count: saved.result.count, done: saved.result.done };
      renderStatus();
      if (!saved.result.done) {
        void poll(id);
        timer = setInterval(() => { void poll(id); }, 400);
      }
    }
    readyToSave = true;
  }).catch(() => { readyToSave = true; });
  globalThis.shopHelperI18n?.onChange?.(() => renderStatus());
}
