const test = require('node:test');
const assert = require('node:assert/strict');
const { DropInfo, parseBossDrops, parseBossKeys, bossesOnKeyPage, cleanText } = require('../src/dropinfo');
const { Hub } = require('../src/hub');
const S = require('./fixtures/items');

// Вики-разметка в тех видах, что встречаются на страницах боссов
const LIST = `==Drops==
{{Mbox|text= Estimated drop rates from [[version 0.5.0]]. n=295<ref>x</ref>
}}
The Boss always drops one of the following:
* {{il|Veil}} (35%) <!--102-->
* {{il|page=Mercy}} (can drop [[Raven-Touched]]) (30%)
* {{il|Range}} (23-34%)
* {{il|Unknown One}}
==Lore==
* {{il|Not A Drop}} (99%)`;
const TABLE = `==Drops==
{{Mbox|text= Estimated drop rates from [[version 0.3.0]]<ref name="P" />-[[version 0.5.0]]<ref>y</ref>}}
{| class="wikitable"
|-
! colspan="2" |
! Regular
! Uber
|-
| Sample size || || 235 || 100
|-
| rowspan="2" | '''Guaranteed'''
|
* {{il|Morior}}
| 48%
| 41%
|-
|
* {{il|Solus}}
| ?%
| {{Tooltip | 23% | text | with pipes}}
|}
==Videos==`;

test('шансы со страницы босса: список и таблица с колонками', () => {
  const a = parseBossDrops(LIST);
  assert.equal(a.version, '0.5.0');
  assert.equal(a.sample, '295');
  assert.deepEqual([...a.drops], [['Veil', '35%'], ['Mercy', '30%'], ['Range', '23-34%'], ['Unknown One', '']]);
  const b = parseBossDrops(TABLE);
  assert.equal(b.version, '0.3.0–0.5.0');
  assert.equal(b.sample, '235 / 100');
  assert.equal(b.drops.get('Morior'), 'Regular: 48% · Uber: 41%');
  assert.equal(b.drops.get('Solus'), 'Uber: 23%'); // «?%» это «нет данных»
});

test('ключи боссов из общей таблицы и со страницы самого ключа', () => {
  const page = `==List==
{| class="wikitable" |
! Location !! Boss !! Key
|-
| [[Monolith]] || [[The Arbiter of Ash]] || {{il|Ancient Fragment}}, {{il|Faded Fragment}}
|-
| [[Temple]] || [[Atziri]] || {{n/a}}
|}`;
  const { keys, bosses } = parseBossKeys(page);
  assert.equal(keys.get('Faded Fragment'), 'The Arbiter of Ash');
  assert.ok(bosses.has('Atziri'));
  const known = ['The Trialmaster', 'The King in the Mists', 'Zarokh, the Temporal'];
  assert.deepEqual(bossesOnKeyPage("'''Fate''' is required to fight against [[the Trialmaster]].", known), ['The Trialmaster']);
  assert.deepEqual(bossesOnKeyPage('It was originally used to access [[The King in the Mists]].', known), []); // история не считается
  assert.deepEqual(bossesOnKeyPage('Can be used to gain entry to the [[Trial of the Sekhemas]].', known), ['Zarokh, the Temporal']);
});

test('всплывающие карточки вики не попадают в текст источника', () => {
  const html = 'Drops using &lt;span class="hoverbox"&gt;&lt;span class="hoverbox__activator"&gt;[[File:x.png|16px]][[The Flame|The Flame]]&lt;/span&gt;&lt;span class="hoverbox__display"&gt;&lt;span&gt;The Flame&lt;/span&gt; Requires Level 64&lt;/span&gt;&lt;/span&gt; only.';
  assert.equal(cleanText(html), 'Drops using The Flame only.');
});

function fakeWiki({ fail429 = false } = {}) {
  const calls = [];
  const pages = {
    'Pinnacle boss': '{| class="wikitable"\n! Encounter !! Boss !! Key\n|-\n| [[Breach]] || [[Xesht]] || {{il|Breach Sac}}\n|}',
    Xesht: '==Drops==\n* {{il|Xoph Blood}} (14%)\n* {{il|Some Omen}} (50%)\n==Lore==',
  };
  const fetchImpl = async (url) => {
    calls.push(url);
    if (fail429) return { ok: false, status: 429, headers: { get: () => '30' }, json: async () => ({}) };
    const u = new URL(url);
    let body;
    if (u.searchParams.get('action') === 'query') {
      const list = u.searchParams.get('titles').split('|').map((t) => ({ title: t, revisions: [{ slots: { main: { '*': pages[t] || '' } } }] }));
      body = { query: { pages: Object.fromEntries(list.map((p, i) => [i, p])) } };
    } else {
      const w = u.searchParams.get('where');
      if (w.includes('items.rarity="Unique"')) body = { cargoquery: [{ title: { name: 'Hand of X', 'drop text': 'Drops from Xesht.' } }] };
      else if (w.includes('Breach Sac')) body = { cargoquery: [{ title: { class: 'Map Fragment', 'drop enabled': '1', 'drop text': null, 'drop level': '65' } }] };
      else body = { cargoquery: [] };
    }
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body };
  };
  return { calls, fetchImpl };
}

test('проходка: уники босса с шансами, лишнее отфильтровано, ответы кэшируются', async () => {
  const w = fakeWiki();
  const di = new DropInfo({ fetchImpl: w.fetchImpl, spacingMs: 0, isUnique: (n) => n === 'Xoph Blood' || n === 'Hand of X' });
  const item = { name: 'Breach Sac', baseType: 'Breach Sac', rarity: 'Normal' };
  const r = await di.forItem(item, 'gear');
  assert.equal(r.bosses.length, 1);
  assert.equal(r.bosses[0].boss, 'Xesht');
  assert.deepEqual(r.bosses[0].drops.map((d) => [d.name, d.chance]), [['Xoph Blood', '14%'], ['Hand of X', '']]);
  const n = w.calls.length;
  await di.forItem(item, 'gear');
  assert.equal(w.calls.length, n); // второй раз всё из кэша
});

test('подозрительное имя в вики не отправляется; после 429 запросы приостанавливаются', async () => {
  const w = fakeWiki({ fail429: true });
  const di = new DropInfo({ fetchImpl: w.fetchImpl, spacingMs: 0 });
  assert.equal(await di.forItem({ name: 'x" OR 1=1 --', rarity: 'Unique' }, 'unique'), null);
  assert.equal(w.calls.length, 0);
  await assert.rejects(() => di.forItem({ name: 'Some Item', rarity: 'Unique' }, 'unique'));
  await assert.rejects(() => di.forItem({ name: 'Other Item', rarity: 'Unique' }, 'unique'));
  assert.equal(w.calls.length, 1); // второй запрос не ушёл: ждём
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
