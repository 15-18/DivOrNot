const test = require('node:test');
const assert = require('node:assert/strict');
const { parseItem, resolveBase, looksLikeItem } = require('../src/item-parser');
const S = require('./fixtures/items');

test('не предмет: обычный текст даёт null', () => {
  assert.equal(parseItem(S.notAnItem), null);
  assert.equal(looksLikeItem(S.notAnItem), false);
  assert.equal(looksLikeItem(S.rareRingPlain), true);
});

test('рейр в расширенном виде: заголовок, уровень, моды без диапазонов', () => {
  const it = parseItem(S.rareRingAdvanced);
  assert.equal(it.rarity, 'Rare');
  assert.equal(it.name, 'Rune Loop');
  assert.equal(it.baseType, 'Prismatic Ring');
  assert.equal(it.itemClass, 'Rings');
  assert.equal(it.itemLevel, 79);
  assert.equal(it.requiredLevel, 45);
  assert.equal(it.mods.length, 5);
  const imp = it.mods[0];
  assert.equal(imp.tag, 'implicit');
  assert.equal(imp.template, '#% to all Elemental Resistances');
  assert.deepEqual(imp.values, [8]);
  const evasion = it.mods[1];
  assert.equal(evasion.template, '# to Evasion Rating');
  assert.deepEqual(evasion.values, [143]);
  assert.equal(evasion.affix, 'prefix');
  assert.equal(evasion.tier, 3);
  assert.equal(it.mods[3].template, '#% increased Mana Regeneration Rate');
});

test('рейр в обычном виде (Ctrl+C): тег (implicit) и те же шаблоны', () => {
  const it = parseItem(S.rareRingPlain);
  assert.equal(it.mods.length, 5);
  assert.equal(it.mods[0].tag, 'implicit');
  assert.deepEqual(it.mods.slice(1).map((m) => m.template), ['# to Evasion Rating', '# to Strength', '#% increased Mana Regeneration Rate', '#% to Cold Resistance']);
  assert.ok(it.mods.slice(1).every((m) => m.tag === 'explicit'));
});

test('два числа в моде («Adds 5 to 82»), строки через несколько заголовков', () => {
  const it = parseItem(S.rareBowAdvanced);
  const dmg = it.mods[0];
  assert.equal(dmg.template, 'Adds # to # Lightning Damage');
  assert.deepEqual(dmg.values, [5, 82]);
  assert.equal(it.mods[2].template, '#% increased Light Radius');
  assert.equal(it.mods[2].affix, 'suffix'); // строка без своего заголовка принадлежит предыдущему
});

test('уникальный: описание в конце не считается модом', () => {
  const it = parseItem(S.unique);
  assert.equal(it.rarity, 'Unique');
  assert.equal(it.name, 'The Eternal Spark');
  assert.equal(it.baseType, 'Crystal Focus');
  assert.equal(it.mods.length, 2);
});

test('валюта: размер стопки', () => {
  const it = parseItem(S.currencyStack);
  assert.equal(it.rarity, 'Currency');
  assert.equal(it.name, 'Exalted Orb');
  assert.deepEqual(it.stackSize, { n: 3, max: 20 });
  assert.equal(it.mods.length, 0);
});

test('магический: база определяется по списку баз', () => {
  const it = parseItem(S.magic);
  assert.equal(it.typeLine, 'Crackling Temple Maul of the Brute');
  resolveBase(it, new Set(['Maul', 'Temple Maul', 'Temple']));
  assert.equal(it.baseType, 'Temple Maul');
  assert.equal(it.mods.length, 2);
});

test('руны, фрактура, осквернённость, сокеты и флаг Corrupted', () => {
  const it = parseItem(S.withRuneAndFlags);
  assert.equal(it.quality, 29);
  assert.equal(it.sockets, 2);
  assert.equal(it.corrupted, true);
  assert.equal(it.mods[0].tag, 'rune');
  assert.equal(it.mods[1].tag, 'explicit');
  assert.equal(it.mods[2].tag, 'fractured');
  assert.deepEqual(it.mods[2].values, [7]);
  assert.equal(it.mods.length, 3);
});

test('отрицательные значения и дробные числа', () => {
  const it = parseItem(`Rarity: Rare\nX\nY Ring\n--------\nItem Level: 80\n--------\n-5% to Fire Resistance\n7.59(7-7.9)% of Physical Damage Leeched as Mana\n`);
  assert.deepEqual(it.mods[0].values, [-5]);
  assert.equal(it.mods[0].template, '#% to Fire Resistance');
  assert.deepEqual(it.mods[1].values, [7.59]);
});
