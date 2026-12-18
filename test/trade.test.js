const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TradeClient, parseRules } = require('../src/trade-client');
const { TradeData } = require('../src/trade-data');
const { PriceChecker, defaultMin } = require('../src/pricing');
const S = require('./fixtures/items');

const RAW = {
  stats: [
    { id: 'explicit', entries: [
      { id: 'explicit.stat_eva', text: '# to Evasion Rating', type: 'explicit' },
      { id: 'explicit.stat_str', text: '# to Strength', type: 'explicit' },
      { id: 'explicit.stat_mana', text: '#% increased Mana Regeneration Rate', type: 'explicit' },
      { id: 'explicit.stat_cold', text: '#% to Cold Resistance', type: 'explicit' },
      { id: 'explicit.stat_red', text: '#% increased Light Radius', type: 'explicit' },
    ] },
    { id: 'implicit', entries: [{ id: 'implicit.stat_ele', text: '#% to all Elemental Resistances', type: 'implicit' }] },
    { id: 'fractured', entries: [{ id: 'fractured.stat_proj', text: '# to Level of all Projectile Skills', type: 'fractured' }] },
  ],
  items: [
    { id: 'accessory', entries: [{ type: 'Prismatic Ring' }, { type: 'Gold Ring' }] },
    { id: 'weapon', entries: [{ type: 'Temple Maul' }, { type: 'Crystal Focus', name: 'The Eternal Spark', text: 'The Eternal Spark Crystal Focus', flags: { unique: true } }] },
  ],
  static: [{ id: 'Currency', entries: [{ id: 'exalted', text: 'Exalted Orb' }, { id: 'divine', text: 'Divine Orb' }, { id: 'chaos', text: 'Chaos Orb' }] }],
  filters: [{ id: 'type_filters', filters: [{ id: 'category', option: { options: [{ id: null, text: 'Any' }, { id: 'accessory.ring', text: 'Ring' }, { id: 'weapon.twomace', text: 'Two-Handed Mace' }] } }] }],
};

function headers(o) { return { get: (k) => o[k.toLowerCase()] ?? null }; }
function resp(body, status = 200, h = {}) { return { status, ok: status < 400, headers: headers(h), text: async () => JSON.stringify(body) }; }

function makeData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  const d = new TradeData({ client: { get: async (p) => ({ result: RAW[p.replace('data/', '')] }) }, dataDir: dir });
  return d;
}

test('parseRules читает «макс:период:штраф»', () => {
  assert.deepEqual(parseRules('5:10:60,15:60:300'), [{ max: 5, period: 10 }, { max: 15, period: 60 }]);
  assert.equal(parseRules(null), null);
});

test('клиент: не превышает лимит поиска, ждёт нужное время', async () => {
  let t = 1_000_000;
  const sleeps = [];
  const sent = [];
  const c = new TradeClient({
    now: () => t,
    sleep: async (ms) => { sleeps.push(ms); t += ms; },
    fetchImpl: async (url) => { sent.push(t); return resp({ ok: true }, 200, { 'x-rate-limit-ip': '3:10:60' }); },
  });
  for (let i = 0; i < 4; i++) await c.search('L', {});
  // лимит 3 на 10 с, запас 1 → не больше 2 запросов за 10 с
  assert.ok(sleeps.length >= 1);
  for (let i = 2; i < sent.length; i++) assert.ok(sent[i] - sent[i - 2] >= 10_000, 'третий запрос раньше чем через 10 с после первого');
});

test('клиент: 429 ждёт Retry-After и повторяет, длинная пауза даёт ошибку', async () => {
  let t = 0, n = 0;
  const c = new TradeClient({
    now: () => t, sleep: async (ms) => { t += ms; },
    fetchImpl: async () => (++n === 1 ? resp({}, 429, { 'retry-after': '5' }) : resp({ result: [] })),
  });
  assert.deepEqual(await c.get('data/stats'), { result: [] });
  assert.equal(n, 2);
  const c2 = new TradeClient({ now: () => t, sleep: async (ms) => { t += ms; }, fetchImpl: async () => resp({}, 429, { 'retry-after': '120' }) });
  await assert.rejects(() => c2.get('x'), (e) => e.status === 429 && e.retryAfter === 120);
});

test('справочники: мод находится по шаблону, «reduced» ↔ «increased», категория по классу', async () => {
  const d = await makeData().ready();
  assert.equal(d.matchMod({ template: '# to Evasion Rating', tag: 'explicit' }).id, 'explicit.stat_eva');
  assert.equal(d.matchMod({ template: '#% to all Elemental Resistances', tag: 'implicit' }).id, 'implicit.stat_ele');
  assert.equal(d.matchMod({ template: '#% reduced Light Radius', tag: 'explicit' }).flipped, true);
  assert.equal(d.matchMod({ template: '# to Level of all Projectile Skills', tag: 'fractured' }).id, 'fractured.stat_proj');
  assert.equal(d.matchMod({ template: 'Something unknown #', tag: 'explicit' }), null);
  assert.equal(d.categoryFor('Rings'), 'accessory.ring');
  assert.equal(d.categoryFor('Two Hand Maces'), 'weapon.twomace');
  assert.equal(d.categoryFor('Bows'), null); // нет в данных → фильтр по базе
  assert.ok(d.isUnique('The Eternal Spark'));
  assert.equal(d.currencyName.get('exalted'), 'Exalted Orb');
});

test('справочники: кэш на диске переживает недоступность сети', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  const ok = new TradeData({ client: { get: async (p) => ({ result: RAW[p.replace('data/', '')] }) }, dataDir: dir });
  await ok.ready();
  const offline = new TradeData({ client: { get: async () => { throw new Error('нет сети'); } }, dataDir: dir, ttlMs: 0 });
  await offline.ready();
  assert.ok(offline.matchMod({ template: '# to Strength', tag: 'explicit' }));
  assert.equal(offline.error, 'нет сети');
});

function fakeNinja() {
  return { get: async () => ({ league: 'Test League', items: [{ name: 'Exalted Orb', value: 0.004 }, { name: 'Chaos Orb', value: 0.05 }, { name: 'Divine Orb', value: 1 }] }) };
}

test('валюта: цена poe.ninja × размер стопки, без запросов к трейду', async () => {
  const trade = { search: async () => { throw new Error('не должно вызываться'); } };
  const pc = new PriceChecker({ trade, data: await makeData().ready(), ninja: fakeNinja(), getLeague: () => '' });
  const a = await pc.analyze(S.currencyStack);
  assert.equal(a.kind, 'currency');
  const r = await pc.price(a);
  assert.equal(r.source, 'ninja');
  assert.ok(Math.abs(r.totalDiv - 0.012) < 1e-9);
});

test('рейр: запрос с категорией и группой «хотя бы N модов», цены листингов в Div', async () => {
  let sentQuery = null;
  const trade = {
    search: async (league, q) => { sentQuery = q; return { id: 'Q1', total: 42, result: ['a', 'b', 'c'] }; },
    fetchListings: async () => ({ result: [
      { listing: { price: { amount: 2, currency: 'exalted' }, indexed: '2026-12-18T10:00:00Z', account: { name: 'x#1' } }, item: { ilvl: 80 } },
      { listing: { price: { amount: 10, currency: 'exalted' } }, item: {} },
      { listing: { price: { amount: 1, currency: 'divine' } }, item: {} },
    ] }),
  };
  const pc = new PriceChecker({ trade, data: await makeData().ready(), ninja: fakeNinja(), getLeague: () => 'Test League' });
  const a = await pc.analyze(S.rareRingPlain);
  assert.equal(a.kind, 'gear');
  assert.equal(a.selection.mods.filter((m) => m.enabled).length, 4); // имплисит не берём
  assert.equal(a.selection.minCount, 3); // 4 мода → достаточно 3
  const r = await pc.price(a);
  assert.equal(sentQuery.query.filters.type_filters.filters.category.option, 'accessory.ring');
  const grp = sentQuery.query.stats[0];
  assert.equal(grp.type, 'count');
  assert.equal(grp.value.min, 3);
  assert.deepEqual(grp.filters.map((f) => f.id), ['explicit.stat_eva', 'explicit.stat_str', 'explicit.stat_mana', 'explicit.stat_cold']);
  assert.deepEqual(grp.filters[0].value, { min: 128 }); // 143 × 0.9
  assert.equal(r.source, 'trade');
  assert.equal(r.total, 42);
  assert.ok(Math.abs(r.listings[0].div - 0.008) < 1e-9);
  assert.ok(Math.abs(r.cheapestDiv - 0.008) < 1e-9);
  assert.ok(Math.abs(r.typicalDiv - 0.04) < 1e-9); // медиана из 0.008, 0.04, 1
  assert.match(r.searchUrl, /search\/poe2\/Test%20League\/Q1$/);
});

test('ручной выбор модов: выключенные не попадают в запрос, режим «все»', async () => {
  let q;
  const trade = { search: async (l, x) => { q = x; return { id: 'Q', total: 0, result: [] }; }, fetchListings: async () => ({ result: [] }) };
  const pc = new PriceChecker({ trade, data: await makeData().ready(), ninja: fakeNinja(), getLeague: () => 'L' });
  const a = await pc.analyze(S.rareRingPlain);
  const sel = JSON.parse(JSON.stringify(a.selection));
  sel.mods[1].enabled = false; sel.mods[2].enabled = false; sel.minCount = null;
  const r = await pc.price(a, { selection: sel });
  assert.equal(q.query.stats[0].type, 'and');
  assert.equal(q.query.stats[0].filters.length, 2);
  assert.equal(r.total, 0);
  assert.ok(r.notes.some((n) => /Ничего не найдено/.test(n)));
});

test('уникальный: поиск по названию и базе; повтор берётся из кэша', async () => {
  let calls = 0, q;
  const trade = { search: async (l, x) => { calls++; q = x; return { id: 'U', total: 1, result: ['z'] }; }, fetchListings: async () => ({ result: [{ listing: { price: { amount: 3, currency: 'divine' } }, item: {} }] }) };
  const pc = new PriceChecker({ trade, data: await makeData().ready(), ninja: fakeNinja(), getLeague: () => 'L' });
  const a = await pc.analyze(S.unique);
  const r = await pc.price(a);
  assert.equal(q.query.name, 'The Eternal Spark');
  assert.equal(q.query.type, 'Crystal Focus');
  assert.equal(r.typicalDiv, 3);
  await pc.price(a);
  assert.equal(calls, 1);
});

test('defaultMin: маленькие значения точно, большие с запасом 10%', () => {
  assert.equal(defaultMin([3]), 3);
  assert.equal(defaultMin([100]), 90);
  assert.equal(defaultMin([5, 82]), 39); // среднее 43.5 × 0.9 = 39.15
  assert.equal(defaultMin([]), null);
});

// ---- найдено массовой проверкой (tools/audit.js) ----
const RAW2 = {
  stats: [
    { id: 'explicit', entries: [
      { id: 'explicit.stat_dex10', text: '#% increased Attack Speed per 10 Dexterity', type: 'explicit' },
      { id: 'explicit.stat_pen', text: 'Your Hits can Penetrate Elemental Resistances down to a minimum of -50%', type: 'explicit' },
      { id: 'explicit.stat_crit_a', text: '#% increased Critical Hit Chance', type: 'explicit' },
      { id: 'explicit.stat_crit_b', text: '#% increased Critical Hit Chance', type: 'explicit' },
      { id: 'explicit.stat_str', text: '# to Strength', type: 'explicit' },
      { id: 'explicit.stat_wrap', text: 'Bolts fired by Crossbow Attacks have #% chance to not\nexpend Ammunition if you\'ve Reloaded Recently', type: 'explicit' },
    ] },
    { id: 'rune', entries: [{ id: 'rune.stat_limit', text: 'Bonded: Fissure Skills have +# to Limit', type: 'rune' }] },
    { id: 'skill', entries: [{ id: 'skill.malice', text: 'Grants Skill: Level # Malice', type: 'skill' }] },
  ],
  items: [
    { id: 'accessory', entries: [{ type: 'Gold Ring' }] },
    { id: 'currency', entries: [{ type: 'Thaumaturgic Flux (Level 10)' }, { type: 'Exalted Orb' }] },
  ],
  static: [{ id: 'Currency', entries: [{ id: 'exalted', text: 'Exalted Orb' }, { id: 'divine', text: 'Divine Orb' }] }],
  filters: [{ id: 'type_filters', filters: [{ id: 'category', option: { options: [{ id: null, text: 'Any' }, { id: 'accessory.ring', text: 'Ring' }] } }] }],
};
async function makeData2() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  return new TradeData({ client: { get: async (p) => ({ result: RAW2[p.replace('data/', '')] }) }, dataDir: dir }).ready();
}
const ring = (...mods) => `Item Class: Rings\nRarity: Rare\nTest Ring\nGold Ring\n--------\nItem Level: 80\n--------\n${mods.join('\n')}`;

test('моды с постоянными числами и «+» посреди текста находятся, в значения идут только «#»', async () => {
  const d = await makeData2();
  const m = d.matchMod({ template: '#% increased Attack Speed per # Dexterity', tag: 'explicit', values: [9, 10] });
  assert.equal(m.id, 'explicit.stat_dex10');
  assert.deepEqual(m.valueIdx, [0]); // 10 постоянное, в фильтр идёт только 9
  assert.equal(d.matchMod({ template: '#% increased Attack Speed per # Dexterity', tag: 'explicit', values: [9, 20] }), null); // другое число: это другой мод
  assert.equal(d.matchMod({ template: 'Your Hits can Penetrate Elemental Resistances down to a minimum of #%', tag: 'explicit', values: [-50] }).id, 'explicit.stat_pen');
  assert.equal(d.matchMod({ template: 'Bonded: Fissure Skills have # to Limit', tag: 'rune', values: [2] }).id, 'rune.stat_limit'); // «+#» в тексте стата
  assert.equal(d.matchMod({ template: 'Grants Skill: Level # Malice', tag: 'implicit', values: [20] }).id, 'skill.malice');
});

test('длинный мод в нескольких строках склеивается, оба вида записи', async () => {
  const pc = new PriceChecker({ trade: null, data: await makeData2(), ninja: fakeNinja(), getLeague: () => 'L' });
  const sep = await pc.analyze(ring('5% chance to not', "expend Ammunition if you've Reloaded Recently").replace('5% chance to not', 'Bolts fired by Crossbow Attacks have 5% chance to not'));
  assert.equal(sep.mods.length, 1);
  assert.equal(sep.mods[0].statId, 'explicit.stat_wrap');
  assert.deepEqual(sep.mods[0].values, [5]);
  const one = await pc.analyze(ring("Bolts fired by Crossbow Attacks have 5% chance to not expend Ammunition if you've Reloaded Recently"));
  assert.equal(one.mods[0].statId, 'explicit.stat_wrap');
});

test('мод-двойник: в режиме «все» отдельный блок «хотя бы один», в режиме «k из n» оба id в одной группе', async () => {
  const pc = new PriceChecker({ trade: null, data: await makeData2(), ninja: fakeNinja(), getLeague: () => 'L' });
  const a = await pc.analyze(ring('+12 to Strength', '15% increased Critical Hit Chance'));
  const crit = a.mods[1];
  assert.deepEqual(crit.altIds, ['explicit.stat_crit_a', 'explicit.stat_crit_b']);
  const all = pc.buildQuery(a, { mods: a.selection.mods, minCount: null }).query.stats;
  assert.equal(all[0].type, 'and');
  assert.deepEqual(all[0].filters.map((f) => f.id), ['explicit.stat_str']);
  assert.equal(all[1].type, 'count');
  assert.equal(all[1].value.min, 1);
  assert.deepEqual(all[1].filters.map((f) => f.id), ['explicit.stat_crit_a', 'explicit.stat_crit_b']);
  const b = await pc.analyze(ring('+12 to Strength', '15% increased Critical Hit Chance', '5% increased Attack Speed per 10 Dexterity'));
  const k = pc.buildQuery(b, { mods: b.selection.mods, minCount: 2 }).query.stats;
  assert.equal(k.length, 1);
  assert.equal(k[0].type, 'count');
  assert.equal(k[0].value.min, 2);
  assert.equal(k[0].filters.length, 4); // 3 мода, у одного два id
});

test('валюта с уровнем в названии ищется по точному названию из трейда', async () => {
  const pc = new PriceChecker({ trade: null, data: await makeData2(), ninja: fakeNinja(), getLeague: () => 'L' });
  const a = await pc.analyze('Item Class: Stackable Currency\nRarity: Currency\nThaumaturgic Flux (Level 10)\n--------\nStack Size: 1/20');
  assert.equal(pc.buildQuery(a).query.type, 'Thaumaturgic Flux (Level 10)');
  const g = await pc.analyze('Item Class: Skill Gems\nRarity: Gem\nSome Gem (Level 5)\n--------\nLevel: 5');
  assert.equal(pc.buildQuery(g).query.type, 'Some Gem'); // такого названия в трейде нет: уровень срезается
});

test('настоящие строки модов (с poe.ninja) находятся в справочнике трейда', { skip: !fs.existsSync(path.join(process.env.APPDATA || '', 'poe2-hub', 'data', 'trade-data.json')) && 'нет кэша справочников (запусти приложение один раз)' }, async () => {
  const { parseModLine } = require('../src/item-parser');
  const d = new TradeData({ client: null, dataDir: path.join(process.env.APPDATA, 'poe2-hub', 'data'), ttlMs: Infinity });
  await d.ready();
  const real = require('./fixtures/real-mod-lines.json').lines;
  const missed = [];
  for (const arr of Object.values(real)) for (const l of arr) if (!d.matchMod(parseModLine(l, null))) missed.push(l);
  assert.deepEqual(missed, []);
});

test('клиент: временную ошибку 502 повторяет, но не бесконечно', async () => {
  let calls = 0;
  const c = new TradeClient({ sleep: async () => {}, fetchImpl: async () => (++calls < 3 ? resp({}, 502) : resp({ ok: 1 })) });
  assert.deepEqual(await c.get('data/stats'), { ok: 1 });
  assert.equal(calls, 3);
  calls = 0;
  const bad = new TradeClient({ sleep: async () => {}, fetchImpl: async () => { calls++; return resp({}, 502); } });
  await assert.rejects(() => bad.get('data/stats'), (e) => e.status === 502);
  assert.equal(calls, 3);
});

// часы, которые идут только во сне клиента
function fakeClock() {
  const clock = { t: 1_000_000 };
  clock.now = () => clock.t;
  clock.sleep = async (ms) => { clock.t += ms; };
  return clock;
}
const limited = (seconds) => {
  let calls = 0;
  return async () => (++calls === 1 ? resp({}, 429, { 'retry-after': String(seconds) }) : resp({ ok: calls }));
};

test('клиент: проверка предмета дожидается паузы и сообщает, сколько ждать', async () => {
  const clock = fakeClock(), waits = [];
  const c = new TradeClient({ now: clock.now, sleep: clock.sleep, fetchImpl: limited(200) });
  const out = await c.search('L', {}, undefined, { onWait: (w) => waits.push(w && [w.reason, w.until - 1_000_000]) });
  assert.deepEqual(out, { ok: 2 });
  assert.deepEqual(waits, [['ban', 200000], null]);
  assert.equal(clock.t, 1_200_000);
});

test('клиент: устаревшая проверка перестаёт ждать, а фоновый запрос не занимает очередь на всю паузу', async () => {
  const clock = fakeClock();
  let stale = false;
  const c = new TradeClient({ now: clock.now, sleep: async (ms) => { clock.t += ms; stale = clock.t > 1_005_000; }, fetchImpl: limited(200) });
  await assert.rejects(() => c.search('L', {}, undefined, { isStale: () => stale }), (e) => e.cancelled === true);
  assert.ok(clock.t < 1_010_000);
  await assert.rejects(() => c.get('data/stats'), (e) => e.status === 429 && e.retryAfter > 180);
  stale = false;
  assert.deepEqual(await c.search('L', {}, undefined, {}), { ok: 2 }); // новая проверка дождалась конца паузы
});
