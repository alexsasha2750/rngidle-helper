// Checks that this extension still fits the live game. Run it after the game updates:
//   npm install --no-save puppeteer-core && node tools/check-game.mjs
// (set CHROME=/path/to/chrome if Chrome is not at /usr/local/bin/google-chrome)
//
// It opens the public, logged-out game page in Chrome and runs the same lookups the extension makes:
// finds the entry bundle and the number-analysis chunk (their file names carry a hash that changes
// on every rebuild), the rarity function, and compares shop-helper/catalog.json with the game's own
// item prices. Read-only: nothing is bought and no account is used.
import fs from 'node:fs';

let puppeteer;
try { puppeteer = (await import('puppeteer-core')).default; } catch {
  console.error('Install puppeteer-core first:  npm install --no-save puppeteer-core');
  process.exit(2);
}

const catalog = JSON.parse(fs.readFileSync(new URL('../shop-helper/catalog.json', import.meta.url), 'utf8'));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/usr/local/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
let failed = 0;
const line = (ok, text) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`); };

try {
  const page = await browser.newPage();
  await page.goto('https://rngidle.fun/', { waitUntil: 'networkidle2', timeout: 60000 });
  await new Promise(resolve => setTimeout(resolve, 3000));

  const found = await page.evaluate(async expected => {
    const out = {};
    const entryUrl = [...document.scripts].map(script => script.src).find(src => /\/assets\/index-[\w-]+\.js(?:\?|$)/.test(src));
    out.entry = entryUrl?.split('/').pop() ?? null;
    if (!entryUrl) return out;
    const entry = await import(entryUrl);
    out.chunk = (await (await fetch(entryUrl)).text()).match(/analyse-number-[\w-]{8}\.js/)?.[0] ?? null;
    if (out.chunk) {
      const { analyseNumber } = await import(new URL(out.chunk, entryUrl).href);
      const sample = analyseNumber('404');
      out.sample = { ep: sample?.ep, badges: sample?.views?.length };
    }
    for (const name of Object.keys(entry)) {
      try {
        const candidate = entry[name];
        if (typeof candidate !== 'function') continue;
        const text = Function.prototype.toString.call(candidate);
        if (candidate.length === 2 && text.length <= 600 && text.includes('"trashest"') && text.includes('"trash"') && candidate(5, '404') === 'error' && candidate(5, '666') === 'devilish') { out.rarity = candidate(103411354, '404'); break; }
      } catch { /* skip */ }
    }
    const live = new Map();
    for (const name of Object.keys(entry)) {
      let list; try { list = entry[name]; } catch { continue; }
      if (Array.isArray(list)) for (const item of list) if (item && typeof item.id === 'string' && typeof item.price === 'number' && !live.has(item.id)) live.set(item.id, item);
    }
    out.items = live.size;
    out.changed = expected.filter(want => { const have = live.get(want.id); return !have || have.price !== want.price || have.name !== want.name; }).map(want => want.id);
    return out;
  }, catalog.map(({ id, name, price }) => ({ id, name, price })));

  line(!!found.entry, `entry bundle found from the page (${found.entry ?? 'not found'})`);
  line(!!found.chunk, `number-analysis chunk named in it (${found.chunk ?? 'not found'})`);
  line(Number.isFinite(found.sample?.ep), `analyseNumber('404') works (ep ${found.sample?.ep}, ${found.sample?.badges} badges)`);
  line(typeof found.rarity === 'string', `number-card rarity function found and confirmed (404 with 103M EP -> ${found.rarity})`);
  line(found.items > 0, `game item definitions found (${found.items})`);
  line(found.changed?.length === 0, found.changed?.length ? `catalog.json differs from the game for: ${found.changed.join(', ')}` : `all ${catalog.length} catalog.json prices and names match the game`);

  for (const path of ['/api/identity', '/api/shop', '/api/black-market', '/api/glitch']) {
    const response = await fetch(`https://rngidle.fun${path}`);
    const body = await response.json().catch(() => null);
    line(response.ok && body && typeof body === 'object', `${path} answers (${response.status})`);
  }
} finally {
  await browser.close();
}
console.log(failed ? `\n${failed} check(s) failed: update the extension before using auto-buy.` : '\nThe extension fits the live game.');
process.exit(failed ? 1 : 0);
