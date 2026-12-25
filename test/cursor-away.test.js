'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { boxOf, distance, awayTracker, popupTracker, PAD, AWAY } = require('../main/cursor-away');

const rows = [{ x: 100, y: 200, w: 300, h: 30 }, { x: 100, y: 260, w: 280, h: 30 }, { x: 100, y: 500, w: 320, h: 30 }];

test('прямоугольник подписей: объединение строк, масштаб экрана, начало экрана и запас', () => {
  const b = boxOf(rows, 2, { x: 1000, y: 50 }, 220);
  // x: 1000 + 100/2 - PAD; ширина: (420-100)/2 + 2*PAD + 220
  assert.deepStrictEqual(b, { x: 1000 + 50 - PAD, y: 50 + 100 - PAD, w: 160 + 2 * PAD + 220, h: 165 + 2 * PAD });
  assert.strictEqual(boxOf([], 1, { x: 0, y: 0 }), null);
});

test('расстояние до прямоугольника: внутри 0, сбоку и по диагонали', () => {
  const b = { x: 100, y: 100, w: 200, h: 100 };
  assert.strictEqual(distance(b, { x: 150, y: 150 }), 0);
  assert.strictEqual(distance(b, { x: 350, y: 150 }), 50);
  assert.strictEqual(distance(b, { x: 50, y: 50 }), Math.hypot(50, 50));
});

const box = { x: 100, y: 100, w: 400, h: 300 };

test('курсор ходит по списку: подписи остаются', () => {
  const check = awayTracker(box);
  for (const p of [{ x: 150, y: 150 }, { x: 300, y: 250 }, { x: 480, y: 390 }, { x: 120, y: 110 }, { x: 400, y: 200 }]) assert.strictEqual(check(p), false);
});

test('курсор уходит от списка к крестику: подписи убираются после отхода на порог', () => {
  const check = awayTracker(box);
  assert.strictEqual(check({ x: 300, y: 150 }), false);
  assert.strictEqual(check({ x: 300, y: 95 }), false); // чуть выше края, отход 0
  assert.strictEqual(check({ x: 300, y: 60 }), false); // отошли ещё на 35
  assert.strictEqual(check({ x: 300, y: 20 }), true); // суммарно 75 > порога
});

test('курсор стоял далеко и идёт к списку: подписи не убираются', () => {
  const check = awayTracker(box);
  for (const p of [{ x: 900, y: 600 }, { x: 800, y: 550 }, { x: 650, y: 450 }, { x: 520, y: 380 }, { x: 400, y: 300 }]) assert.strictEqual(check(p), false);
});

test('курсор стоит на месте или дрожит возле списка: подписи остаются', () => {
  const check = awayTracker(box);
  check({ x: 520, y: 200 });
  for (let i = 0; i < 30; i++) assert.strictEqual(check({ x: 520 + (i % 2), y: 200 }), false); // дрожь на 1 px возвращается назад
  for (let i = 0; i < 10; i++) assert.strictEqual(check({ x: 521, y: 200 }), false);
});

test('шаг назад к списку обнуляет накопленный отход', () => {
  const check = awayTracker(box, AWAY);
  check({ x: 300, y: 95 });
  assert.strictEqual(check({ x: 300, y: 55 }), false); // отошли на 40
  assert.strictEqual(check({ x: 300, y: 80 }), false); // вернулись ближе
  assert.strictEqual(check({ x: 300, y: 50 }), false); // снова отошли, но заново считаем с нуля
});

// окно цены 300×400 открыто справа от курсора: курсор в (100, 100), окно с (124, 124)
const popup = { x: 124, y: 124, w: 300, h: 400 };

test('окно цены: пока курсор стоит у предмета или идёт к окну, оно остаётся', () => {
  const gone = popupTracker();
  for (const p of [[100, 100], [100, 100], [110, 120], [118, 140], [130, 150]]) assert.equal(gone({ x: p[0], y: p[1] }, popup), false);
});

test('окно цены: вышел за рамку — закрывается сразу, задетый край не в счёт', () => {
  const gone = popupTracker();
  gone({ x: 100, y: 100 }, popup);
  assert.equal(gone({ x: 200, y: 200 }, popup), false);
  assert.equal(gone({ x: 430, y: 200 }, popup), false); // на 6 за правым краем
  assert.equal(gone({ x: 450, y: 200 }, popup), true);
});

test('окно цены: увёл курсор прочь, не заходя в окно, — закрывается', () => {
  const gone = popupTracker();
  gone({ x: 100, y: 100 }, popup);
  assert.equal(gone({ x: 80, y: 100 }, popup), false);
  assert.equal(gone({ x: 20, y: 100 }, popup), true);
});

test('окно цены: само изменило размер под неподвижным курсором — не закрывается', () => {
  const gone = popupTracker();
  gone({ x: 100, y: 100 }, popup);
  assert.equal(gone({ x: 200, y: 450 }, popup), false); // внутри
  const lower = { x: 124, y: 124, w: 300, h: 200 }; // пришла пустая выдача, окно стало ниже
  assert.equal(gone({ x: 200, y: 450 }, lower), false);
  assert.equal(gone({ x: 200, y: 450 }, lower), false);
  assert.equal(gone({ x: 200, y: 520 }, lower), true); // а вот увод мыши после этого закрывает
});
