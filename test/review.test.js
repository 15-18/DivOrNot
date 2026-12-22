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

test('список прочитан дважды и точно: вырезки не нужны; сбой раннего показа не мешает чтению', async () => {
  const Match = require('../public/match');
  const Module = require('module');
  const ocrPath = require.resolve('../src/ocr'), scanPath = require.resolve('../src/scan');
  const real = require(ocrPath);
  const line = (text, y) => ({ text, x: 100, y, w: 200, h: 20 });
  let lines = [line('1x Chaos Orb', 100), line('2x Divine Orb', 140)], scripts = 0;
  const fake = new Module(ocrPath);
  fake.exports = { ...real, ocrFile: async () => ({ width: 800, height: 600, lines }), runScript: async () => { scripts++; return ''; } };
  fake.loaded = true;
  const saved = require.cache[ocrPath], savedScan = require.cache[scanPath];
  require.cache[ocrPath] = fake;
  delete require.cache[scanPath];
  try {
    const { scanFile } = require(scanPath);
    const vocab = { index: Match.buildIndex([{ name: 'Chaos Orb' }, { name: 'Divine Orb' }]) };
    let early = 0;
    const sure = await scanFile('no-file', vocab, '.', { early: () => { early++; } });
    assert.deepEqual([sure.ocrs.length, scripts, early], [2, 0, 1]); // показ по первому проходу есть, вырезок нет
    lines = [line('1x Chaos Orb', 100), line('2x Divlne 0rb', 140)]; // одна строка неточная: нужны вырезки
    const unsure = await scanFile('no-file', vocab, require('os').tmpdir(), { early: () => { early++; throw new Error('окно закрыто'); } });
    assert.equal(early, 3); // по первому проходу и по двум; сбой в показе чтению не мешает
    assert.equal(scripts, 2);
    assert.ok(unsure.ocrs.length >= 2);
  } finally {
    require.cache[ocrPath] = saved;
    require.cache[scanPath] = savedScan;
  }
});

test('картинка без сжатия: заголовок BMP и строки сверху вниз', () => {
  const { toBmp } = require('../src/bmp');
  const { readSize } = require('../src/scan');
  const fs = require('fs'), os = require('os'), path = require('path');
  const bmp = toBmp(Buffer.alloc(3 * 2 * 4, 7), 3, 2);
  assert.equal(bmp.length, 54 + 24);
  assert.equal(bmp.readInt32LE(22), -2);
  const file = path.join(os.tmpdir(), `bmp-${process.pid}.bmp`);
  fs.writeFileSync(file, bmp);
  try { assert.deepEqual(readSize(file), { width: 3, height: 2 }); } finally { fs.rmSync(file, { force: true }); }
});

test('перебор мест окна ритуала даёт то же, если разделить его на части, как делают потоки', () => {
  const R = require('../public/ritual');
  const n = R.N, width = n * 12, height = n * 10, data = new Uint8ClampedArray(width * height * 4);
  const icon = (seed) => {
    const out = new Uint8ClampedArray(n * n * 4);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (Math.hypot(x - n / 2, y - n / 2) > n * 0.36) continue;
      out.set([128 + 120 * Math.sin((x * seed) / 3), 128 + 120 * Math.cos((y * seed) / 4), 60 + 30 * seed, 255], (y * n + x) * 4);
    }
    return out;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([20, 18, 16, 255], (y * width + x) * 4);
  for (const [col, row, seed] of [[1, 1, 1], [4, 2, 2], [7, 5, 3]]) {
    const rgba = icon(seed);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (rgba[(y * n + x) * 4 + 3]) data.set(rgba.slice((y * n + x) * 4, (y * n + x) * 4 + 4), ((row * n + y) * width + col * n + x) * 4);
  }
  const shot = { width, height, data }, grid = { x: 0, y: 0, cell: n, cols: 12, rows: 10 };
  const templates = [1, 2, 3].map((seed) => R.template('s' + seed, icon(seed)));
  const all = R.places(shot, grid, templates);
  const parts = [0, 1, 2].flatMap((i) => R.judge(shot, grid, templates, all.filter((_, k) => k % 3 === i)));
  const names = (list) => list.map((f) => [f.col, f.row, f.name]);
  assert.deepEqual(names(R.settle(grid, parts)), [[1, 1, 's1'], [4, 2, 's2'], [7, 5, 's3']]);
  assert.deepEqual(names(R.settle(grid, parts)), names(R.recognize(shot, grid, templates)));
});
