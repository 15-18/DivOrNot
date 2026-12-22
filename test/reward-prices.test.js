'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { RewardPrices, split } = require('../src/reward-prices');
const { ListMemory } = require('../src/list-memory');
const { TradeClient } = require('../src/trade-client');
const { aliasesFrom } = require('../src/rewards');
const Evaluate = require('../public/evaluate');
const Match = require('../public/match');

const RAW = { items: [
  { id: 'gem', entries: [{ type: 'Repulsion' }, { type: 'Skyfall' }, { type: 'Uncut Skill Gem' }] },
  { id: 'currency', entries: [{ type: 'Thaumaturgic Flux (Level 14)' }] },
] };

// трейд-заглушка: цены лотов в Exalted, курс 0.01 Div
function setup({ lots = [1, 3, 5, 7, 9], spare = () => true } = {}) {
  const queries = [];
  const trade = {
    spare,
    async search(league, query) { queries.push(query); return { id: 'q', result: lots.map((_, i) => String(i)), total: 40 }; },
    async fetchListings() { return { result: lots.map((amount) => ({ listing: { price: { amount, currency: 'exalted' } } })) }; },
  };
  const prices = new RewardPrices({ trade, data: { raw: RAW }, rate: async () => 0.01, waitMs: 5, gapMs: { urgent: 0, background: 0 } });
  return { prices, queries };
}
const until = async (what) => { for (let i = 0; i < 400 && !what(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(what()); };

test('камень 20 уровня оценивается по медиане дешёвых лотов с отбором по уровню', async (t) => {
  const { prices, queries } = setup();
  t.after(() => prices.stop());
  prices.want('L', ['Repulsion (Level 20)']);
  assert.ok(prices.pending('L', 'Repulsion (Level 20)'));
  await until(() => prices.get('L', 'Repulsion (Level 20)') != null);
  assert.ok(Math.abs(prices.get('L', 'Repulsion (Level 20)') - 0.05) < 1e-9);
  assert.strictEqual(queries[0].query.type, 'Repulsion');
  assert.strictEqual(queries[0].query.filters.misc_filters.filters.gem_level.min, 20);
  assert.ok(!prices.pending('L', 'Repulsion (Level 20)'));
  prices.want('L', ['Repulsion (Level 20)']); // свежая цена второй раз не запрашивается
  assert.strictEqual(prices.queue.length, 0);
});

test('предмет с уровнем в названии ищется целиком; случайные и неогранённые без уровня не ищутся', async (t) => {
  const { prices, queries } = setup();
  t.after(() => prices.stop());
  assert.ok(!prices.canPrice('Unique Ring'));
  assert.ok(!prices.canPrice('Uncut Skill Gem'));
  assert.ok(prices.canPrice('Skyfall'));
  prices.want('L', ['Unique Ring', 'Thaumaturgic Flux (Level 14)']);
  await until(() => queries.length === 1);
  assert.strictEqual(queries[0].query.type, 'Thaumaturgic Flux (Level 14)');
  assert.deepStrictEqual(split('Thaumaturgic Flux (Level 14)'), { type: 'Thaumaturgic Flux', level: 14 });
});

test('награда на экране идёт вперёд очереди; без запаса по лимиту запросы ждут', async (t) => {
  const asked = [];
  let room = false;
  const { prices, queries } = setup({ spare: (urgent) => { asked.push(urgent); return room; } });
  t.after(() => prices.stop());
  prices.want('L', ['Skyfall'], { first: false });
  prices.want('L', ['Repulsion']);
  assert.deepStrictEqual(prices.queue.map((q) => [q.name, q.urgent]), [['Repulsion', true], ['Skyfall', false]]);
  await until(() => asked.length > 1);
  assert.strictEqual(queries.length, 0);
  room = true;
  await until(() => queries.length === 2);
  assert.strictEqual(queries[0].query.type, 'Repulsion');
});

test('фоновые запросы занимают треть лимита, срочные оставляют запас проверкам', () => {
  let now = 1000000;
  const client = new TradeClient({ now: () => now });
  const use = (n) => { client.times.search = Array(n).fill(now); };
  use(0); assert.ok(client.spare(false));
  use(1); assert.ok(!client.spare(false)); assert.ok(client.spare(true));
  use(3); assert.ok(client.spare(true));
  use(4); assert.ok(!client.spare(true));
  client.times.search = Array(12).fill(now - 20000); assert.ok(!client.spare(true)); // минутное окно: запас проверкам
  now += 400000; assert.ok(client.spare(false));
  client.blockedUntil = now + 1000; assert.ok(!client.spare(true));
});

test('пока цена узнаётся, в подписи «…», потом цена; лучшей становится самая дорогая', () => {
  const v = Evaluate.vocab([{ name: 'Exalted Orb', value: 0.01 }], [{ name: 'Repulsion (Level 20)', qty: 1, tier: '' }]);
  const ocrs = [{ width: 800, height: 600, lines: [{ text: '1x Exalted Orb', x: 100, y: 100, w: 200, h: 20 }, { text: 'Skill Level 20: Repulsion', x: 80, y: 140, w: 220, h: 20 }] }];
  const waiting = Evaluate.run(ocrs, v, { pending: (i) => i.name === 'Repulsion (Level 20)', price: () => null });
  assert.strictEqual(Evaluate.labelText(waiting.rows[1]).text, '…');
  const done = Evaluate.run(ocrs, v, { price: (i) => (i.name === 'Repulsion (Level 20)' ? 0.07 : null) });
  assert.ok(done.rows[1].isBest);
  assert.strictEqual(Evaluate.labelText(done.rows[1]).text, '★ 7 Ex');
});

test('русские подписи камней и названия наград по рецепту из рун', () => {
  const index = Match.buildIndex([{ name: 'Отталкивание (Level 20)' }, { name: 'Падающее небо' }]);
  const rows = Match.recognizeRows([{ width: 800, height: 600, lines: [
    { text: 'Уровень умения 20: Отталкивание', x: 80, y: 100, w: 220, h: 20 }, { text: 'Умение: Падающее небо', x: 80, y: 140, w: 220, h: 20 },
    { text: 'Уровень умения 20: Отталкивание', x: 80, y: 180, w: 220, h: 20 }, { text: 'Поддержка: Падающее небо', x: 80, y: 220, w: 220, h: 20 },
  ] }], index);
  assert.deepStrictEqual(rows.map((r) => r.m && r.m.item.name), ['Отталкивание (Level 20)', 'Падающее небо', 'Отталкивание (Level 20)', 'Падающее небо']);
  const en = [{ name: 'Repulsion (Level 20)', qty: 1, tier: 'Lv70+', runes: ['Time', 'Bond'] }, { name: 'A', qty: 1, tier: '', runes: ['Oath'] }, { name: 'B', qty: 1, tier: '', runes: ['Oath'] }];
  const ru = [{ name: 'Отталкивание (Уровень 20)', qty: 1, tier: 'Lv70+', runes: ['Time', 'Bond'] }, { name: 'А', qty: 1, tier: '', runes: ['Oath'] }, { name: 'Б', qty: 1, tier: '', runes: ['Oath'] }];
  assert.deepStrictEqual(aliasesFrom(en, ru), { 'Repulsion (Level 20)': 'Отталкивание (Level 20)' });
});

test('после прокрутки подсказывает, что дороже осталось выше или ниже', () => {
  const list = [['A', 50], ['B', 2], ['C', 3], ['D', 4], ['E', 5], ['F', 6], ['G', 90], ['H', 1]].map(([key, total]) => ({ key, total }));
  const memory = new ListMemory();
  const view = (from) => memory.see(list.slice(from, from + 5));
  assert.deepStrictEqual(view(0), { above: null, below: null });
  assert.strictEqual(view(1).above.key, 'A'); // прокрутили вниз: самая дорогая из виденных ушла наверх
  assert.deepStrictEqual(view(3), { above: null, below: null }); // G видна и дороже всех
  assert.strictEqual(view(0).below.key, 'G');
  assert.strictEqual(view(0).below.key, 'G'); // тот же вид ещё раз: ответ тот же
  // другой список (переброс рун): прежнее забыто
  assert.deepStrictEqual(memory.see([{ key: 'X', total: 1 }, { key: 'Y', total: 2 }, { key: 'Z', total: 3 }]), { above: null, below: null });
});

test('чужие запросы из длинного окна не занимают короткое', () => {
  const now = 1000000;
  const client = new TradeClient({ now: () => now });
  const headers = { 'x-rate-limit-ip': '5:10:60,15:60:300,30:300:1800', 'x-rate-limit-ip-state': '1:10:0,3:60:0,20:300:0' };
  client._learn('search', { headers: { get: (k) => headers[k] || null } });
  const used = (seconds) => client.times.search.filter((x) => x > now - seconds * 1000).length;
  assert.deepStrictEqual([used(10), used(60), used(300)], [1, 3, 20]);
});

test('после отказа по лимиту заранее ничего не собирается', async (t) => {
  let now = 1000000, calls = 0;
  const trade = { spare: () => true, async search() { calls++; throw Object.assign(new Error('лимит'), { status: 429, retryAfter: 60 }); } };
  const prices = new RewardPrices({ trade, data: { raw: RAW }, rate: async () => 0.01, waitMs: 5, gapMs: { urgent: 0, background: 0 }, now: () => now });
  t.after(() => prices.stop());
  t.mock.method(console, 'error', () => {});
  prices.want('L', ['Skyfall'], { first: false });
  await until(() => calls === 1);
  now += 10 * 60 * 1000; // пауза сайта прошла, тишина ещё нет
  await new Promise((r) => setTimeout(r, 40));
  assert.strictEqual(calls, 1);
  now += 30 * 60 * 1000;
  await until(() => calls === 2);
});

test('«X» и «X (Level 20)» стоят одного запроса; старая цена видна сразу', async (t) => {
  let now = 1000000;
  const { prices, queries } = setup();
  prices.now = () => now;
  t.after(() => prices.stop());
  prices.want('L', ['Repulsion', 'Repulsion (Level 20)']);
  assert.deepStrictEqual(prices.queue.map((q) => q.name), ['Repulsion (Level 20)']);
  assert.ok(prices.pending('L', 'Repulsion'));
  await until(() => prices.get('L', 'Repulsion') != null);
  prices.want('L', ['Repulsion']);
  assert.strictEqual(queries.length + prices.queue.length, 1);
  now += 3 * 24 * 60 * 60 * 1000; // через три дня: показываем прежнюю и спрашиваем новую
  assert.ok(prices.get('L', 'Repulsion') != null);
  prices.want('L', ['Repulsion (Level 20)']);
  await until(() => queries.length === 2);
});

test('общий файл цен: берётся новее своего, мусор отбрасывается, сбой сети не мешает', async (t) => {
  const now = 100 * 60 * 60 * 1000;
  const { prices, queries } = setup();
  prices.now = () => now;
  t.after(() => prices.stop());
  t.mock.method(console, 'error', () => {});
  const file = { leagues: { L: {
    Skyfall: { value: 0.5, total: 3, at: now - 1000 },
    Repulsion: { value: 'дорого', at: now },
    'Repulsion (Level 20)': { value: 0.2, at: now + 9e9 },
  } } };
  const fetchImpl = async () => ({ ok: true, text: async () => JSON.stringify(file) });
  assert.strictEqual(await prices.pull('u', { fetchImpl }), 1);
  assert.strictEqual(prices.get('L', 'Skyfall'), 0.5);
  assert.strictEqual(prices.get('L', 'Repulsion'), null);
  assert.strictEqual(await prices.pull('u', { fetchImpl }), 0); // то же самое второй раз не берётся
  assert.strictEqual(await prices.pull('u', { fetchImpl: async () => { throw new Error('нет сети'); } }), 0);
  assert.strictEqual(await prices.pull('u', { fetchImpl: async () => ({ ok: false }) }), 0);
  // цена из файла суточной давности: заранее не переспрашиваем, а на экране перепроверяем
  prices.cache.L.Skyfall.at = now - 20 * 60 * 60 * 1000;
  prices.want('L', ['Skyfall'], { first: false });
  assert.strictEqual(prices.queue.length, 0);
  prices.want('L', ['Skyfall']);
  await until(() => queries.length === 1);
});

test('у случайной награды нет подписи, даже если строка не опознана', () => {
  const v = Evaluate.vocab([{ name: 'Exalted Orb', value: 0.01 }], [{ name: 'Unique Ring', qty: 1, tier: '' }, { name: 'Verisium Pile', qty: 1, tier: '' }]);
  const line = (text, i) => ({ text, x: 80, y: 100 + 40 * i, w: 300, h: 20 });
  const rows = Evaluate.run([{ width: 800, height: 600, lines: ['1x Exalted Orb', '1x Unique Ring', '1x Verisium Pile', '1x Уникальный меч', '1x Очень редкий уникальный предмет', '1x Random Currency', '1x Uniqueness'].map(line) }], v).rows;
  assert.deepStrictEqual(rows.map((r) => Evaluate.labelText(r).kind), ['best', 'rnd', 'np', 'rnd', 'rnd', 'rnd', 'nf']);
  assert.strictEqual(Evaluate.labelText(rows[1]).text, '');
});

test('поиски и лоты вместе держатся ниже скрытого лимита сайта', () => {
  const now = 1000000;
  const client = new TradeClient({ now: () => now });
  const use = (searches, fetches) => { client.times.search = Array(searches).fill(now - 100000); client.times.fetch = Array(fetches).fill(now - 100000); };
  use(4, 4); assert.ok(client.spare(false)); assert.ok(client.spare(true));
  use(5, 4); assert.ok(!client.spare(false)); assert.ok(client.spare(true));
  use(8, 13); assert.ok(!client.spare(true));
});

test('обновление уже показанной цены идёт по фоновому запасу', async (t) => {
  const asked = [];
  let now = 1000000;
  const { prices } = setup({ spare: (urgent) => { asked.push(urgent); return true; } });
  prices.now = () => now;
  t.after(() => prices.stop());
  prices.want('L', ['Skyfall']);
  await until(() => prices.get('L', 'Skyfall') != null);
  now += 4 * 60 * 60 * 1000;
  prices.want('L', ['Skyfall']);
  await until(() => asked.length === 2);
  assert.deepStrictEqual(asked, [true, false]);
});

test('обновление старой цены не держит награду, у которой цены ещё нет', async (t) => {
  const asked = [];
  let now = 1000000;
  const { prices } = setup({ spare: (urgent) => urgent });
  const search = prices.trade.search;
  prices.trade.search = (league, q, ...rest) => { asked.push(q.query.type); return search(league, q, ...rest); };
  prices.now = () => now;
  t.after(() => prices.stop());
  prices.cache = { L: { Skyfall: { value: 0.5, total: 3, at: now } } };
  now += 4 * 60 * 60 * 1000;
  prices.want('L', ['Skyfall', 'Repulsion']);
  await until(() => prices.get('L', 'Repulsion') != null);
  assert.deepStrictEqual(asked, ['Repulsion']);
});

test('случайная награда узнаётся и с количеством, прочитанным как угодно', () => {
  const kind = (text) => Evaluate.labelText({ text, item: null, priced: false }).kind;
  const yes = ['1x Unique Ring', '1х Уникальный меч', 'lx Уникальный меч', '1хУникальный жезл', '| Уникальные перчатки', '2х Случайная валюта', '1х Очень редкий уникальный предмет', 'x1 Unique Sword', '1 x Unique Sword', ') 1x Rare Unique Item'];
  assert.deepStrictEqual(yes.filter((s) => kind(s) !== 'rnd'), []);
  const no = ['1x Uniqueness', '1x Exalted Orb', 'Поддержка: Уникальность', 'Skill: Unique Fury', 'Умение: Случайная искра', '1x Orb of Chance'];
  assert.deepStrictEqual(no.filter((s) => kind(s) === 'rnd'), []);
});
