'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Match = require('../public/match');
const Evaluate = require('../public/evaluate');
const I18n = require('../public/i18n');
const { readRewards, forgetLanguage } = require('../src/reward-scan');
const { panelRegion } = require('../src/scan');

// строки столбиком с общим правым краем, как их отдаёт распознавание
const ocr = (...texts) => ({ width: 1600, height: 900, ocrs: [{ width: 1600, height: 900, lines: texts.map((text, i) => ({ text, x: 300, y: 100 + 40 * i, w: 160, h: 18 })) }] });

test('количество в скобках после названия (русская игра), мусор после скобки не мешает', () => {
  assert.deepStrictEqual(Match.parseLine('Сфера астромантии (2)', { requireQty: true }), { qty: 2, text: 'Сфера астромантии' });
  assert.deepStrictEqual(Match.parseLine("Древняя руна поединка (1) 2'", { requireQty: true }), { qty: 1, text: 'Древняя руна поединка' });
  assert.strictEqual(Match.parseLine('Frost Nova (Level 20)', { requireQty: true }), null);
});

test('умения и поддержки: «нет цены», а не «не найдено», даже с ошибками распознавания', () => {
  I18n.setLang('ru');
  for (const text of ['Умение: Кольцо морозного пламени', 'Уме•ме•. Отталкивание', 'Поддержка: Сотрясающие руны', '[6f;l Уровень умения 20: Отталкивание', 'Уроеень 20: Проводящие руны', '20: Фрагменты прошлого', 'Skill: Conductive Runes']) {
    assert.strictEqual(Evaluate.labelText({ item: null, text }).text, 'нет цены', text);
  }
  assert.strictEqual(Evaluate.labelText({ item: null, text: 'Странное отражение' }).text, 'не найдено');
});

test('область списка берётся у кадра экрана и не берётся у вырезанного списка', () => {
  assert.deepStrictEqual(panelRegion({ width: 1920, height: 1080 }), { x: 0, y: 0, w: 702, h: 918 });
  assert.strictEqual(panelRegion({ width: 570, height: 580 }), null);
  assert.strictEqual(panelRegion(null), null);
});

const items = [{ name: 'Orb of A', value: 1 }, { name: 'Orb of B', value: 2 }];

test('язык, на котором списка не нашлось, не забирает чужой список себе; сетка ритуала на списке не ищется', async () => {
  forgetLanguage();
  I18n.setLang('ru');
  const en = { currencyId: new Map([['Orb of A', 'a'], ['Orb of B', 'b']]), ready: async () => {} };
  const ru = { currencyName: new Map([['a', 'Сфера А'], ['b', 'Сфера Б']]), ready: async () => {} };
  const calls = [];
  const scan = async (b, m, v, d, o) => { calls.push(o && o.lang || 'en'); return ocr('1x Orb of A', '1x Orb of B', 'Skill: X', 'Skill: Y', 'Skill: Z'); };
  const r = await readRewards({ items, rewards: [], data: en, dataFor: () => ru, languages: async () => ['en-US', 'ru'], scan, gridInImage: () => assert.fail('сетка не нужна') });
  assert.strictEqual(r.lang, 'en');
  assert.deepStrictEqual(calls, ['ru', 'en']);
  calls.length = 0;
  await readRewards({ items, rewards: [], data: en, dataFor: () => ru, languages: async () => ['en-US', 'ru'], scan });
  assert.deepStrictEqual(calls, ['en']); // в следующий раз сразу удачный язык
});

test('список из одних умений остаётся списком, а не окном ритуала', async () => {
  forgetLanguage();
  const data = { currencyId: new Map(), ready: async () => {} };
  const loc = { currencyName: new Map(), ready: async () => {} };
  const scan = async () => ocr('Умение: А', 'Умение: Б', 'Умение: В', 'Поддержка: Г', 'Поддержка: Д');
  const r = await readRewards({ items, rewards: [], data, dataFor: () => loc, languages: async () => ['en-US', 'ru'], scan, gridInImage: () => assert.fail('сетка не нужна') });
  assert.strictEqual(r.grid, null);
});

test('обрывок названия, под который подходят разные предметы, не оценивается', () => {
  const M = require('../public/match');
  const index = M.buildIndex([{ name: 'Сфера ваал' }, { name: 'Сфера хаоса' }, { name: 'Сфера алхимии' }]);
  assert.equal(M.lookup(index, 'Сфера'), null);
  assert.equal(M.lookup(index, 'Сфера хоса').item.name, 'Сфера хаоса');
  const flux = M.buildIndex([{ name: 'Thaumaturgic Flux (Level 19)' }, { name: 'Thaumaturgic Flux (Level 20)' }]);
  assert.equal(M.lookup(flux, 'Thaumaturgic Flux (Level').alts.length, 2); // не читается только цифра: вилка остаётся
});
