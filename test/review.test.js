'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { copyItemText } = require('../main/clipboard-copy');
const { TradeClient } = require('../src/trade-client');
const { Ninja } = require('../src/ninja');
const { PriceChecker } = require('../src/pricing');
const { Settings } = require('../src/settings');

// буфер обмена как в Electron 45: всё асинхронное
function fakeClipboard(initial) {
  let data = initial;
  class Item {
    constructor(d) { this.data = d; this.types = Object.keys(d); }
    async getType(t) { return this.data[t]; }
  }
  return {
    Item,
    read: async () => (Object.keys(data).length ? [new Item(data)] : []),
    readText: async () => data['text/plain'] || '',
    writeText: async (s) => { data = { 'text/plain': s }; },
    write: async ([item]) => { data = item.data; },
    clear: () => { data = {}; },
    state: () => data,
  };
}

test('клавиша: текст предмета читается, а буфер пользователя возвращается вместе с картинкой', async () => {
  const before = { 'text/plain': 'моё', 'image/png': 'картинка' };
  const clipboard = fakeClipboard(before);
  const run = (copy) => copyItemText({ clipboard, ClipboardItem: clipboard.Item, copy, sleep: async () => {} });
  assert.equal(await run(() => clipboard.writeText('Rarity: Rare')), 'Rarity: Rare');
  assert.deepEqual(clipboard.state(), before);
  assert.equal(await run(async () => {}), ''); // под курсором пусто
  assert.deepEqual(clipboard.state(), before);
});

test('клиент: поиск, ставший ненужным в очереди, не отправляется', async () => {
  let sent = 0, stale = false;
  const c = new TradeClient({ sleep: async () => {}, fetchImpl: async () => { sent++; stale = true; return { status: 200, ok: true, headers: { get: () => null }, text: async () => '{}' }; } });
  const first = c.search('L', {}, undefined, {});
  const second = c.search('L', {}, undefined, { isStale: () => stale });
  await first;
  await assert.rejects(() => second, (e) => e.cancelled === true);
  assert.equal(sent, 1);
});

test('poe.ninja после неудачи не опрашивается заново сразу же', async () => {
  let calls = 0, t = 1_000_000;
  const fetchImpl = async (url) => {
    if (url.endsWith('/leagues')) return { ok: true, status: 200, headers: { get: () => null }, json: async () => [{ id: 'L', name: 'L' }] };
    calls++;
    return { ok: false, status: 500, headers: { get: () => null } };
  };
  const ninja = new Ninja({ fetchImpl, spacingMs: 0, types: ['Currency'], now: () => t });
  await ninja.get('L');
  await ninja.refresh('L');
  await ninja.get('L');
  await ninja.get('L');
  assert.equal(calls, 1);
  t += 61_000;
  await ninja.get('L');
  await ninja.refresh('L');
  assert.equal(calls, 2);
});

test('без poe.ninja поиск в трейде всё равно работает', async () => {
  const down = async () => { throw new Error('fetch failed'); };
  const data = { raw: { leagues: [{ id: 'L' }] }, currencyName: new Map([['exalted', 'Exalted Orb']]), baseTypes: new Set() };
  const trade = {
    search: async (league) => ({ id: league, total: 1, result: ['a'] }),
    fetchListings: async () => ({ result: [{ listing: { price: { currency: 'exalted', amount: 5 } }, item: {} }] }),
  };
  const checker = new PriceChecker({ trade, data, ninja: { get: down, current: down }, getLeague: () => '' });
  const out = await checker.price({ kind: 'unique', item: { name: 'X', baseType: 'Y' }, mods: [], names: data, data });
  assert.deepEqual([out.league, out.total, out.listings.length, out.exDiv], ['L', 1, 1, 0]);
});

test('настройки: непонятная клавиша не сбрасывает прежнюю', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-set-'));
  try {
    const s = new Settings(dir);
    s.set({ priceHotkey: 'Alt+Q' });
    assert.equal(s.set({ priceHotkey: 'Ctrl + Й' }).priceHotkey, 'Alt+Q');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('картинка: у редкой вещи берётся только лот той же базы, у уника первый', async () => {
  const data = { raw: { leagues: [{ id: 'L' }] }, currencyName: new Map(), baseTypes: new Set(), categoryFor: () => 'accessory.ring' };
  const lot = (baseType, icon) => ({ listing: { price: { currency: 'divine', amount: 1 } }, item: { baseType, icon } });
  const trade = {
    search: async () => ({ id: 'x', total: 2, result: ['a', 'b'] }),
    fetchListings: async () => ({ result: [lot('Iron Ring', 'iron.png'), lot('Prismatic Ring', 'prism.png')] }),
  };
  const none = async () => { throw new Error('нет'); };
  const checker = new PriceChecker({ trade, data, ninja: { get: none, current: none }, getLeague: () => 'L' });
  const item = { name: 'Rune Loop', baseType: 'Prismatic Ring', itemClass: 'Rings' };
  const gear = await checker.price({ kind: 'gear', item, mods: [], selection: { mods: [] }, names: data, data });
  assert.equal(gear.icon, 'prism.png');
  const other = await checker.price({ kind: 'gear', item: { ...item, baseType: 'Gold Ring' }, mods: [], selection: { mods: [] }, names: data, data });
  assert.equal(other.icon, null);
  const unique = await checker.price({ kind: 'unique', item: { name: 'U', baseType: 'Iron Ring' }, mods: [], names: data, data });
  assert.equal(unique.icon, 'iron.png');
});

test('неопознанный уник ищется по базе, белая и неопознанная вещь — тоже, уники в поиск вещей не попадают', () => {
  const { PriceChecker } = require('../src/pricing');
  const { parseItem } = require('../src/item-parser');
  const data = { baseTypes: new Set(['Prismatic Ring']), categoryFor: () => 'accessory.ring' };
  const checker = new PriceChecker({ data });
  const build = (rarity, extra, mods = [], chosen = []) => {
    const item = parseItem(`Item Class: Rings\nRarity: ${rarity}\nPrismatic Ring\n--------\nItem Level: 80\n${extra}`);
    const kind = rarity === 'Unique' ? 'unique' : 'gear';
    return checker.buildQuery({ item, kind, mods, selection: { mods: chosen, minCount: null } }).query;
  };

  const unique = build('Unique', '--------\nUnidentified\n');
  assert.equal(unique.name, undefined);
  assert.equal(unique.type, 'Prismatic Ring');
  assert.equal(unique.filters.type_filters.filters.rarity.option, 'unique');
  assert.equal(unique.filters.misc_filters.filters.identified.option, 'false');

  const rare = build('Rare', '--------\nUnidentified\n');
  assert.equal(rare.type, 'Prismatic Ring');
  assert.equal(rare.filters.type_filters.filters.category, undefined);
  assert.equal(rare.filters.misc_filters.filters.identified.option, 'false');

  assert.equal(build('Normal', '').type, 'Prismatic Ring');

  const modded = build('Magic', '', [{ statId: 'explicit.x' }], [{ index: 0, enabled: true, min: 5 }]);
  assert.equal(modded.type, undefined);
  assert.equal(modded.filters.type_filters.filters.category.option, 'accessory.ring');
  assert.equal(modded.filters.type_filters.filters.rarity.option, 'nonunique');
});

test('осквернение, качество, гнёзда и уровень предмета попадают в запрос по выбору в окне', () => {
  const { PriceChecker, propsOf } = require('../src/pricing');
  const item = { rarity: 'Normal', baseType: 'Siphoning Wand', itemClass: 'Wands', quality: 20, sockets: 2, itemLevel: 84, corrupted: false, unidentified: false };
  const props = propsOf(item, 'gear');
  assert.deepEqual(props, { corrupted: 'false', quality: { on: false, min: 20 }, sockets: { on: false, min: 2 }, ilvl: { on: true, min: 82 } });
  const checker = new PriceChecker({ data: { baseTypes: new Set(['Siphoning Wand']), categoryFor: () => 'weapon.wand' } });
  const build = (selection) => checker.buildQuery({ item, kind: 'gear', mods: [], selection }).query.filters;

  const def = build({ mods: [], minCount: null, props });
  assert.equal(def.misc_filters.filters.corrupted.option, 'false');
  assert.deepEqual(def.type_filters.filters.ilvl, { min: 82 });
  assert.equal(def.type_filters.filters.quality, undefined);
  assert.equal(def.equipment_filters, undefined);

  const all = build({ mods: [], minCount: null, props: { corrupted: 'any', quality: { on: true, min: 15 }, sockets: { on: true, min: 2 }, ilvl: { on: false, min: 82 } } });
  assert.equal(all.misc_filters, undefined);
  assert.deepEqual(all.type_filters.filters.quality, { min: 15 });
  assert.equal(all.type_filters.filters.rarity.option, 'nonunique');
  assert.deepEqual(all.equipment_filters.filters.rune_sockets, { min: 2 });
});

test('клавиши действуют в игре и в окнах программы, в остальных окнах свободны', () => {
  const { GameWatch, isGameWindow } = require('../main/game-watch');
  assert.ok(isGameWindow('PathOfExileSteam', 'Path of Exile 2'));
  assert.ok(isGameWindow('PathOfExile', 'Path of Exile 2'));
  assert.ok(!isGameWindow('PathOfExile', 'Path of Exile'), 'первая часть игры');
  assert.ok(!isGameWindow('chrome', 'Path of Exile 2 - Google Chrome'));

  const seen = [];
  const watch = new GameWatch({ ownPid: 100, onChange: (a) => seen.push(a) });
  watch.feed('7\tchrome\tПочта\n');
  watch.feed('8\tPathOfExile_x64\tPath of ');
  watch.feed('Exile 2\r\n');
  watch.feed('100\tDivOrNot\tDivOrNot\n');
  watch.feed('9\texplorer\t\n');
  assert.deepEqual(seen, [false, true, false]);
});

test('настройки «только в игре» и автозапуск принимают только да или нет', () => {
  const { clean, DEFAULTS } = require('../src/settings');
  assert.equal(DEFAULTS.gameOnly, true);
  assert.equal(DEFAULTS.autostart, false);
  assert.equal(clean({ gameOnly: false, autostart: true }).gameOnly, false);
  assert.equal(clean({ gameOnly: 'нет' }).gameOnly, true);
});
