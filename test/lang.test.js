'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { LANGS, detect, normalize } = require('../src/lang');
const { parseItem, resolveBase, looksLikeItem } = require('../src/item-parser');
const Match = require('../public/match');
const { localize, readRewards } = require('../src/reward-scan');

const RU = [
  'Класс предмета: Кольца', 'Редкость: Редкий', 'Гроза Петля', 'Золотое кольцо', '--------',
  'Качество: +12%', '--------', 'Требуется: Уровень 40, 30 Сил', '--------', 'Уровень предмета: 79', '--------',
  '{ Префикс "Крепкий" (Уровень: 3) }', '+80 к максимуму здоровья', '+30% к сопротивлению огню (desecrated)', '--------', 'Осквернено ',
].join('\n');

test('русский предмет разбирается как английский, названия остаются русскими', () => {
  assert.ok(looksLikeItem(RU));
  const it = parseItem(RU);
  assert.equal(it.lang, 'ru');
  assert.equal(it.rarity, 'Rare');
  assert.deepEqual([it.name, it.baseType, it.itemClass], ['Гроза Петля', 'Золотое кольцо', 'Кольца']);
  assert.deepEqual([it.itemLevel, it.quality, it.requiredLevel, it.corrupted], [79, 12, 40, true]);
  assert.deepEqual(it.mods.map((m) => [m.template, m.values[0], m.tag, m.tier]), [['+# к максимуму здоровья'.replace('+', ''), 80, 'explicit', 3], ['#% к сопротивлению огню', 30, 'desecrated', 3]]);
  assert.equal(it.raw, RU);
});

test('у каждого языка узнаются редкость, уровень предмета и стопка', () => {
  for (const [code, L] of Object.entries(LANGS)) {
    if (code === 'en') continue;
    const text = [`${L.itemClass}: X`, `${L.rarity}: ${L.rarities[5]}`, 'Orb', '--------', `${L.stack}: 3/10`, `${L.itemLevel}: 7`].join('\n');
    assert.equal(detect(text), code, code);
    const it = parseItem(text);
    assert.deepEqual([it.rarity, it.stackSize.n, it.itemLevel], ['Currency', 3, 7], code);
  }
  assert.equal(detect('просто текст'), null);
});

test('волшебная вещь: база находится без учёта регистра', () => {
  const it = parseItem(['Редкость: Волшебный', 'Крепкий золотое кольцо кита', '--------', 'Уровень предмета: 5'].join('\n'));
  assert.equal(resolveBase(it, new Set(['Золотое кольцо'])).baseType, 'Золотое кольцо');
  assert.equal(normalize('Item Class: Rings\nRarity: Rare').lang, 'en');
});

test('награды на другом языке: названия подменяются по id трейда и находятся в тексте', async () => {
  const en = { currencyId: new Map([['Divine Orb', 'divine']]), ready: async () => {} };
  const ru = { currencyName: new Map([['divine', 'Божественная сфера']]), ready: async () => {} };
  const items = [{ name: 'Divine Orb', value: 1, unit: 'divine' }, { name: 'Без перевода', value: 2, unit: 'divine' }];
  const loc = localize(items, [{ name: 'Divine Orb', qty: 3 }], en, ru);
  assert.deepEqual(loc.items.map((i) => [i.name, i.english]), [['Божественная сфера', 'Divine Orb']]);
  assert.equal(loc.rewards[0].name, 'Божественная сфера');
  assert.equal(Match.lookup(Match.buildIndex(loc.items), 'Божественная сфера').item.english, 'Divine Orb');
  const line = { text: '3x Божественная сфера', x: 100, y: 50, w: 200, h: 20 };
  const scan = async (_b, _m, _v, _t, opts) => ({ ocrs: [{ width: 800, lines: opts ? [line] : [] }] });
  const got = await readRewards({ items, rewards: [], data: en, dataFor: () => ru, languages: async () => ['en-US', 'ru'], scan });
  assert.deepEqual([got.lang, got.matches], ['ru', 1]);
  const none = await readRewards({ items, rewards: [], data: en, dataFor: () => ru, languages: async () => ['en-US'], scan });
  assert.deepEqual([none.lang, none.matches], ['en', 0]);
});
