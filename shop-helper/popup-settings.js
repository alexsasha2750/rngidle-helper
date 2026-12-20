// The Settings tab: theme, compact layout, how and about what to be alerted, and backup.
import { buildBackup, parseBackup } from './backup.js';
import { onPrefs, prefs, savePrefs, cue } from './popup-prefs.js';
import { send } from './popup-format.js';

const t = (key, params) => globalThis.shopHelperI18n?.t(key, params) ?? key;
const $ = id => document.getElementById(id);
const el = {
  lang: $('lang-choice'),
  theme: $('theme-choice'), compact: $('compact-toggle'), calm: $('calm-glitch'), potionNumbers: $('potion-numbers'), gpu: $('discrete-gpu'), antiKick: $('anti-kick'),
  desktop: $('chan-desktop'), sound: $('chan-sound'), flash: $('chan-flash'), volume: $('sound-volume'),
  testSound: $('test-sound'), testNotify: $('test-notify'),
  eventGlitch: $('event-glitch'), eventPurchase: $('event-purchase'), eventBlack: $('event-black'),
  note: $('alerts-note'),
  text: $('backup-text'), exportButton: $('backup-export'), importButton: $('backup-import'), status: $('backup-status'),
};

function render(p) {
  if (el.lang) {
    const choice = ['auto', 'en', 'ru', 'fr'].includes(p.lang) ? p.lang : 'auto';
    el.lang.value = choice;
  }
  for (const radio of el.theme.querySelectorAll('input[type="radio"]')) radio.checked = radio.value === p.theme;
  el.compact.checked = p.compact;
  el.calm.checked = p.calmGlitch;
  el.potionNumbers.checked = p.potionNumbers;
  el.gpu.checked = p.discreteGpu;
  el.antiKick.checked = p.antiKick;
  el.desktop.checked = p.channels.desktop;
  el.sound.checked = p.channels.sound;
  el.flash.checked = p.channels.titleFlash;
  if (document.activeElement !== el.volume) el.volume.value = String(Math.round(p.volume * 100));
  el.volume.disabled = !p.channels.sound;
  el.eventGlitch.checked = p.events.glitch;
  el.eventPurchase.checked = p.events.purchase;
  el.eventBlack.checked = p.events.black;
  const anyWay = p.channels.desktop || p.channels.sound || p.channels.titleFlash;
  el.note.textContent = anyWay ? '' : t('settings.alertsNoneNote');
}

el.lang?.addEventListener('change', () => {
  void savePrefs({ lang: el.lang.value });
  void globalThis.shopHelperI18n?.setLanguage?.(el.lang.value);
});
el.theme.addEventListener('change', event => {
  if (event.target instanceof HTMLInputElement && event.target.name === 'theme') void savePrefs({ theme: event.target.value });
});
el.compact.addEventListener('change', () => void savePrefs({ compact: el.compact.checked }));
el.calm.addEventListener('change', () => void savePrefs({ calmGlitch: el.calm.checked }));
el.potionNumbers.addEventListener('change', () => void savePrefs({ potionNumbers: el.potionNumbers.checked }));
el.gpu.addEventListener('change', () => void savePrefs({ discreteGpu: el.gpu.checked }));
el.antiKick.addEventListener('change', () => void savePrefs({ antiKick: el.antiKick.checked }));
el.desktop.addEventListener('change', () => void savePrefs({ channels: { desktop: el.desktop.checked } }));
el.sound.addEventListener('change', () => {
  void savePrefs({ channels: { sound: el.sound.checked } });
  if (el.sound.checked) cue('success', { force: true });
});
el.flash.addEventListener('change', () => void savePrefs({ channels: { titleFlash: el.flash.checked } }));
el.volume.addEventListener('input', () => void savePrefs({ volume: Number(el.volume.value) / 100 }));
el.volume.addEventListener('change', () => cue('success', { force: true }));
el.eventGlitch.addEventListener('change', () => void savePrefs({ events: { glitch: el.eventGlitch.checked } }));
el.eventPurchase.addEventListener('change', () => void savePrefs({ events: { purchase: el.eventPurchase.checked } }));
el.eventBlack.addEventListener('change', () => void savePrefs({ events: { black: el.eventBlack.checked } }));

el.testSound.addEventListener('click', () => {
  const played = cue('alert', { force: true });
  el.note.textContent = t(played ? 'settings.soundPlayed' : 'settings.soundBlocked');
});
el.testNotify.addEventListener('click', () => {
  try {
    chrome.notifications.create(`rngidle-test-${Date.now()}`, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title: t('settings.notifyTitle'),
      message: t('settings.notifyMessage'),
    }, () => {
      el.note.textContent = t(chrome.runtime.lastError ? 'settings.notifyBlocked' : 'settings.notifySent');
    });
  } catch {
    el.note.textContent = t('settings.notifyUnavailable');
  }
});

// ---------- backup ----------

function say(message) { el.status.textContent = message; }

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* the menu can be inside a frame that may not write to the clipboard */ }
  el.text.focus();
  el.text.select();
  try { return document.execCommand('copy'); } catch { return false; }
}

el.exportButton.addEventListener('click', async () => {
  const saved = await chrome.storage.local.get(['settings', 'glitchPrefs', 'uiPrefs']);
  const text = buildBackup(saved);
  el.text.value = text;
  say(t(await copyText(text) ? 'settings.backupCopied' : 'settings.backupCopyManual'));
});

el.importButton.addEventListener('click', async () => {
  const parsed = parseBackup(el.text.value);
  if (!parsed.ok) { say(parsed.error); return; }
  const applied = [];
  const write = {};
  if (parsed.glitchPrefs) { write.glitchPrefs = parsed.glitchPrefs; applied.push(t('settings.backupPartGlitch')); }
  if (parsed.uiPrefs) { write.uiPrefs = parsed.uiPrefs; applied.push(t('settings.backupPartPrefs')); }
  if (Object.keys(write).length) {
    await chrome.storage.local.set(write).catch(() => {});
    if (write.glitchPrefs) void send({ type: 'GLITCH_PREFS_CHANGED' });
  }
  if (parsed.settings) {
    // popup.js owns the unsaved-changes flow for auto-buy settings.
    document.dispatchEvent(new CustomEvent('shophelper:import-settings', { detail: parsed.settings }));
    applied.push(t('settings.backupPartAutobuy'));
  }
  const tail = parsed.settings ? t('settings.backupSaveHint') : '';
  say(`${t('settings.backupLoaded', { parts: applied.join(', ') })}${tail}`);
});

onPrefs(render);
globalThis.shopHelperI18n?.ready?.then(() => render(prefs()));
globalThis.shopHelperI18n?.onChange?.(() => render(prefs()));
render(prefs());
