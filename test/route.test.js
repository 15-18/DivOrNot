'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { planRoute } = require('../public/route.js');

const t = (type, x, y, extra) => ({ type, x, y, ...extra });
const opts = { start: { x: 0, y: 0 }, count: 5, range: 100, blast: 40, tilt: 1 };
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

test('каждый заряд не дальше дальности от предыдущего, первый от детонатора', () => {
  const targets = [t('remnant', 250, 20), t('reward', 90, -30), t('chest', 160, 150), t('mystery', -80, 60)];
  const { charges } = planRoute(targets, opts);
  assert.ok(charges.length <= opts.count);
  charges.reduce((prev, c) => {
    assert.ok(gap(prev, c) <= opts.range + 0.01);
    return c;
  }, opts.start);
});

test('один заряд накрывает двух соседей', () => {
  const { charges, total } = planRoute([t('reward', 50, -30), t('reward', 50, 30)], { ...opts, count: 1 });
  assert.strictEqual(charges.length, 1);
  assert.deepStrictEqual(charges[0].gets, [0, 1]);
  assert.strictEqual(total, 12);
});

test('до дальней реликвии ставятся промежуточные заряды', () => {
  const { charges } = planRoute([t('remnant', 350, 0)], opts);
  assert.deepStrictEqual(charges[charges.length - 1].gets, [0]);
  assert.ok(charges.length >= 4);
});

test('реликвия берётся раньше сундука, а с пометкой late позже', () => {
  const targets = [t('reward', -90, 0), t('remnant', 90, 0)];
  const order = (list) => planRoute(list, { ...opts, count: 4, weights: { reward: 10, remnant: 10 } }).charges.flatMap((c) => c.gets);
  assert.deepStrictEqual(order(targets), [1, 0]);
  assert.deepStrictEqual(order([targets[0], { ...targets[1], late: true }]), [0, 1]);
});

test('когда зарядов мало, выбирается самое ценное', () => {
  const { total } = planRoute([t('poi', 60, 0), t('remnant', -60, 0)], { ...opts, count: 1 });
  assert.strictEqual(total, 10);
});

test('пустая карта даёт пустой маршрут', () => {
  assert.deepStrictEqual(planRoute([], opts).charges, []);
});

test('на карте круг взрыва сплюснут: вбок он достаёт дальше, чем вверх', () => {
  const one = { ...opts, count: 1, range: 1, tilt: 0.72 };
  assert.strictEqual(planRoute([t('reward', 35, 0)], one).total, 6);
  assert.strictEqual(planRoute([t('reward', 0, 35)], one).total, 0);
  assert.strictEqual(planRoute([t('reward', 0, 28)], one).total, 6);
});

test('заряды возвращаются в координатах карты и не дальше дальности эллипса', () => {
  const { charges } = planRoute([t('remnant', 0, 200)], { ...opts, tilt: 0.72 });
  const last = charges[charges.length - 1];
  assert.ok(Math.abs(last.y - 200) <= 40 * 0.72 + 0.01);
  charges.reduce((prev, c) => {
    assert.ok(Math.hypot(c.x - prev.x, (c.y - prev.y) / 0.72) <= 100.01);
    return c;
  }, opts.start);
});
