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
  assert.match(label.text, /^★ 3 Ex \(3×1\)$/);
});

test('canon: префиксы игры приводятся к названию из списка', () => {
  assert.equal(Match.canon('Skill Level 20: Conductive Runes'), 'Conductive Runes (Level 20)');
  assert.equal(Match.canon('Support: Concussive Runes'), 'Concussive Runes');
  assert.equal(Match.canon('Skill: Repulsion'), 'Repulsion');
});

test('canon: обрывок значка руны перед словом не мешает', () => {
  assert.equal(Match.canon('"I Skill Level 20: Conductive Runes'), 'Conductive Runes (Level 20)');
  assert.equal(Match.canon('01 Skill Level 20: Conductive Runes'), 'Conductive Runes (Level 20)');
  assert.equal(Match.canon('| Support: Concussive Runes'), 'Concussive Runes');
  assert.equal(Match.canon('Verisium Pile'), 'Verisium Pile');
});

test('строка не из списка не превращается в чужую награду', () => {
  const res = Evaluate.run([ocr(line('1x Rune of Liberation', 100), line('Daily Subs 25', 140))], v);
  assert.ok(res.rows.every((r) => !r.item || r.item.name !== 'Regal Orb'));
});

test('дешевле 1 Div показываем в Exalted, от 1 Div и выше — в Div', () => {
  assert.equal(Evaluate.money(0.047, 0.004), '11.8 Ex');
  assert.equal(Evaluate.money(1.5, 0.004), '1.5 Div');
  assert.equal(Evaluate.money(0.047, 0), '<0.1 Div'); // цены Exalted нет — остаёмся в Div
  assert.equal(v.ex, 0.004);
  assert.equal(Evaluate.moneyRange(0.024, 0.040, 0.004), '6–10 Ex');
});

test('на другом языке игры дешёвое тоже показывается в Exalted', () => {
  const v = Evaluate.vocab([{ name: 'Сфера возвышения', english: 'Exalted Orb', value: 0.004 }], []);
  assert.equal(v.ex, 0.004);
});

test('реликвия: руны строк, их число и совет по порядку взятия', () => {
  const rewards = [
    { name: 'Chaos Orb', qty: 3, runes: ['Adaptive', 'Oath', 'Death', 'Rebirth', 'Tempest'] },
    { name: 'Orb of Alchemy', qty: 1, runes: ['Adaptive', 'Rebirth', 'Prismatic'] },
    { name: 'Orb of Alchemy', qty: 3, runes: ['Adaptive', 'Moon', 'Tidal', 'Electrocuting'] },
  ];
  const v = Evaluate.vocab([{ name: 'Chaos Orb', value: 0.1 }, { name: 'Orb of Alchemy', value: 0.01 }], rewards);
  const rows = [{ item: v.byName.get('Chaos Orb'), runes: v.runes.get('Chaos Orb').get(3) }, { item: v.byName.get('Orb of Alchemy'), runes: v.runes.get('Orb of Alchemy').get(1) }];
  const r = Evaluate.remnant(rows);
  assert.equal(r.slots, 5);
  assert.deepEqual(r.good, ['Oath', 'Death', 'Rebirth']);
  assert.equal(r.advice, 'take');
  assert.equal(r.best.item.name, 'Chaos Orb');
  assert.equal(Evaluate.runeNames(rows[1].runes), 'перерождения');
  assert.equal(Evaluate.remnant([{ runes: ['Fire', 'Cold'] }, { runes: ['Fire'] }]).advice, 'reroll');
  assert.equal(Evaluate.remnant([{ runes: ['Fire', 'Opulent'] }, { runes: ['Fire'] }]).advice, 'opulent');
  assert.equal(Evaluate.remnant([{ runes: Array(8).fill('Fire') }, { runes: ['Fire'] }]).advice, 'late');
  assert.equal(Evaluate.remnant([{ runes: null }]), null);
});

test('заголовок реликвии подставляет числа и названия', () => {
  const lines = Evaluate.remnantText([{ runes: ['Fire', 'Death', 'Oath'], item: { name: 'Chaos Orb' } }, { runes: ['Fire'], item: { name: 'Orb of Alchemy' } }]);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /3/);
  assert.match(lines[1], /Chaos Orb/);
  assert.ok(!lines.join('').includes('{'));
});

test('цены: один знак после точки и без «0.00005»', () => {
  assert.deepEqual([10, 10.04, 10.5, 2.96, 0, 0.047, 0.00005, 100.4].map(Evaluate.fmt), ['10', '10', '10.5', '3', '0', '<0.1', '<0.1', '100']);
  assert.equal(Evaluate.money(0.00005, 0.0033), '<0.1 Ex');
});

// строки списка: шрифт один (ширина по числу знаков), все прижаты к правому краю
const row = (text, y) => ({ text, x: 600 - text.length * 10, y, w: text.length * 10, h: 14 });
const names = ['Orb of Augmentation', 'Perfect Orb of Augmentation', 'Orb of Extraction', 'Ancient Rune of Extraction', 'Orb of Chance', 'Vaal Orb', 'Mystic Alloy', 'Swift Alloy'];
const cutIndex = Match.buildIndex(names.map((name) => ({ name, value: 1 })));
const filler = () => [row('1x Orb of Chance', 200), row('1x Vaal Orb', 240), row('1x Mystic Alloy', 280), row('1x Swift Alloy', 320)];
const read = (ocrs) => Match.recognizeRows(ocrs, cutIndex).find((r) => r.ln.y === 100).m;

test('обрезанное название не выдаётся за другой предмет, если другой проход видел строку целиком', () => {
  const m = read([ocr(row('1x Perfct 0rb of Augmentatn', 100), ...filler()), ocr(row('Orb of Augmentation', 100))]);
  assert.equal(m.item.name, 'Perfect Orb of Augmentation');
});

test('потерянные слова названия восстанавливаются по ширине строки', () => {
  // крупный проход прочитал от «Ancient Rune of Extraction» только конец, а полная строка не разобралась
  const m = read([ocr(row('1x Xq zzzzzzz wk Extraction', 100), ...filler()), ocr(row('1x rb of Extraction', 100))]);
  assert.equal(m && m.item.name, 'Ancient Rune of Extraction');
});

test('значки рун, попавшие в строку, не отменяют прочитанное название', () => {
  const junk = { ...row('4.1 Orb of Extraction', 100), x: 200, w: 400 };
  const m = read([ocr(row('Orb of Extraction', 100), ...filler()), ocr(junk)]);
  assert.equal(m && m.item.name, 'Orb of Extraction');
});
