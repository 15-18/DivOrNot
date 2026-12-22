const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Ninja } = require('../src/ninja');
const { PriceChecker } = require('../src/pricing');
const { DropInfo } = require('../src/dropinfo');
const { TradeData } = require('../src/trade-data');

const HOUR = 3600 * 1000;
function ninjaFetch(state) {
  return async (url) => {
    if (state.down) throw new Error('нет сети');
    const body = url.endsWith('/leagues') ? [{ id: 'New', name: 'New' }] : { core: { primary: 'divine' }, items: [{ id: 'x', name: 'X' }], lines: [{ id: 'x', primaryValue: state.price }] };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body };
  };
}

test('устаревшая цена обновляется до показа; без сети отдаётся прежняя и повторно не ждёт', async () => {
  let t = 0;
  const state = { price: 1, down: false };
  const n = new Ninja({ fetchImpl: ninjaFetch(state), types: ['Currency'], spacingMs: 0, now: () => t });
  assert.equal((await n.current('New')).items[0].value, 1);
  state.price = 2; t += HOUR;
  const fresh = await n.current('New');
  assert.equal(fresh.items[0].value, 2);
  assert.equal(fresh.updatedAt, t);
  state.down = true; t += HOUR;
  const old = await n.current('New');
  assert.equal(old.items[0].value, 2);
  assert.equal(old.updatedAt, t - HOUR); // возраст честный
  assert.ok(n.failedAt.has('New'));
});

test('закончившаяся лига из настроек заменяется текущей', async () => {
  const n = new Ninja({ fetchImpl: ninjaFetch({ price: 1 }), types: ['Currency'], spacingMs: 0 });
  const checker = new PriceChecker({ trade: {}, data: {}, ninja: n, getLeague: () => 'Old League' });
  assert.equal(await checker.league(), 'New');
});

test('PoE2DB перечитывается раз в час; если не ответил, данные помечены старыми', async () => {
  let t = 1000, calls = 0, down = false;
  const fetchImpl = async () => {
    calls++;
    if (down) throw new Error('нет сети');
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => '<div class="name">DropLevel</div><div class="value">5</div>' };
  };
  const di = new DropInfo({ fetchImpl, spacingMs: 0, now: () => t });
  const item = { name: 'Some Orb', rarity: 'Currency' };
  assert.equal((await di.forItem(item, 'currency')).stale, false);
  const first = calls;
  await di.forItem(item, 'currency');
  assert.equal(calls, first); // в пределах часа из кэша
  t += 2 * HOUR;
  assert.equal((await di.forItem(item, 'currency')).checkedAt, t);
  assert.ok(calls > first);
  down = true; t += 2 * HOUR;
  const out = await di.forItem(item, 'currency');
  assert.equal(out.stale, true);
  assert.equal(out.checkedAt, t - 2 * HOUR);
});

test('незнакомый предмет перечитывает справочники, но не чаще заданного', async () => {
  let t = HOUR, loads = 0;
  const data = new TradeData({ client: { get: async (p) => { if (p === 'data/items') loads++; return { result: [] }; } }, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'td-')), now: () => t });
  await data.ready();
  assert.equal(await data.refreshIfOlder(10 * 60 * 1000), false);
  t += HOUR;
  assert.equal(await data.refreshIfOlder(10 * 60 * 1000), true);
  assert.equal(loads, 2);
});

test('цены не старше получаса отдаются сразу, обновление идёт в фоне', async () => {
  let t = 0, release = null;
  const state = { price: 1, down: false };
  const base = ninjaFetch(state);
  const slow = async (url) => { if (release === false && !url.endsWith('/leagues')) await new Promise((r) => { release = r; }); return base(url); };
  const n = new Ninja({ fetchImpl: slow, types: ['Currency'], spacingMs: 0, now: () => t });
  await n.current('New');
  state.price = 2; t += 15 * 60 * 1000;
  release = false; // poe.ninja отвечает медленно
  const at_once = await n.current('New');
  assert.equal(at_once.items[0].value, 1);
  assert.equal(at_once.refreshing, true);
  while (!release) await new Promise((r) => setImmediate(r));
  release();
  await n.refresh('New');
  assert.equal((await n.current('New')).items[0].value, 2);
});
