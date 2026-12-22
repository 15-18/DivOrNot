'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Match = require('../public/match');
const { Ninja } = require('../src/ninja');
const { AutoScan, RitualAuto } = require('../main/auto-scan');
const { Grabber } = require('../src/grab');

// ---------- поиск названий ----------
test('расстояние с пределом: до предела точное, дальше просто больше предела', () => {
  const words = ['perfect regal orb', 'perfect exalted orb', 'divine orb', 'orb of annulment', 'rune of the blossom', 'ancient rune of splinters', 'abc', ''];
  for (const a of words) {
    for (const b of words) {
      const full = Match.distance(a, b);
      for (const limit of [0, 1, 2.5, 6, 100]) {
        const cut = Match.distance(a, b, limit);
        if (full <= limit) assert.equal(cut, full, `${a} / ${b} / ${limit}`);
        else assert.ok(cut > limit, `${a} / ${b} / ${limit}: ${cut}`);
      }
    }
  }
});

test('точное название находится сразу, из одинаковых берётся самый торгуемый', () => {
  const index = Match.buildIndex([
    { name: 'Orb of Chance', value: 1, volume: 5 },
    { name: 'Orb of Chance', value: 2, volume: 50 },
    { name: 'Orb of Chaos', value: 3, volume: 99 },
  ]);
  const m = Match.find(index, 'orb of chance');
  assert.equal(m.exact, true);
  assert.equal(m.item.value, 2);
});

test('ошибка в одной букве всё так же находится по сходству, соседи по написанию остаются вариантами', () => {
  const index = Match.buildIndex([
    { name: 'Thaumaturgic Flux 1', value: 1, volume: 10 },
    { name: 'Thaumaturgic Flux 2', value: 2, volume: 20 },
    { name: 'Divine Orb', value: 100, volume: 1000 },
  ]);
  const m = Match.find(index, 'Thaumaturgic Flux');
  assert.equal(m.exact, false);
  assert.equal(m.item.name.startsWith('Thaumaturgic Flux'), true);
  assert.equal(Match.find(index, 'Divne Orb').item.name, 'Divine Orb');
  assert.equal(Match.find(index, 'completely different words here'), null);
});

// ---------- цены: один и тот же список, пока они не обновились ----------
test('снимок цен отдаёт тот же список, пока цены не обновились, и новый после обновления', async () => {
  let n = 0;
  const fetchImpl = async (url) => ({
    status: 200, ok: true, headers: { get: () => null },
    json: async () => (url.endsWith('/leagues') ? [{ id: 'Standard', name: 'Standard' }] : { core: { primary: 'divine', items: [] }, lines: [{ id: 'x', primaryValue: ++n }], items: [{ id: 'x', name: 'X' }] }),
  });
  let t = 0;
  const ninja = new Ninja({ fetchImpl, types: ['Runes'], spacingMs: 0, ttlMs: 1000, now: () => t });
  await ninja.leagues();
  await ninja.refresh('Standard');
  const a = ninja.snapshot('Standard').items;
  assert.equal(ninja.snapshot('Standard').items, a);
  t += 5000;
  await ninja.refresh('Standard');
  const b = ninja.snapshot('Standard').items;
  assert.notEqual(b, a);
  assert.equal(b[0].value, 2);
});

// ---------- как часто смотреть на экран ----------
test('частоту взглядов можно сменить на ходу', async () => {
  for (const Watch of [AutoScan, RitualAuto]) {
    let looks = 0;
    const w = new Watch({ capture: async () => { looks++; return null; }, allowed: () => true, onList: async () => false, onOpen: async () => null, onGone() {}, interval: 1000 });
    w.start();
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(looks, 0, 'раз в секунду за 0,25 с взгляда ещё нет');
    w.pace(20);
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(looks >= 5, `после pace(20) взглядов ${looks}`);
    w.stop();
  }
});

// ---------- помощник снимков экрана ----------
test('помощник снимков отдаёт картинку нужного размера (только Windows)', { skip: process.platform !== 'win32' }, async (t) => {
  const g = new Grabber();
  try {
    const f = await g.frame({ x: 0, y: 0, width: 16, height: 16 }, 8, 8);
    assert.equal(f.width, 8);
    assert.equal(f.height, 8);
    assert.equal(f.bitmap.length, 8 * 8 * 4);
    assert.equal(f.bitmap[3], 255, 'прозрачности нет');
    const second = await g.frame({ x: 0, y: 0, width: 4, height: 4 }, 4, 4);
    assert.equal(second.bitmap.length, 64);
  } catch (e) {
    if (/did not start|stopped/.test(e.message)) return t.skip('PowerShell недоступен: ' + e.message);
    throw e;
  } finally {
    g.stop();
  }
});

test('помощник снимков: плохой запрос даёт ошибку, а не зависание', { skip: process.platform !== 'win32' }, async (t) => {
  const g = new Grabber();
  try {
    await assert.rejects(() => g.frame({ x: 0, y: 0, width: 0, height: 0 }, 4, 4), /bad size/);
    const ok = await g.frame({ x: 0, y: 0, width: 4, height: 4 }, 4, 4); // и после ошибки работает
    assert.equal(ok.bitmap.length, 64);
  } catch (e) {
    if (/did not start|stopped/.test(e.message)) return t.skip('PowerShell недоступен: ' + e.message);
    throw e;
  } finally {
    g.stop();
  }
});
