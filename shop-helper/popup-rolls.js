// "Find in rolls" in the Checker tab: search the numbers of the rolling session on screen for a part and jump to
// the hits. The scan runs in the game page (game-page.js rollSearchInPage); this polls it, so hits show up and
// can be jumped to while the scan is still going.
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
  ui = { status, stop, list, note, error };
  stop.addEventListener('click', () => { clearInterval(timer); void send({ type: 'ROLL_SEARCH', op: 'stop' }); ui.stop.hidden = true; });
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
  if (!reply.ok) { clearInterval(timer); ui.status.textContent = ''; ui.error.hidden = false; ui.error.textContent = errorText(reply.error); return; }
  for (const item of reply.items ?? []) {
    if (shown >= SHOWN) break;
    const row = make('li');
    const go = make('button', 'best-row');
    go.type = 'button';
    go.dataset.index = String(item.index);
    go.title = t('checker.rollsGo');
    go.append(make('span', 'best-rank', t('checker.rollsPlace', { place: grouped(item.index + 1) })), make('strong', 'best-number', item.number));
    row.append(go);
    ui.list.append(row);
    shown++;
  }
  // Items past the shown cap are skipped, not queued: the count still says how many there are.
  if ((reply.items?.length ?? 0) && shown >= SHOWN) shown = reply.count;
  const params = { scanned: grouped(reply.scanned), total: grouped(reply.total), count: grouped(reply.count) };
  ui.status.textContent = reply.done ? (reply.count ? t('checker.rollsDone', params) : t('checker.rollsNone')) : t('checker.rollsSearching', params);
  ui.note.textContent = reply.count > SHOWN ? t('checker.rollsMore', { shown: SHOWN, count: grouped(reply.count) }) : '';
  if (reply.done) { clearInterval(timer); ui.stop.hidden = true; }
}

async function search(event) {
  event.preventDefault();
  clearInterval(timer);
  const id = ++run;
  build();
  const reply = await send({ type: 'ROLL_SEARCH', op: 'start', query: el.query.value });
  if (id !== run) return;
  if (!reply.ok) { ui.stop.hidden = true; ui.error.hidden = false; ui.error.textContent = errorText(reply.error); return; }
  await poll(id);
  if (!ui.stop.hidden) timer = setInterval(() => { void poll(id); }, 400);
}

if (el.form) el.form.addEventListener('submit', search);
