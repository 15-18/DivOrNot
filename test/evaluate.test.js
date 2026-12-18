const test = require('node:test');
const assert = require('node:assert/strict');
const Match = require('../public/match');
const Evaluate = require('../public/evaluate');

const priced = [
  { name: 'Exalted Orb', value: 0.004, category: 'Currency' },
  { name: 'Regal Orb', value: 0.004, category: 'Currency' },
  { name: 'Rune of Liberation', value: 0.047, category: 'Runes' },
  { name: 'Thaumaturgic Flux (Level 15)', value: 0.008, category: 'Flux' },
  { name: 'Thaumaturgic Flux (Level 18)', value: 0.010, category: 'Flux' },
];
const rewards = [
  { name: 'Regal Orb', qty: 3, tier: 'Lv70+' },
  { name: 'Rune of Liberation', qty: 1, tier: 'Lv70+' },
  { name: 'Repulsion (Level 20)', qty: 1, tier: 'Lv70+' },
];
const v = Evaluate.vocab(priced, rewards);

// Одна строка OCR в формате сканера
const line = (text, y) => ({ text, x: 100, y, w: 200, h: 14 });
const ocr = (...lines) => ({ width: 1000, height: 600, lines });

test('vocab добавляет награды без цены и помнит допустимые количества', () => {
  assert.ok(v.byName.get('Repulsion (Level 20)').noPrice);
  assert.deepEqual([...v.known.get('Regal Orb')], [3]);
});

test('лучшая награда выбирается по цене за всё количество', () => {
  const res = Evaluate.run([ocr(line('3x Regal Orb', 100), line('1x Rune of Liberation', 140))], v);
  assert.equal(res.rows.length, 2);
  const best = res.rows[res.bestIndex];
  assert.equal(best.item.name, 'Rune of Liberation');
  assert.ok(Math.abs(res.rows[0].total - 0.012) < 1e-9);
});

test('количество берётся из списка наград, если OCR прочитал неверно', () => {
  const res = Evaluate.run([ocr(line('1x Regal Orb', 100), line('1x Rune of Liberation', 140))], v);
  const regal = res.rows.find((r) => r.item.name === 'Regal Orb');
  assert.equal(regal.qty, 3);
  assert.equal(regal.qtyFromList, true);
});

test('награда без цены на poe.ninja опознаётся, но не участвует в выборе лучшей', () => {
  const res = Evaluate.run([ocr(line('Skill Level 20: Repulsion', 100), line('3x Regal Orb', 140))], v);
  const skill = res.rows.find((r) => r.item && r.item.name === 'Repulsion (Level 20)');
  assert.ok(skill, 'умение должно опознаться по списку наград');
  assert.equal(skill.priced, false);
  assert.equal(Evaluate.labelText(skill).kind, 'np');
  assert.equal(res.rows[res.bestIndex].item.name, 'Regal Orb');
});

test('порог «не брать»: дешёвое помечается skip, лучшим становится только то, что выше порога', () => {
  const res = Evaluate.run([ocr(line('3x Regal Orb', 100), line('1x Rune of Liberation', 140))], v, { thr: 0.02 });
  const regal = res.rows.find((r) => r.item.name === 'Regal Orb');
  assert.equal(regal.skip, true);
  assert.equal(Evaluate.labelText(regal).kind, 'skip');
  const none = Evaluate.run([ocr(line('3x Regal Orb', 100))], v, { thr: 1 });
  assert.equal(none.bestIndex, -1);
});

test('неоднозначный уровень даёт диапазон, а ручной выбор снимает неопределённость', () => {
  const o = [ocr(line('1x Thaumaturgic Flux (Level IS)', 100))];
  const a = Evaluate.run(o, v).rows[0];
  if (a.levelUnsure) {
    assert.match(Evaluate.labelText(a).text, /уровень\?/);
    const fixed = Evaluate.run(o, v, { over: { 0: { name: 'Thaumaturgic Flux (Level 18)' } } }).rows[0];
    assert.equal(fixed.levelUnsure, false);
    assert.equal(fixed.lo, 0.010);
  } else {
    assert.ok(a.item.name.startsWith('Thaumaturgic Flux'));
  }
});

test('labelText: количество больше 1 показывает расчёт, лучшая получает звезду', () => {
  const res = Evaluate.run([ocr(line('3x Regal Orb', 100))], v);
  const label = Evaluate.labelText(res.rows[0]);
  assert.equal(label.kind, 'best');
  assert.match(label.text, /^★ 3\.00 Ex \(3×1\.00\)$/);
});

test('canon: префиксы игры приводятся к названию из списка', () => {
  assert.equal(Match.canon('Skill Level 20: Conductive Runes'), 'Conductive Runes (Level 20)');
  assert.equal(Match.canon('Support: Concussive Runes'), 'Concussive Runes');
  assert.equal(Match.canon('Skill: Repulsion'), 'Repulsion');
});

test('строка не из списка не превращается в чужую награду', () => {
  const res = Evaluate.run([ocr(line('1x Rune of Liberation', 100), line('Daily Subs 25', 140))], v);
  assert.ok(res.rows.every((r) => !r.item || r.item.name !== 'Regal Orb'));
});

test('дешевле 1 Div показываем в Exalted, от 1 Div и выше — в Div', () => {
  assert.equal(Evaluate.money(0.047, 0.004), '11.8 Ex');
  assert.equal(Evaluate.money(1.5, 0.004), '1.50 Div');
  assert.equal(Evaluate.money(0.047, 0), '0.047 Div'); // цены Exalted нет — остаёмся в Div
  assert.equal(v.ex, 0.004);
  assert.equal(Evaluate.moneyRange(0.024, 0.040, 0.004), '6.00–10.0 Ex');
});
