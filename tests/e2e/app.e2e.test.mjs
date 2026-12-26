// Testy ovládání appky v prohlížeči (Playwright) nad uloženými stránkami chess-results
// (tests/fixtures, bez sítě): záložky turnajů s vlastním profilem, naposledy otevřené turnaje,
// značka „vytištěno“ a název PDF, klávesové zkratky, export a import profilů.
// Spuštění: npm run test:e2e

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixture = (n) => fs.readFileSync(path.join(root, 'tests/fixtures', `${n}.html`), 'utf8');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
const SWISS = ['swiss-main', 'swiss-pairings-r7', 'swiss-ranking-r6', 'swiss-pairings-r6'];
const RR = ['rr-main', 'rr-pairings-r1', 'rr-crosstable'];

let server;
let browser;
let base;

before(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const f = path.join(root, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname));
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function newApp() {
  const context = await browser.newContext({ viewport: { width: 1400, height: 950 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  const requested = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => requested.push(new URL(r.url()).pathname));
  await page.route('**/*', (route) => (route.request().url().startsWith(base) ? route.continue() : route.abort()));
  await page.goto(base);
  await page.waitForFunction(() => window.chessPrint);
  return { page, errors, requested, context };
}

/** Vloží uložené stránky a otevře turnaj jako uživatel (přidá se i do naposledy otevřených). */
async function open(page, names) {
  return page.evaluate(async (htmls) => {
    const cp = window.chessPrint;
    let t = null;
    for (const html of htmls) t = cp.source.addManualHtml(html).tnr || t;
    await cp.loadTournament({ tnr: t });
    return t;
  }, names.map(fixture));
}

/** Provede akci a počká na nové vysázení náhledu. */
async function rendered(page, action) {
  const before = await page.evaluate(() => window.chessPrint.renders);
  await action();
  await page.waitForFunction((b) => window.chessPrint.renders > b, before, { timeout: 15000 });
}

test('záložky turnajů si pamatují výstup, kolo a profil; naposledy otevřené', async () => {
  const { page, errors, context } = await newApp();
  const swiss = await open(page, SWISS);
  await rendered(page, () => page.locator('.tpl', { hasText: /^Pořadí\d*$/ }).first().click());
  const rr = await open(page, RR);
  assert.notEqual(swiss, rr);
  assert.equal(await page.locator('#tabs .tab').count(), 2);
  // Druhý turnaj: křížová tabulka a jiný profil
  await rendered(page, () => page.locator('.tpl', { hasText: 'Křížová tabulka' }).click());
  const profiles = await page.locator('#profile-select option').evaluateAll((o) => o.map((x) => x.value));
  await rendered(page, () => page.selectOption('#profile-select', profiles[1]));

  // Přepnutí kliknutím na záložku
  await rendered(page, () => page.locator('#tabs .tab-main').nth(0).click());
  let s = await page.evaluate(() => ({ tnr: window.chessPrint.session.tnr, tpl: window.chessPrint.session.templateId }));
  assert.deepEqual(s, { tnr: swiss, tpl: 'ranking' });
  assert.equal(await page.inputValue('#profile-select'), profiles[0]);
  await rendered(page, () => page.locator('#tabs .tab:not(.active) .tab-main').click());
  s = await page.evaluate(() => ({ tnr: window.chessPrint.session.tnr, tpl: window.chessPrint.session.templateId }));
  assert.deepEqual(s, { tnr: rr, tpl: 'crosstable' });
  assert.equal(await page.inputValue('#profile-select'), profiles[1]);
  assert.match(await page.locator('#tabs .tab.active .tab-prof').innerText(), /\S/);

  // Naposledy otevřené: oba turnaje, označené jako otevřené (sbalené, když je turnaj načtený)
  await page.locator('#recent summary').click();
  assert.equal(await page.locator('#recent .recent-list li').count(), 2);
  assert.equal(await page.locator('#recent .recent-list li.open').count(), 2);

  // Zavření záložky → zůstane jeden turnaj; v naposledy otevřených už není „otevřený“
  await rendered(page, () => page.locator('#tabs .tab.active .tab-close').click());
  assert.equal(await page.locator('#tabs .tab').count(), 1);
  assert.equal(await page.evaluate(() => window.chessPrint.session.tnr), swiss);
  await page.locator('#recent summary').click();
  assert.equal(await page.locator('#recent .recent-list li.open').count(), 1);
  // Znovu otevření ze seznamu (nová záložka převezme právě zvolený výstup – pořadí; to v uložených
  // stránkách turnaje každý s každým není, takže náhled skončí hláškou o chybějících datech)
  await page.locator('#recent .recent-list li:not(.open) .recent-main').click();
  await page.waitForFunction((t) => window.chessPrint.session.tnr === t && !window.chessPrint.session.busy, rr);
  assert.equal(await page.locator('#tabs .tab').count(), 2);
  assert.equal(await page.evaluate(() => window.chessPrint.session.tnr), rr);

  // Nová prázdná záložka (+): seznam naposledy otevřených je rozbalený
  await page.locator('#tabs .tab-new').click();
  assert.equal(await page.locator('#recent .recent-head').textContent(), 'Naposledy otevřené');
  assert.equal(await page.locator('#recent .recent-list li').count(), 2);
  assert.deepEqual(errors, []);
  await context.close();
});

test('značka „vytištěno“, změna dat po tisku a název PDF', async () => {
  const { page, errors, context } = await newApp();
  await open(page, SWISS);
  await rendered(page, () => page.locator('.tpl', { hasText: /^Pořadí\d*$/ }).first().click());
  assert.equal(await page.locator('#print-mark').isHidden(), true);

  const title = await page.evaluate(() => {
    window.dispatchEvent(new Event('beforeprint'));
    const t = document.title;
    window.dispatchEvent(new Event('afterprint'));
    return t;
  });
  assert.match(title, / – Pořadí po 6\. kole$/);
  assert.equal(await page.title(), 'Šachový tisk');
  assert.match(await page.locator('#print-mark').innerText(), /Vytištěno dnes/);
  assert.equal(await page.locator('.tpl[aria-pressed="true"] .tpl-printed').innerText(), '✓');
  // jiný výstup netištěný
  assert.equal(await page.locator('.tpl[aria-pressed="false"] .tpl-printed').count(), 0);

  // Na chess-results se změní výsledek → „od tisku se data změnila“
  await rendered(page, () => page.evaluate((html) => {
    window.chessPrint.source.addManualHtml(html.replace('>5,5<', '>6,5<'));
    window.chessPrint.refreshPreview();
  }, fixture('swiss-ranking-r6')));
  assert.match(await page.locator('#print-mark').innerText(), /se data změnila/);
  assert.equal(await page.locator('.tpl.printed-changed').count(), 1);

  // Kliknutím se značka zruší
  await page.locator('#print-mark').click();
  assert.equal(await page.locator('#print-mark').isHidden(), true);
  assert.equal(await page.locator('.tpl-printed').count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test('klávesové zkratky a kontrola ručně vybraného kola', async () => {
  const { page, errors, context } = await newApp();
  await open(page, SWISS);
  await rendered(page, () => page.keyboard.press('1'));
  assert.equal(await page.evaluate(() => window.chessPrint.session.templateId), 'startlist');
  const pairIdx = await page.locator('.tpl').evaluateAll((b) => b.findIndex((x) => /Los kola/.test(x.textContent)) + 1);
  await rendered(page, () => page.keyboard.press(String(pairIdx)));
  assert.equal(await page.evaluate(() => window.chessPrint.session.templateId), 'pairings');
  await rendered(page, () => page.keyboard.press('ArrowLeft'));
  assert.equal(await page.evaluate(() => window.chessPrint.session.round), 6);
  assert.match(await page.locator('#warnings').innerText(), /Tisknete los 6\. kola – nejnovější zveřejněný je los 7\. kola/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('nastavení se načte až při otevření; export a import profilů', async () => {
  const { page, errors, requested, context } = await newApp();
  await open(page, SWISS);
  assert.ok(!requested.some((r) => /ui\/settings\.js|qrcode/.test(r)), 'nastavení a QR se nemají načítat při startu');
  await page.click('#btn-settings');
  await page.locator('#side-settings').getByRole('tab', { name: 'Profily' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '⬇ Exportovat všechny profily' }).click(),
  ]);
  const file = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
  assert.equal(file.kind, 'profiles');
  assert.ok(file.profiles.length >= 3);
  // „Jiný počítač“: upravený profil s novým názvem se při importu přidá
  const p = { ...file.profiles[0], id: 'novy-profil', name: 'Krajský přebor' };
  page.once('dialog', (d) => d.accept());
  await page.locator('#side-settings input[type=file][accept^=".json"]').first().setInputFiles({
    name: 'profily.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...file, profiles: [p] })),
  });
  await page.waitForFunction(() => [...document.querySelectorAll('#profile-select option')].some((o) => o.textContent === 'Krajský přebor'));
  assert.match(await page.locator('#side-settings .transfer-msg').innerText(), /Přidáno: Krajský přebor/);

  // QR kód zapnutý v Záhlaví → načte se knihovna a QR je v náhledu
  await page.locator('#side-settings').getByRole('tab', { name: /Záhlaví/ }).click();
  await rendered(page, () => page.locator('#side-settings label', { hasText: 'QR kód s odkazem na turnaj' }).locator('select').selectOption('on'));
  await page.waitForSelector('#pages .hd-qr svg');
  assert.ok(requested.some((r) => /vendor\/qrcode\.mjs/.test(r)));
  assert.deepEqual(errors, []);
  await context.close();
});

test('nová verze se načte i u modulů načítaných podle potřeby (nastavení)', async () => {
  // Server jako GitHub Pages: mezipaměť 10 minut a ETag; nastavení pak „vyjde v nové verzi“
  let version = 1;
  const marker = () => `\n// verze ${version}\n`;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const f = path.join(root, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname));
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    let body = fs.readFileSync(f);
    const isSettings = u.pathname.endsWith('/js/ui/settings.js');
    if (isSettings) body = Buffer.concat([body, Buffer.from(marker())]);
    const etag = `"${isSettings ? `s${version}` : 'v1'}-${body.length}"`;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, { etag, 'cache-control': 'max-age=600' }); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', etag, 'cache-control': 'max-age=600' });
    res.end(body);
  });
  await new Promise((r) => srv.listen(0, r));
  const url = `http://127.0.0.1:${srv.address().port}/`;
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForFunction(() => window.chessPrint);
    await page.click('#btn-settings'); // nastavení verze 1 je teď v mezipaměti prohlížeče
    await page.waitForSelector('#side-settings .tabs');
    await page.waitForTimeout(1200); // kontrola nové verze po startu proběhne a nic nenajde
    version = 2;
    // Uživatel appku znovu otevře – kontrola najde novější nastavení a stránku jednou obnoví
    await page.goto(url);
    await page.waitForEvent('framenavigated', { timeout: 8000 }).catch(() => null);
    await page.waitForFunction(() => window.chessPrint);
    const text = await page.evaluate(async (u) => (await fetch(new URL('js/ui/settings.js', u), { cache: 'force-cache' })).text(), url);
    assert.match(text, /verze 2/, 'prohlížeč by při otevření nastavení použil starou verzi z mezipaměti');
  } finally {
    await context.close();
    srv.closeAllConnections();
    srv.close();
  }
});

test('knihovna obrázků: nahrání na jednom místě, výběr loga, 10 sponzorů, vodoznak; staré PNG se zmenší', async () => {
  const { page, errors, context } = await newApp();
  await open(page, SWISS);
  // Obrázky jako soubory (PNG s barevným přechodem – takové bývají velké)
  const pngs = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 12; i++) {
      const c = document.createElement('canvas');
      c.width = 1200; c.height = 600;
      const x = c.getContext('2d');
      const g = x.createLinearGradient(0, 0, 1200, 600);
      g.addColorStop(0, `hsl(${i * 30},80%,50%)`); g.addColorStop(1, '#fff');
      x.fillStyle = g; x.fillRect(0, 0, 1200, 600);
      x.fillStyle = '#000'; x.font = 'bold 200px sans-serif'; x.fillText(`Logo ${i}`, 40, 380);
      out.push(c.toDataURL('image/png'));
    }
    return out;
  });
  // Starší verze appky uložila velké PNG do knihovny (převod z profilu)
  await page.evaluate((png) => {
    window.chessPrint.store.update((s) => { s.images.push({ id: 'stare-logo', name: 'Staré logo', src: png }); });
  }, pngs[11]);
  const oldLen = pngs[11].length;
  const panel = page.locator('#side-settings');
  await page.click('#btn-settings');
  await panel.getByRole('tab', { name: 'Obrázky' }).click();
  await page.waitForFunction((n) => window.chessPrint.store.state.images[0].src.length < n * 0.5, oldLen, { timeout: 10000 });

  // 1) Jedno místo pro nahrání: 11 obrázků najednou
  await panel.locator('input[type=file]').first().setInputFiles(pngs.slice(0, 11).map((u, i) => ({ name: `logo-${i}.png`, mimeType: 'image/png', buffer: Buffer.from(u.split(',')[1], 'base64') })));
  await page.waitForFunction(() => window.chessPrint.store.state.images.length === 12, null, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll('#side-settings .img-row').length === 12);
  const lib = await page.evaluate(() => {
    const st = window.chessPrint.store;
    st.flush();
    return {
      webp: st.state.images.slice(1).every((x) => x.src.startsWith('data:image/webp')),
      names: st.state.images.slice(1, 3).map((x) => x.name),
      kb: Math.round(st.imageBytes() / 1024),
      saveError: !!st.lastSaveError,
    };
  });
  assert.deepEqual({ ...lib, kb: lib.kb < 600 }, { webp: true, names: ['logo-0', 'logo-1'], kb: true, saveError: false }, `${lib.kb} kB`);
  assert.match(await panel.innerText(), /Zatím nepoužito/);

  // 2) Logo do záhlaví výběrem z knihovny
  await panel.getByRole('tab', { name: /Záhlaví/ }).click();
  await panel.getByRole('button', { name: '+ Přidat logo z obrázků' }).click();
  await panel.locator('.img-pick', { hasText: 'logo-0' }).click();
  await panel.getByRole('button', { name: 'Hotovo' }).click();
  // 3) 10 sponzorů výběrem
  await panel.getByRole('button', { name: '+ Přidat loga sponzorů z obrázků' }).click();
  for (let i = 1; i <= 10; i++) await panel.locator('.img-pick', { hasText: `logo-${i}` }).first().click();
  // druhé kliknutí odebere, třetí zase přidá (na konec)
  await panel.locator('.img-pick', { hasText: 'logo-1' }).first().click();
  assert.equal(await page.evaluate(() => window.chessPrint.store.profile.footer.sponsors.length), 9);
  await panel.locator('.img-pick', { hasText: 'logo-1' }).first().click();
  await panel.getByRole('button', { name: 'Hotovo' }).click();
  const prof = await page.evaluate(() => {
    const p = window.chessPrint.store.profile;
    return { logos: p.header.logos.length, sponsors: p.footer.sponsors.length, gray: [...p.header.logos, ...p.footer.sponsors].every((x) => x.gray === true && x.img && !x.src) };
  });
  assert.deepEqual(prof, { logos: 1, sponsors: 10, gray: true });
  const rows = panel.locator('.img-list').nth(1).locator('.img-row');
  assert.equal(await rows.count(), 10);
  assert.ok(await rows.locator('.logo-prev').evaluateAll((im) => im.every((x) => x.style.filter === 'grayscale(1)' && x.src.startsWith('data:image/webp'))));
  await rows.first().getByLabel('černobíle').uncheck();
  assert.equal(await page.evaluate(() => window.chessPrint.store.profile.footer.sponsors[0].gray), false);

  // 4) Vodoznak výběrem z knihovny
  await panel.getByRole('tab', { name: 'Stránka' }).click();
  await panel.getByRole('button', { name: '+ Vybrat obrázek vodoznaku' }).click();
  await panel.locator('.img-pick', { hasText: 'Staré logo' }).click();
  assert.equal(await page.evaluate(() => window.chessPrint.store.profile.page.watermark.img), 'stare-logo');

  // Náhled: logo, sponzoři i vodoznak se vysází z knihovny
  await page.evaluate(() => window.chessPrint.store.update((s) => { s.profiles.find((p) => p.id === s.activeProfileId).footer.enabled = true; }));
  await rendered(page, () => page.evaluate(() => window.chessPrint.refreshPreview()));
  const pv = await page.evaluate(() => ({
    logo: document.querySelectorAll('#pages .page:first-child .hd-logo img').length,
    sponsors: document.querySelectorAll('#pages .page:first-child .ft-logo').length,
    wm: !!document.querySelector('#pages .page .pg-wm img'),
  }));
  assert.deepEqual(pv, { logo: 1, sponsors: 10, wm: true });

  // Knihovna ukazuje, kde se obrázek používá; smazání ho odebere i z profilu
  await panel.getByRole('tab', { name: 'Obrázky' }).click();
  const idx = await panel.locator('.img-row .img-name').evaluateAll((els) => els.findIndex((e) => e.value === 'logo-0'));
  const row = panel.locator('.img-row').nth(idx);
  assert.match(await row.innerText(), /Použito: .*logo 1 v záhlaví/);
  page.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'Smazat' }).click();
  assert.equal(await page.evaluate(() => window.chessPrint.store.profile.header.logos.length), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test('možnosti výstupu i v Nastavení → Výstup (mezera mezi zápasy rozpisu šachovnic)', async () => {
  const { page, errors, context } = await newApp();
  await open(page, ['team-main', 'team-boards-r3', 'team-pairings-r3', 'team-players', 'team-teams']);
  await rendered(page, () => page.evaluate(() => { window.chessPrint.session.round = 3; window.chessPrint.selectTemplate('team-boards'); }));
  const gapPx = () => page.evaluate(() => {
    const heads = [...document.querySelectorAll('#pages .page:first-child .blk')].filter((b) => /Zápas 2/.test(b.textContent) && b.style.marginTop);
    return heads.length ? parseFloat(getComputedStyle(heads[0]).marginTop) : null;
  });
  const before = await gapPx();
  await page.click('#btn-settings');
  const panel = page.locator('#side-settings');
  await panel.getByRole('tab', { name: 'Výstup', exact: true }).click();
  assert.match(await panel.innerText(), /Možnosti výstupu/);
  const input = panel.locator('label', { hasText: 'Mezera mezi zápasy (mm)' }).locator('input');
  assert.equal(await input.inputValue(), '12');
  await rendered(page, () => input.fill('4'));
  assert.equal(await page.evaluate(() => window.chessPrint.store.profile.templates['team-boards'].options.matchGap), 4);
  const after = await gapPx();
  assert.ok(before > 0 && after > 0 && after < before / 2, `mezera ${before} → ${after} px`);
  // Po zavření nastavení je stejná hodnota i vlevo v Možnostech
  await page.click('#btn-settings');
  assert.equal(await page.locator('#options label', { hasText: 'Mezera mezi zápasy (mm)' }).locator('input').inputValue(), '4');
  assert.deepEqual(errors, []);
  await context.close();
});

test('chybová hláška bez textu „null“', async () => {
  const { page, context } = await newApp();
  // turnaj bez stránky losu: náhled losu skončí chybou stahování (síť je v testu zakázaná)
  await page.evaluate(async (html) => { const cp = window.chessPrint; const t = cp.source.addManualHtml(html).tnr; await cp.loadTournament({ tnr: t }); cp.selectTemplate('pairings'); }, fixture('swiss-main'));
  await page.waitForSelector('#warnings.error');
  assert.doesNotMatch(await page.locator('#warnings').innerText(), /null/);
  await context.close();
});

test('nadpis jen pro jeden turnaj: ostatní turnaje se stejným profilem se nezmění', async () => {
  const { page, errors, context } = await newApp();
  const swiss = await open(page, SWISS);
  await open(page, RR);
  const rrTitle = await page.evaluate(() => window.chessPrint.session.rootInfo.title);
  // zpět na švýcar a napsat dvouřádkový nadpis (náhled se mezitím překresluje – psaní se nesmí přerušit)
  await rendered(page, () => page.locator('#tabs .tab-main').nth(0).click());
  assert.equal(await page.evaluate(() => window.chessPrint.session.tnr), swiss);
  await page.locator('#tournament-heading summary').click();
  const ta = page.locator('#tournament-heading textarea').first();
  await ta.click();
  await page.keyboard.type('Šachový festival 2026');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Vršovický open', { delay: 60 });
  assert.equal(await ta.inputValue(), 'Šachový festival 2026\nVršovický open');
  await page.waitForFunction(() => document.querySelectorAll('#pages .page:first-child .hd-title-line')[1]?.textContent === 'Vršovický open', null, { timeout: 10000 });
  assert.deepEqual(await page.locator('#pages .page:first-child .hd-title-line').allInnerTexts(), ['Šachový festival 2026', 'Vršovický open']);
  assert.match(await page.locator('#tournament-heading summary').innerText(), /vlastní/);
  // druhý turnaj (stejný profil): nadpis z profilu = název z chess-results
  await rendered(page, () => page.locator('#tabs .tab-main').nth(1).click());
  assert.equal(await page.locator('#pages .page:first-child .hd-title').innerText(), rrTitle);
  assert.equal(await page.locator('#tournament-heading textarea').first().inputValue(), '');
  // zpět: vlastní nadpis zůstal
  await rendered(page, () => page.locator('#tabs .tab-main').nth(0).click());
  assert.equal(await page.locator('#tournament-heading textarea').first().inputValue(), 'Šachový festival 2026\nVršovický open');
  assert.equal(await page.locator('#pages .page:first-child .hd-title-line').count(), 2);
  assert.deepEqual(errors, []);
  await context.close();
});

test('O aplikaci: návod, novinky s tečkou „nové“, klávesa ?', async () => {
  const { page, errors, context } = await newApp();
  // první spuštění: tečka u tlačítka, okno otevře návod
  assert.equal(await page.locator('#btn-about .about-dot').isVisible(), true);
  await page.click('#btn-about');
  const dlg = page.locator('#dlg-about');
  await dlg.locator('.about-guide').waitFor();
  assert.match(await dlg.innerText(), /1\. Otevření turnaje/);
  assert.equal(await page.locator('#btn-about .about-dot').isVisible(), false);
  await dlg.getByRole('tab', { name: 'Novinky' }).click();
  assert.match(await dlg.innerText(), /O aplikaci/);
  assert.equal(await dlg.locator('.about-new').count(), 0); // vše už viděno
  await dlg.getByRole('button', { name: 'Zavřít' }).click();
  assert.equal(await dlg.evaluate((d) => d.open), false);
  // starší přečtená verze → tečka a okno rovnou na Novinkách s označením nových
  await page.evaluate(() => { window.chessPrint.store.update((s) => { s.ui.seenChangelog = '2026-11-22'; }); window.chessPrint.store.flush(); });
  await page.reload();
  await page.waitForFunction(() => window.chessPrint);
  assert.equal(await page.locator('#btn-about .about-dot').isVisible(), true);
  await page.click('#btn-about');
  await dlg.locator('.about-news').waitFor();
  assert.ok(await dlg.locator('.about-sec.is-new').count() >= 3);
  await dlg.getByRole('button', { name: 'Zavřít' }).click();
  // klávesa ? otevře návod
  await page.keyboard.press('?');
  await dlg.locator('.about-guide').waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('rozpis šachovnic: sestava ze soupisky jen podle aktuální soupisky (stará se stáhne znovu)', async () => {
  const context = await browser.newContext({ viewport: { width: 1400, height: 950 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base);
  await page.waitForFunction(() => window.chessPrint);
  // Soupiska „v1“: družstvo ŠK Ostrava-Jih má jen 8 hráčů (= počet šachovnic), „v2“: přibyl 9. hráč
  const TEAM = 'ŠK Ostrava-Jih';
  const players = fixture('team-players');
  const v1 = await page.evaluate(({ html, team }) => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    let n = 0;
    for (const tr of [...doc.querySelectorAll('table.CRs1 tr')]) {
      if (![...tr.cells].some((c) => c.textContent.trim() === team)) continue;
      n += 1;
      if (n > 8) tr.remove();
    }
    return `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
  }, { html: players, team: TEAM });
  let roster = v1;
  const pages = { '': fixture('team-main'), 2: fixture('team-pairings-r3'), 3: fixture('team-boards-r4'), 32: fixture('team-teams'), 16: null };
  await page.route('**/proxy?**', (route) => {
    const target = new URL(new URL(route.request().url()).searchParams.get('url'));
    const art = target.searchParams.get('art') || '';
    const body = art === '16' ? roster : pages[art];
    route.fulfill(body ? { status: 200, contentType: 'text/html; charset=utf-8', body } : { status: 404, body: 'nenalezeno' });
  });
  await page.evaluate((p) => window.chessPrint.store.update((s) => { s.proxyUrl = p; }), `${base}proxy`);
  await page.evaluate(async () => {
    const cp = window.chessPrint;
    await cp.loadTournament({ tnr: 1464724 });
    cp.session.round = 4;
  });
  await rendered(page, () => page.evaluate(() => window.chessPrint.selectTemplate('team-boards')));
  assert.match(await page.locator('#warnings').innerText(), new RegExp(`doplněny podle soupisek z chess-results \\(staženo [^)]+\\) u družstev, která mají přesně tolik hráčů jako šachovnic: ${TEAM}`));
  // Soupiska se změnila (přibyl hráč) a uložená je starší než 10 minut → stáhne se znovu, sestava zůstane prázdná
  roster = players;
  await rendered(page, () => page.evaluate(() => {
    const cp = window.chessPrint;
    cp.source.peek(cp.session.tnr, 'teamPlayers').fetchedAt = new Date(Date.now() - 11 * 60000).toISOString();
    cp.refreshPreview();
  }));
  const w = await page.locator('#warnings').innerText();
  assert.doesNotMatch(w, new RegExp(TEAM));
  assert.match(w, /šachovnice zůstanou prázdné k ručnímu vyplnění/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('los zápasů družstev: volba „body před kolem“ doplní body z pořadí po předchozím kole', async () => {
  const { page, errors, context } = await newApp();
  const pages = { '': fixture('team-main'), 2: fixture('team-pairings-r3'), 3: fixture('team-boards-r3'), 32: fixture('team-teams'), 46: fixture('team-table') };
  const asked = [];
  await page.route('**/proxy?**', (route) => {
    const target = new URL(new URL(route.request().url()).searchParams.get('url'));
    const art = target.searchParams.get('art') || '';
    asked.push(`${art}/${target.searchParams.get('rd') || ''}`);
    const body = pages[art];
    route.fulfill(body ? { status: 200, contentType: 'text/html; charset=utf-8', body } : { status: 404, body: 'nenalezeno' });
  });
  await page.evaluate((p) => window.chessPrint.store.update((s) => { s.proxyUrl = p; }), `${base}proxy`);
  await page.evaluate(async () => {
    const cp = window.chessPrint;
    await cp.loadTournament({ tnr: 1464724 });
    cp.session.round = 3;
  });
  await rendered(page, () => page.evaluate(() => window.chessPrint.selectTemplate('team-matches')));
  assert.equal(await page.locator('#pages .page:first-child thead th', { hasText: /^Body$/ }).count(), 0);
  assert.ok(!asked.includes('46/2'));
  await rendered(page, () => page.getByLabel(/Zobrazit body družstev před kolem/).check());
  assert.equal(await page.locator('#pages .page:first-child thead th', { hasText: /^Body$/ }).count(), 2);
  assert.ok(asked.includes('46/2'), asked.join(' '));
  const cells = await page.locator('#pages .page:first-child tbody tr:first-child td').allInnerTexts();
  assert.ok(cells.filter((c) => /^\d+(½)?$/.test(c.trim())).length >= 4, cells.join(' | '));
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  assert.deepEqual(errors, []);
  await context.close();
});

/** Appka s podvrženou proxy: pages = art → stránka z tests/fixtures; net.delay / net.fail řídí síť podle art. */
async function proxiedApp(pages) {
  const app = await newApp();
  const net = { delay: () => 0, fail: () => false };
  await app.page.route('**/proxy?**', async (route) => {
    const art = new URL(new URL(route.request().url()).searchParams.get('url')).searchParams.get('art') || '';
    await new Promise((r) => setTimeout(r, net.delay(art)));
    if (net.fail(art) || !pages[art]) await route.abort();
    else await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fixture(pages[art]) });
  });
  await app.page.evaluate((p) => window.chessPrint.store.update((s) => { s.proxyUrl = p; }), `${base}proxy`);
  const idle = () => app.page.waitForFunction(() => !window.chessPrint.session.busy && !document.querySelector('#status.loading'));
  const refresh = async () => { await app.page.click('#btn-refresh'); await idle(); };
  return { ...app, net, idle, refresh };
}

test('výpadek sítě při „Aktualizovat data“: stažená data zůstanou, cizí výstup nejde vytisknout', async () => {
  const { page, errors, context, net, idle, refresh } = await proxiedApp({ '': 'swiss-main', 1: 'swiss-ranking-r6', 2: 'swiss-pairings-r7' });
  await page.evaluate(() => window.chessPrint.loadTournament('1495793'));
  await rendered(page, () => page.evaluate(() => window.chessPrint.selectTemplate('ranking')));
  await refresh();
  const saved = () => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('chessPrint.lastData.v1:1495793')).data).sort());
  const before = await saved();
  assert.ok(before.includes('1495793|ranking|6'), before.join(' '));
  // Stáhne se jen hlavní stránka / nestáhne se nic
  for (const fail of [(art) => art !== '', () => true]) {
    net.fail = fail;
    await refresh();
    assert.match(await page.locator('#status').innerText(), /zobrazena jsou dříve stažená data/);
    assert.match(await page.locator('#warnings').innerText(), /Proxy neodpovídá/);
    assert.match(await page.locator('#pages').innerText(), /Pořadí po 6\. kole/);
    assert.equal(await page.locator('#btn-print').isDisabled(), false);
    assert.deepEqual(await saved(), before);
  }
  // Po obnovení stránky bez sítě jde pořád tisknout
  await page.evaluate(() => window.chessPrint.store.flush());
  await page.reload();
  await page.waitForFunction(() => window.chessPrint?.renders > 0);
  assert.match(await page.locator('#pages').innerText(), /Pořadí po 6\. kole/);
  assert.equal(await page.locator('#btn-print').isDisabled(), false);
  // Výstup, jehož data nejsou: předchozí stránky v náhledu nezůstanou
  await page.evaluate(() => { const cp = window.chessPrint; cp.session.round = 3; return cp.refreshPreview(); });
  await idle();
  assert.equal(await page.locator('#pages .page').count(), 0);
  assert.equal(await page.locator('#btn-print').isDisabled(), true);
  assert.deepEqual(errors, []);
  await context.close();
});

test('během stahování nejde vytisknout předchozí výstup', async () => {
  const { page, errors, context, net, idle } = await proxiedApp({ '': 'swiss-main', 1: 'swiss-ranking-r6', 2: 'swiss-pairings-r7' });
  await page.evaluate(() => window.chessPrint.loadTournament('1495793'));
  await rendered(page, () => page.evaluate(() => window.chessPrint.selectTemplate('startlist')));
  const locked = () => page.locator('#btn-print').isDisabled();
  assert.equal(await locked(), false);
  net.delay = () => 700;
  await page.evaluate(() => window.chessPrint.selectTemplate('ranking'));
  assert.equal(await locked(), true);
  // Ctrl+P: místo předchozích stránek se vytiskne jen upozornění
  await page.emulateMedia({ media: 'print' });
  const printed = () => page.evaluate(() => [...document.querySelectorAll('#pages .page')].filter((p) => p.getClientRects().length).length);
  const note = () => page.evaluate(() => getComputedStyle(document.querySelector('#pages'), '::before').content);
  assert.equal(await printed(), 0);
  assert.match(await note(), /nevytiskla/);
  await idle();
  assert.ok(await printed() > 0);
  assert.equal(await note(), 'none');
  await page.emulateMedia({ media: null });
  assert.match(await page.locator('#pages').innerText(), /Pořadí po 6\. kole/);
  assert.equal(await locked(), false);
  assert.deepEqual(errors, []);
  await context.close();
});

test('značka „vytištěno“ nezávisí na pořadí, v jakém se stránky stáhnou', async () => {
  const { page, errors, context, net, refresh } = await proxiedApp({ '': 'team-main', 2: 'team-pairings-r3', 3: 'team-boards-r3', 16: 'team-players', 32: 'team-teams' });
  net.delay = (art) => ({ 2: 100, 16: 200 }[art] || 0);
  await page.evaluate(() => window.chessPrint.loadTournament('1464724'));
  await rendered(page, () => page.evaluate(() => window.chessPrint.selectTemplate('team-boards')));
  await page.evaluate(() => { window.dispatchEvent(new Event('beforeprint')); window.dispatchEvent(new Event('afterprint')); });
  assert.match(await page.locator('#print-mark').innerText(), /Vytištěno/);
  net.delay = (art) => ({ 2: 100, 3: 200 }[art] || 0);
  await refresh();
  assert.match(await page.locator('#print-mark').innerText(), /Vytištěno/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('dvě okna: profil vytvořený v jednom zůstane po změně i zavření druhého', async () => {
  const { page: a, errors, context } = await newApp();
  const b = await context.newPage();
  await b.goto(base);
  await b.waitForFunction(() => window.chessPrint);
  await b.evaluate(() => { window.chessPrint.store.addProfile('Nový z okna B'); window.chessPrint.store.flush(); });
  await a.waitForFunction(() => /Nový z okna B/.test(document.querySelector('#profile-select').textContent));
  await a.evaluate(() => { window.chessPrint.store.update((s) => { s.ui.sideWidth = 500; }); });
  await a.close({ runBeforeUnload: true });
  await b.waitForFunction(() => JSON.parse(localStorage.getItem('chessPrint.v1')).ui.sideWidth === 500);
  assert.ok(await b.evaluate(() => JSON.parse(localStorage.getItem('chessPrint.v1')).profiles.some((p) => p.name === 'Nový z okna B')));
  assert.deepEqual(errors, []);
  await context.close();
});

test('souběh: přepnutí výstupu během aktualizace – data se uloží, při výpadku vrátí', async () => {
  const { page, errors, context, net, idle } = await proxiedApp({ '': 'swiss-main', 1: 'swiss-ranking-r6', 2: 'swiss-pairings-r7' });
  await page.evaluate(() => window.chessPrint.loadTournament('1495793'));
  await rendered(page, () => page.evaluate(() => window.chessPrint.selectTemplate('ranking')));
  const saved = () => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('chessPrint.lastData.v1:1495793')).data));
  const memory = () => page.evaluate(() => [...window.chessPrint.source.cache.keys()]);
  // Aktualizace čeká na pořadí, uživatel mezitím přepne na startovní listinu
  const switchDuringRefresh = async () => {
    await page.evaluate(() => window.chessPrint.selectTemplate('ranking'));
    await idle();
    net.delay = (art) => (art === '1' ? 700 : 0);
    const asked = page.waitForRequest((r) => /art%3D1(%26|&|$)/.test(r.url()));
    await page.click('#btn-refresh');
    await asked;
    await page.evaluate(() => window.chessPrint.selectTemplate('startlist'));
    await idle();
  };
  await switchDuringRefresh();
  assert.ok((await saved()).includes('1495793|ranking|6'), (await saved()).join(' '));
  net.fail = (art) => art === '1';
  await switchDuringRefresh();
  assert.ok((await memory()).includes('1495793|ranking|6'), (await memory()).join(' '));
  assert.ok((await saved()).includes('1495793|ranking|6'));
  assert.deepEqual(errors, []);
  await context.close();
});

test('zavření záložky během stahování otevře sousední turnaj, ale nezruší právě otevíraný', async () => {
  const { page, errors, context, net, idle } = await proxiedApp({});
  await page.unroute('**/proxy?**');
  await page.route('**/proxy?**', async (route) => {
    await new Promise((r) => setTimeout(r, net.delay()));
    await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fixture(/1464724/.test(route.request().url()) ? 'team-main' : 'swiss-main') });
  });
  const load = (tnr) => page.evaluate((t) => window.chessPrint.loadTournament(t), tnr);
  const open = () => page.evaluate(() => window.chessPrint.session.tnr);
  await load('1464724');
  await load('1495793');
  await page.evaluate(() => window.chessPrint.selectTemplate('startlist'));
  await idle();
  net.delay = () => 600;
  await page.click('#btn-refresh');
  await page.click('.tab.active .tab-close');
  await idle();
  assert.equal(await open(), 1464724);
  await page.waitForTimeout(700); // opožděná odpověď zavřeného turnaje nic nezmění
  assert.equal(await open(), 1464724);
  assert.equal(await page.locator('.tab').count(), 1);
  assert.ok(await page.locator('#pages .page').count() > 0);
  // Otevírá se nový turnaj a uživatel zavře ten dosavadní → otevře se nový
  await page.evaluate(() => { window.chessPrint.loadTournament('1495794'); });
  await page.click('.tab.active .tab-close');
  await idle();
  assert.equal(await open(), 1495794);
  // Přepíná se na záložku na pozadí a uživatel ji zavře → zůstane ta dosavadní a zavřená se nevrátí
  net.delay = () => 0;
  await load('1464724');
  await idle();
  await page.evaluate(() => { const { source, store } = window.chessPrint; source.invalidate(1495794); localStorage.removeItem('chessPrint.lastData.v1:1495794'); store.flush(); });
  net.delay = () => 500;
  await page.locator('.tab:not(.active) .tab-main').click();
  await page.locator('.tab:not(.active) .tab-close').click();
  await idle();
  await page.waitForTimeout(800);
  assert.equal(await open(), 1464724);
  assert.equal(await page.locator('.tab').count(), 1);
  assert.deepEqual(errors, []);
  await context.close();
});

test('stránka vložená ručně během aktualizace se při výpadku neztratí', async () => {
  const { page, errors, context, net, idle } = await proxiedApp({ '': 'swiss-main', 1: 'swiss-ranking-r6', 2: 'swiss-pairings-r7' });
  await page.evaluate(() => window.chessPrint.loadTournament('1495793'));
  await idle();
  const players = () => page.evaluate(() => window.chessPrint.source.peek(1495793, 'main').data.players.length);
  const before = await players();
  net.delay = () => 900;
  net.fail = () => true;
  await page.click('#btn-refresh');
  await page.click('#btn-manual');
  await page.fill('#manual-text', fixture('swiss-pairings-r6'));
  await page.click('#manual-submit');
  await page.locator('.manual-ok').waitFor({ timeout: 3000 });
  await page.waitForTimeout(1200); // až doběhne nepovedená aktualizace
  await idle();
  assert.ok(await page.evaluate(() => !!window.chessPrint.source.peek(1495793, 'pairings', 6)?.manual));
  assert.equal(await players(), before);
  assert.ok(await page.locator('#pages .page').count() > 0);
  assert.equal(await page.locator('#btn-refresh').isDisabled(), false);
  assert.deepEqual(errors, []);
  await context.close();
});

test('dvě okna: značka „vytištěno“ se hned ukáže i v druhém', async () => {
  const { page: a, errors, context } = await newApp();
  await open(a, SWISS);
  await rendered(a, () => a.evaluate(() => window.chessPrint.selectTemplate('ranking')));
  await a.evaluate(() => window.chessPrint.store.flush());
  const b = await context.newPage();
  await b.goto(base);
  await b.waitForFunction(() => window.chessPrint);
  await open(b, SWISS);
  await rendered(b, () => b.evaluate(() => window.chessPrint.selectTemplate('ranking')));
  assert.equal(await b.locator('#print-mark').isVisible(), false);
  await a.evaluate(() => { window.dispatchEvent(new Event('beforeprint')); window.dispatchEvent(new Event('afterprint')); });
  await b.locator('#print-mark', { hasText: 'Vytištěno' }).waitFor({ timeout: 3000 });
  assert.deepEqual(errors, []);
  await context.close();
});

test('import, který se nevejde do úložiště, nehlásí úspěch (profily i záloha)', async () => {
  const { page, errors, context } = await newApp();
  const dialogs = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); d.accept(); });
  await page.click('#btn-settings');
  const [profiles, backup] = await page.evaluate(() => {
    const { store } = window.chessPrint;
    const out = [store.exportProfiles(), store.exportJson()];
    Storage.prototype.setItem = () => { throw new Error('QuotaExceeded'); };
    return out;
  });
  for (const [tab, msg, text] of [['Profily', '.transfer-msg', profiles], ['Záloha', '.backup-msg', backup]]) {
    dialogs.length = 0;
    await page.locator('#side-settings').getByRole('tab', { name: tab }).click();
    await page.locator('#side-settings input[type=file][accept^=".json"]').first().setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(text) });
    await page.locator(msg, { hasText: 'neuložil' }).waitFor({ timeout: 3000 });
    assert.match(dialogs.at(-1), /úložiště prohlížeče je plné/);
  }
  assert.deepEqual(errors, []);
  await context.close();
});

test('nastavení: pořadí profilů se projeví v horním výběru, obnova zálohy nechá potvrzení', async () => {
  const { page, errors, context } = await newApp();
  const names = () => page.locator('#profile-select option').allInnerTexts();
  const before = await names();
  await page.click('#btn-settings');
  await page.locator('.profile-list [title="Posunout dolů"]').first().click();
  assert.deepEqual(await names(), [before[1], before[0], ...before.slice(2)]);
  await page.getByRole('tab', { name: 'Záloha' }).click();
  const backup = await page.evaluate(() => window.chessPrint.store.exportJson());
  // Po chybě se výběr vyprázdní, aby šel stejný soubor vybrat znovu
  page.once('dialog', (d) => d.accept());
  await page.locator('#side-settings input[type=file]').setInputFiles({ name: 'zaloha.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await page.locator('.backup-msg', { hasText: 'Import se nepovedl' }).waitFor({ timeout: 3000 });
  assert.equal(await page.locator('#side-settings input[type=file]').inputValue(), '');
  page.once('dialog', (d) => d.accept());
  await page.locator('#side-settings input[type=file]').setInputFiles({ name: 'zaloha.json', mimeType: 'application/json', buffer: Buffer.from(backup) });
  await page.locator('.backup-msg', { hasText: 'Nastavení bylo obnoveno ze zálohy.' }).waitFor({ timeout: 3000 });
  await page.waitForTimeout(400); // ani po překreslení náhledu
  assert.match(await page.locator('.backup-msg').innerText(), /obnoveno/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('souběh: ze dvou rychle zvolených turnajů zůstane otevřený ten druhý', async () => {
  const { page, errors, context, idle } = await proxiedApp({});
  await page.unroute('**/proxy?**');
  await page.route('**/proxy?**', async (route) => {
    const slow = /1464724/.test(route.request().url());
    if (slow) await new Promise((r) => setTimeout(r, 600));
    await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fixture(slow ? 'team-main' : 'swiss-main') });
  });
  const state = await page.evaluate(async () => {
    const cp = window.chessPrint;
    const first = cp.loadTournament('1464724');
    const second = cp.loadTournament('1495793');
    await second;
    const busy = cp.session.busy;
    await first;
    return { busy, tnr: cp.session.tnr, tabs: cp.store.state.ui.tabs.map((t) => t.tnr) };
  });
  assert.deepEqual(state, { busy: false, tnr: 1495793, tabs: [1495793] });
  await idle();
  assert.deepEqual(errors, []);
  await context.close();
});
