const test = require('node:test');
const assert = require('node:assert/strict');
const { makeDropPrices } = require('../src/drop-prices');
const { Ninja } = require('../src/ninja');
const { Hub } = require('../src/hub');
const S = require('./fixtures/items');

const reply = (lines) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ core: { primary: 'divine' }, lines }) });

test('цены уникальных предметов: обычный вариант важнее осквернённого, ответ кэшируется', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return reply(url.includes('UniqueArmours') ? [
      { name: 'Morior', baseType: 'Runemastered Regalia', primaryValue: 6, listingCount: 2 },
      { name: 'Morior', baseType: 'Regalia', primaryValue: 3, listingCount: 1500 },
      { name: 'Morior', baseType: 'Regalia', primaryValue: 90, listingCount: 5000, corrupted: true },
    ] : [{ name: 'Flame', baseType: 'Bow', primaryValue: 2, listingCount: 10 }]);
  };
  const n = new Ninja({ fetchImpl, spacingMs: 0 });
  const got = await n.uniques('L', ['Morior', 'Flame']);
  assert.deepEqual(got.get('Morior'), { div: 3, listings: 1500 });
  assert.equal(got.get('Flame').div, 2);
  assert.equal(urls.length, 2); // остановились, как только всё нашли
  await n.uniques('L', ['Morior']);
  assert.equal(urls.length, 2);
  // осквернённый берётся, только когда другого варианта нет
  const only = new Ninja({ spacingMs: 0, fetchImpl: async () => reply([{ name: 'Voices', primaryValue: 368, listingCount: 12, corrupted: true }]) });
  assert.deepEqual((await only.uniques('L', ['Voices'])).get('Voices'), { div: 368, listings: 12, corrupted: true });
});

test('цены добычи: ключи из общих категорий, уникальные из разделов уников; хаб добавляет их к боссу', async () => {
  const ninja = {
    get: async () => ({ league: 'L', items: [{ name: 'Key', value: 7 }, { name: 'Exalted Orb', value: 0.004 }] }),
    uniques: async (l, names) => new Map(names.filter((x) => x === 'U').map((x) => [x, { div: 10, listings: 3 }])),
  };
  const dropPrices = makeDropPrices({ ninja, getLeague: () => '' });
  const drops = [{ name: 'U', chance: '50%' }, { name: 'Key', chance: '1%' }, { name: 'Unknown', chance: '' }];
  const p = await dropPrices({ drops });
  assert.deepEqual(p.rows.map((r) => r.div), [10, 7, null]);
  assert.equal(p.exDiv, 0.004);

  const checker = { analyze: async () => ({ item: { name: 'Ticket', baseType: 'Ticket', rarity: 'Normal' }, kind: 'gear', mods: [], selection: null }), price: async () => ({ listings: [] }) };
  const hub = new Hub({ checker, dropInfo: { forItem: async () => ({ lines: [], bosses: [{ boss: 'B', drops }] }) }, dropPrices });
  const entry = await hub.check(S.rareRingPlain);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(entry.drop.bosses[0].prices.rows[0].div, 10);
});
