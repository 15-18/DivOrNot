'use strict';
const test = require('node:test');
const assert = require('node:assert');
const M = require('../public/expedition-map.js');

// Нарисованный кадр вместо снимка игры: серый фон и значки двух видов
const PATTERN = {
  cross: (i, j) => (i === j || i + j === 8 ? [220, 230, 255] : [60, 40, 30]),
  box: (i, j) => (i >= 2 && i <= 6 && j >= 2 && j <= 6 ? [40, 200, 250] : [60, 40, 30]),
};
function shot(icons, width = 200, height = 150) {
  const data = new Uint8Array(width * height * 4);
  for (let k = 0; k < data.length; k += 4) data.set([60, 40, 30, 255], k);
  for (const [type, x, y] of icons) {
    for (let j = 0; j < 9; j++) {
      for (let i = 0; i < 9; i++) data.set(PATTERN[type](i, j), ((y - 4 + j) * width + (x - 4 + i)) * 4);
    }
  }
  return { width, height, data };
}
const MAP = [['cross', 40, 40], ['box', 90, 50], ['cross', 130, 90], ['box', 60, 100], ['box', 150, 40], ['cross', 100, 120]];
const moved = (dx, dy) => MAP.map(([t, x, y]) => [t, x + dx, y + dy]);
const templates = () => {
  const ref = shot(MAP);
  return [M.template('cross', ref, 40, 40), M.template('box', ref, 90, 50)];
};

test('значки находятся на своих местах и не путаются', () => {
  const found = M.detectMarkers(shot(MAP), templates()).map((m) => `${m.type}:${m.x},${m.y}`).sort();
  assert.deepStrictEqual(found, MAP.map(([t, x, y]) => `${t}:${x},${y}`).sort());
});

test('в прямоугольниках интерфейса значки не ищутся', () => {
  const found = M.detectMarkers(shot(MAP), templates(), { skip: [{ x: 0, y: 0, w: 70, h: 150 }] });
  assert.strictEqual(found.length, MAP.length - 2);
});

test('сдвинутые кадры склеиваются в одну карту', () => {
  const t = templates();
  const frames = [shot(MAP), shot(moved(17, -11)), shot(moved(-9, 13).slice(1))].map((s) => ({ markers: M.detectMarkers(s, t) }));
  const { markers, shifts } = M.stitch(frames);
  assert.deepStrictEqual(shifts.map((s) => s && [Math.round(s.dx), Math.round(s.dy)]), [[0, 0], [-17, 11], [9, -13]]);
  assert.strictEqual(markers.length, MAP.length);
  assert.strictEqual(M.confirmed(markers).length, MAP.length);
});

test('кадр, где значков мало, не начинает карту и не ломает склейку следующих', () => {
  const t = templates();
  const frames = [shot(MAP.slice(0, 1)), shot(MAP), shot(moved(5, 5))].map((s) => ({ markers: M.detectMarkers(s, t) }));
  const { markers, shifts } = M.stitch(frames);
  assert.strictEqual(shifts[0], null);
  assert.ok(shifts[2]);
  assert.strictEqual(markers.length, MAP.length);
});

test('случайная находка на одном кадре отсеивается', () => {
  const markers = [{ type: 'box', seen: 1 }, { type: 'box', seen: 2 }, { type: 'dim', seen: 2 }, { type: 'dim', seen: 3 }];
  assert.strictEqual(M.confirmed(markers, { faint: ['dim'] }).length, 2);
});
