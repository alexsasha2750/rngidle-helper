// "Shops right now": when each shop restocks, and how the live Black Market offers compare
// with the EP you have. Reads through the background worker; never buys anything.
import { clock, ep, make, send } from './popup-format.js';
import { priceHint, skewOf, slotLeft } from './market-hints.js';

const t = (key, params) => globalThis.shopHelperI18n?.t(key, params) ?? key;
const $ = id => document.getElementById(id);
const el = {
  panel: $('panel-autobuy'),
  sub: $('market-sub'), wallet: $('market-wallet'),
  shopState: $('market-shop-state'), shopClock: $('market-shop-clock'),
  blackState: $('market-black-state'), blackClock: $('market-black-clock'),
  offersWrap: $('market-offers-wrap'), offers: $('market-offers'),
};
const POLL_MS = 10000;
const state = { data: null, error: '', names: new Map(), loading: true };

function localizedHint(price, wallet) {
  const raw = priceHint(price, wallet);
  if (raw.tone === 'ok') {
    const share = wallet > 0 ? (price / wallet) * 100 : 100;
    return { tone: 'ok', text: share < 1 ? t('autobuy.marketUnderOne') : t('autobuy.marketShare', { percent: share >= 10 ? Math.round(share) : share.toFixed(1) }) };
  }
  if (raw.tone === 'short') return { tone: 'short', text: t('autobuy.marketNeedMore', { amount: ep(price - wallet) }) };
  return raw;
}

function renderTiles() {
  const { data } = state;
  const skew = skewOf(data);
  const shop = data?.shop, black = data?.black;
  const shopLeft = slotLeft(shop, skew), blackLeft = slotLeft(black, skew);

  el.shopState.textContent = !shop ? '—' : t(shop.open && !shop.eaten ? 'autobuy.marketOpen' : 'autobuy.marketClosed');
  el.shopState.dataset.tone = !shop ? 'idle' : shop.open && !shop.eaten ? 'good' : 'away';
  el.shopClock.textContent = !shop || shopLeft == null ? '' : shopLeft > 0
    ? t(shop.open && !shop.eaten ? 'autobuy.marketRestocksIn' : 'autobuy.marketNextSlotIn', { time: clock(shopLeft) }) : t('autobuy.marketUpdating');

  const blackOpen = !!black && black.open && !black.eaten;
  el.blackState.textContent = !black ? '—' : t(blackOpen ? (black.dealt ? 'autobuy.marketDealMade' : 'autobuy.marketOpen') : 'autobuy.marketClosed');
  el.blackState.dataset.tone = !black ? 'idle' : blackOpen ? 'good' : 'away';
  el.blackClock.textContent = !black || blackLeft == null ? '' : blackLeft > 0
    ? t(blackOpen ? 'autobuy.marketClosesIn' : 'autobuy.marketNextSlotIn', { time: clock(blackLeft) }) : t('autobuy.marketUpdating');
}

function renderOffers() {
  const { data } = state;
  const black = data?.black;
  const show = !!black && black.open && !black.eaten && black.items.length > 0;
  el.offersWrap.hidden = !show;
  el.offers.replaceChildren();
  if (!show) return;
  const wallet = data.wallet;
  for (const offer of black.items) {
    const gone = offer.left < 1 || offer.bought > 0;
    const hint = gone ? { tone: 'gone', text: t(offer.bought > 0 ? 'autobuy.marketBought' : 'autobuy.marketSoldOut') } : localizedHint(offer.price, wallet);
    const row = make('li', `offer is-${hint.tone}`);
    const top = make('div', 'offer-top');
    top.append(make('span', 'offer-name', state.names.get(offer.id) || offer.id.replace(/_/g, ' ')), make('span', 'offer-price', `${ep(offer.price)} EP`));
    row.append(top, make('span', 'offer-hint', hint.text || t('autobuy.marketSignInHint')));
    el.offers.append(row);
  }
}

function render() {
  const { data } = state;
  el.wallet.textContent = data && Number.isFinite(data.wallet) ? `EP ${ep(data.wallet)}` : 'EP —';
  el.sub.textContent = state.error ? state.error
    : state.loading ? t('autobuy.marketChecking')
    : data?.tab && !data.tab.open ? t('autobuy.marketOpenTab')
    : data?.tab && !data.tab.signedIn ? t('autobuy.marketSignIn')
    : t('autobuy.marketLive');
  renderTiles();
  renderOffers();
}

async function refresh() {
  const reply = await send({ type: 'MARKET_STATUS' });
  state.loading = false;
  if (reply.ok) { state.error = ''; state.data = reply; } else { state.error = reply.error || t('autobuy.marketError'); }
  render();
}

async function init() {
  fetch(chrome.runtime.getURL('black-catalog.json')).then(r => r.json()).then(list => {
    if (Array.isArray(list)) state.names = new Map(list.filter(i => i && typeof i.id === 'string').map(i => [i.id, String(i.name || i.id)]));
    renderOffers();
  }).catch(() => {});
  render();
  globalThis.shopHelperI18n?.ready?.then(() => render());
  globalThis.shopHelperI18n?.onChange?.(() => render());
  void refresh();
  setInterval(renderTiles, 1000);
  setInterval(() => { if (!document.hidden && !el.panel.hidden) void refresh(); }, POLL_MS);
  new MutationObserver(() => { if (!el.panel.hidden) void refresh(); }).observe(el.panel, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !el.panel.hidden) void refresh(); });
}

void init();
