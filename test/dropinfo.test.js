const test = require('node:test');
const assert = require('node:assert/strict');
const { DropInfo, parsePage, parseDropList, pageUrl } = require('../src/dropinfo');
const { Hub } = require('../src/hub');
const S = require('./fixtures/items');

// Страницы PoE2DB в том виде, в каком их отдаёт сайт (урезанные)
const card = (name, value) => `<div class="card name-value p-1">\n<div class="name">${name} <span class='fas'></span></div>\n<div class="value">${value}</div>\n</div>`;
const article = (body) => `<div id="markContent"><h1>Title</h1>${body}</div>\n<div><hr style='x'>Wikis Content</div>`;
const ITEM = `<meta property="og:image" content="https://cdn.poe2db.tw/image/Art/x.webp" />${card('DropLevel', '24')}${card('Class', '<a href="Map_Fragments">Map Fragments</a>')}`;
const UNIQUE = `<div class="name">Limit</div>\n<div class="value">「<a class="m" href="/us/Xesht">Xesht, We That Are One</a>」Dropped by</div>${article('<h2>Item acquisition</h2><p>Drops in the <a href="Simulacrum">Simulacrum</a>.</p>')}`;
const BOSS = article(`<p>Boss &amp; more</p><h2>Drops</h2><p>Guaranteed Unique</p><ul>
<li><a   href="Xophs_Blood">Xoph&#39;s Blood</a></li>
<li><a href="From_Nothing">From Nothing</a> (Difficulty 4)</li>
<li>Unconfirmed<ul><li><a href="Penance">Penance</a></li></ul></li>
<li><a href="Some_Omen">Some Omen</a></li></ul>
<h5>Unique items from challenge runs</h5><ul><li><a href="The_Last_Flame">The Last Flame</a> → <a href="Temporalis">Temporalis</a></li></ul>
<h2>Lore</h2><ul><li><a href="Not_A_Drop">Not A Drop</a></li></ul>`);

test('страница предмета: источник, уровень, класс, картинка, пояснение', () => {
  const a = parsePage(ITEM);
  assert.deepEqual([a.level, a.itemClass, a.icon, a.from], [24, 'Map Fragments', 'https://cdn.poe2db.tw/image/Art/x.webp', []]);
  const u = parsePage(UNIQUE);
  assert.deepEqual(u.from, ['Xesht, We That Are One']);
  assert.equal(u.acquisition, 'Drops in the Simulacrum.');
  assert.deepEqual(parsePage('<div class="value">「Delirium」Dropped by</div>').from, ['Delirium']);
});

test('список добычи босса: сложность, неподтверждённое, награда за реликвию; другие разделы не берутся', () => {
  const d = parsePage(BOSS).drops;
  assert.deepEqual(d.map((x) => x.name), ["Xoph's Blood", 'From Nothing', 'Penance', 'Some Omen', 'Temporalis']);
  assert.equal(d[1].difficulty, '4');
  assert.deepEqual(d.map((x) => x.unconfirmed), [false, false, true, false, false]);
  assert.equal(d[4].relic, 'The Last Flame');
  assert.deepEqual(parseDropList(''), []);
});

test('адрес страницы: апострофы выпадают, запятая кодируется', () => {
  assert.equal(pageUrl("Xoph's Blood"), 'https://poe2db.tw/us/Xophs_Blood');
  assert.equal(pageUrl('Zarokh, the Temporal'), 'https://poe2db.tw/us/Zarokh%2C_the_Temporal');
});

function fakeSite({ status = 200, pages = {} } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const body = pages[url];
    const code = status !== 200 ? status : body == null ? 404 : 200;
    return { ok: code === 200, status: code, headers: { get: () => '30' }, text: async () => body };
  };
  return { calls, fetchImpl };
}

test('проходка: уники босса с его страницы, не уники отфильтрованы, ответы кэшируются', async () => {
  const site = fakeSite({ pages: { [pageUrl('Breachlord Sac')]: ITEM, [pageUrl('Xesht, We That Are One')]: BOSS } });
  const di = new DropInfo({ fetchImpl: site.fetchImpl, spacingMs: 0, isUnique: (n) => n === "Xoph's Blood" || n === 'Temporalis' });
  const item = { name: 'Breachlord Sac', baseType: 'Breachlord Sac', rarity: 'Normal' };
  const r = await di.forItem(item, 'gear');
  assert.equal(r.bosses[0].boss, 'Xesht, We That Are One');
  assert.deepEqual(r.bosses[0].drops.map((d) => [d.name, d.note]), [["Xoph's Blood", ''], ['Temporalis', 'с реликвией The Last Flame']]);
  assert.equal(r.icon, 'https://cdn.poe2db.tw/image/Art/x.webp');
  assert.equal(site.calls.length, 2);
  await di.forItem(item, 'gear');
  assert.equal(site.calls.length, 2); // второй раз всё из кэша
});

test('незнакомый предмет: так и пишется', async () => {
  const site = fakeSite();
  const di = new DropInfo({ fetchImpl: site.fetchImpl, spacingMs: 0 });
  const r = await di.forItem({ name: 'No Such Item', rarity: 'Unique' }, 'unique');
  assert.match(r.lines[0], /нет записи/);
});

test('подозрительное имя на сайт не отправляется; после 429 запросы приостанавливаются', async () => {
  const site = fakeSite({ status: 429 });
  const di = new DropInfo({ fetchImpl: site.fetchImpl, spacingMs: 0 });
  assert.equal(await di.forItem({ name: 'x" OR 1=1 --', rarity: 'Unique' }, 'unique'), null);
  assert.equal(site.calls.length, 0);
  await assert.rejects(() => di.forItem({ name: 'Some Item', rarity: 'Unique' }, 'unique'));
  await assert.rejects(() => di.forItem({ name: 'Other Item', rarity: 'Unique' }, 'unique'));
  assert.equal(site.calls.length, 1); // второй запрос не ушёл: ждём
});

test('оборванное соединение пробуется ещё раз', async () => {
  let n = 0;
  const site = fakeSite({ pages: { [pageUrl('Some Orb')]: ITEM } });
  const di = new DropInfo({ fetchImpl: async (u) => { if (!n++) throw new Error('ECONNRESET'); return site.fetchImpl(u); }, spacingMs: 0 });
  const r = await di.forItem({ name: 'Some Orb', rarity: 'Currency' }, 'currency');
  assert.equal(n, 2);
  assert.ok(r.lines.length);
});

test('хаб добавляет «где выбить» к записи и не ломается без вики', async () => {
  const checker = { analyze: async () => ({ item: { name: 'N', baseType: 'B', rarity: 'Rare' }, kind: 'gear', mods: [], selection: null }), price: async () => ({ listings: [] }) };
  const hub = new Hub({ checker, dropInfo: { forItem: async () => ({ lines: ['тут'], bosses: [] }) } });
  const entry = await hub.check(S.rareRingPlain);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(entry.drop.lines, ['тут']);
  const hub2 = new Hub({ checker, dropInfo: { forItem: async () => { throw new Error('нет сети'); } } });
  const e2 = await hub2.check(S.rareRingPlain);
  assert.equal(e2.state, 'done');
  await new Promise((r) => setImmediate(r));
  assert.match(e2.drop.lines[0], /недоступны/);
});
