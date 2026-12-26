import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from 'linkedom';
import { Source, buildUrl, isEmptyEntry, EMPTY_TTL } from '../js/source.js';
import { fixtureHtml } from './helpers.js';

/** Source s podvrženým stahováním: art → fixture, zaznamenává stažené adresy. */
function fakeSource(pages) {
  const src = new Source({ getProxyUrl: () => 'https://proxy.example', domParser: () => new DOMParser() });
  src.requested = [];
  src.fetchHtml = async (url) => {
    src.requested.push(url);
    const art = new URL(url).searchParams.get('art');
    return { html: fixtureHtml(pages[art]), fetchedAt: '2026-11-28T12:00:00Z' };
  };
  return src;
}

test('buildUrl: volitelně jiný art', () => {
  assert.match(buildUrl(1, 'teamRanking', 3), /art=46&rd=3/);
  assert.match(buildUrl(1, 'teamRanking', 3, 0), /art=0&rd=3/);
});

test('tabulka družstev: švýcar družstev (art=46 prázdná) → pořadí z art=0', async () => {
  const src = fakeSource({ 46: 'teamswiss-art46-empty', 0: 'teamswiss-ranking-r3' });
  const entry = await src.get(999002, 'teamRanking', 3);
  assert.equal(entry.data.rows.length, 6);
  assert.equal(entry.data.rows[0].name, 'Šachklub Alfa A');
  assert.equal(entry.data.round, 3);
  assert.equal(entry.data.tiebreaks.length, 3);
  assert.match(entry.url, /art=0&rd=3/);
  assert.equal(src.requested.length, 2);
});

test('tabulka družstev: liga s tabulkou na art=46 – žádné další stahování', async () => {
  const src = fakeSource({ 46: 'team-table', 0: 'teamswiss-ranking-r3' });
  const entry = await src.get(999001, 'teamRanking', null);
  assert.ok(entry.data.rows.length > 0);
  assert.notEqual(entry.data.rows[0].name, 'Šachklub Alfa A');
  assert.equal(src.requested.length, 1);
});

test('tabulka družstev: prázdná i záložní stránka → prázdná tabulka (upozornění v šabloně)', async () => {
  const src = fakeSource({ 46: 'teamswiss-art46-empty', 0: 'teamswiss-art46-empty' });
  const entry = await src.get(999002, 'teamRanking', 3);
  assert.equal(entry.data.rows.length, 0);
});

test('prázdné stránky se neukládají do uložených dat a neobnovují', async () => {
  const src = fakeSource({ 46: 'teamswiss-art46-empty', 0: 'teamswiss-art46-empty', 32: 'teamswiss-teams' });
  await src.get(999002, 'teamRanking', 3);
  await src.get(999002, 'teams');
  const snap = src.snapshot(999002);
  assert.deepEqual(Object.keys(snap), ['999002|teams|']);
  // Starší uložená data (z verze, která prázdné stránky ukládala) se při obnovení vynechají
  const empty = { info: {}, data: { rows: [], tiebreaks: [] }, fetchedAt: '2026-11-28T12:00:00Z', manual: false };
  const src2 = fakeSource({});
  src2.restore({ ...snap, '999002|teamRanking|3': empty });
  assert.equal(src2.peek(999002, 'teamRanking', 3), null);
  assert.ok(src2.peek(999002, 'teams'));
});

test('prázdná stránka v paměti se po 2 minutách stáhne znovu, plná ne', async () => {
  const pages = { 46: 'teamswiss-art46-empty', 0: 'teamswiss-art46-empty' };
  const src = fakeSource(pages);
  await src.get(999002, 'teamRanking', 3);
  assert.equal(src.requested.length, 2);
  await src.get(999002, 'teamRanking', 3); // hned znovu → z paměti
  assert.equal(src.requested.length, 2);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + EMPTY_TTL + 1000;
    pages[0] = 'teamswiss-ranking-r3'; // chess-results mezitím pořadí zveřejnil
    const e = await src.get(999002, 'teamRanking', 3);
    assert.equal(e.data.rows.length, 6);
    assert.equal(src.requested.length, 4);
    Date.now = () => realNow() + 2 * (EMPTY_TTL + 1000);
    await src.get(999002, 'teamRanking', 3); // plná tabulka zůstává v paměti
    assert.equal(src.requested.length, 4);
  } finally {
    Date.now = realNow;
  }
});

test('isEmptyEntry: hlavní stránka a ručně vložené se nepočítají', () => {
  const empty = { data: { rows: [] } };
  assert.equal(isEmptyEntry('1|teamRanking|3', empty), true);
  assert.equal(isEmptyEntry('1|main|', { data: { players: [] } }), false);
  assert.equal(isEmptyEntry('1|teamRanking|3', { ...empty, manual: true }), false);
  assert.equal(isEmptyEntry('1|teamRanking|3', { data: { rows: [{}], tiebreaks: [] } }), false);
});

test('souběh: opožděná odpověď nepřepíše novější stažení ani ručně vloženou stránku', async () => {
  const src = fakeSource({ 32: 'teamswiss-teams' });
  const html = fixtureHtml('teamswiss-teams');
  const waiting = [];
  src.fetchHtml = () => new Promise((resolve) => { waiting.push((fetchedAt) => resolve({ html, fetchedAt })); });
  const at = () => src.peek(999002, 'teams')?.fetchedAt;

  // Starší požadavek doběhne až po „Aktualizovat data“
  const old = src.get(999002, 'teams');
  src.invalidate(999002);
  const fresh = src.get(999002, 'teams', null, { fresh: true });
  assert.equal(src.get(999002, 'teams') instanceof Promise, true); // připojí se k běžícímu…
  assert.equal(waiting.length, 2); // …a nestahuje potřetí
  waiting[1]('nové');
  await fresh;
  waiting[0]('staré');
  await old;
  assert.equal(at(), 'nové');

  // Starší doběhne dřív: nesmí zrušit evidenci novějšího požadavku
  const a = src.get(999002, 'teams', null, { fresh: true });
  const b = src.get(999002, 'teams', null, { fresh: true });
  waiting[2]('starší');
  await a;
  assert.equal(at(), 'nové');
  waiting[3]('nejnovější');
  await b;
  assert.equal(at(), 'nejnovější');

  // Ručně vložená stránka během stahování zůstane
  const c = src.get(999002, 'teams', null, { fresh: true });
  const { tnr } = src.addManualHtml(html.replace(/tnr\d+/g, 'tnr999002'));
  assert.equal(tnr, 999002);
  waiting[4]('ze sítě');
  await c;
  assert.equal(src.peek(999002, 'teams').manual, true);
});

test('po „Aktualizovat data“ obejdou mezipaměť i ostatní výstupy turnaje, po 2 minutách už ne', async () => {
  const src = fakeSource({});
  const asked = [];
  src.fetchHtml = async (url, { fresh }) => { asked.push(fresh); return { html: fixtureHtml('teamswiss-teams'), fetchedAt: 'x' }; };
  const realNow = Date.now;
  try {
    await src.get(999002, 'teams');
    src.invalidate(999002);
    await src.get(999002, 'teams');
    await src.get(1, 'teams'); // jiný turnaj
    src.cache.clear();
    Date.now = () => realNow() + 121000;
    await src.get(999002, 'teams');
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(asked, [false, true, false, false]);
});

test('ručně vložená novější stránka aktualizuje i údaje o turnaji, starší ne; hráči zůstanou', () => {
  const src = fakeSource({});
  const last = () => src.peek(1495793, 'main').info.lastPairedRound;
  const older = fixtureHtml('swiss-pairings-r6').replace(/<a [^>]*art=2&(amp;)?rd=7[^>]*>.*?<\/a>/g, '').replace('15.11.2026 21:02:53', '14.11.2026 21:02:53');
  src.addManualHtml(older);
  assert.equal(last(), 6);
  src.peek(1495793, 'main').data.players = [{ name: 'Novák' }];
  src.addManualHtml(fixtureHtml('swiss-pairings-r7'));
  assert.equal(last(), 7);
  assert.equal(src.peek(1495793, 'main').data.players.length, 1);
  src.addManualHtml(older);
  assert.equal(last(), 7);
});

test('503 z proxy → srozumitelná hláška o omezení přístupu', async () => {
  const src = new Source({ getProxyUrl: () => 'https://proxy.example', domParser: () => new DOMParser() });
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response('x', { status: 503 });
  try {
    await assert.rejects(src.fetchHtml('https://chess-results.com/tnr1.aspx'), /příliš mnoho požadavků/);
  } finally {
    globalThis.fetch = original;
  }
});
