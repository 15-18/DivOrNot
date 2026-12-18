'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { Ninja, parseOverview } = require('../src/ninja');
const Match = require('../public/match');

// --- фальшивый fetch, имитирует формат ответа poe.ninja ---
function makeFetch(handlers) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push({ url, headers: opts.headers || {} });
    const h = handlers(url, opts.headers || {}, calls.length);
    if (h instanceof Error) throw h;
    return {
      status: h.status ?? 200,
      ok: (h.status ?? 200) < 400,
      headers: { get: (k) => (h.headers || {})[k.toLowerCase()] ?? null },
      json: async () => h.body,
    };
  };
  fn.calls = calls;
  return fn;
}

const LEAGUES = [{ id: 'Conquerors of Wraeclast', name: 'Conquerors of Wraeclast' }, { id: 'Standard', name: 'Standard' }];
const overview = (lines, items = []) => ({ core: { primary: 'divine', items: [] }, lines, items });

test('parseOverview берёт названия из items и пересчитывает поля', () => {
  const out = parseOverview('Runes', overview(
    [{ id: 'serles-triumph', primaryValue: 0.43, volumePrimaryValue: 15.2, sparkline: { totalChange: -5.5 } }],
    [{ id: 'serles-triumph', name: "Serle's Triumph" }],
  ));
  assert.deepStrictEqual(out[0], { slug: 'serles-triumph', name: "Serle's Triumph", category: 'Runes', value: 0.43, unit: 'divine', volume: 15.2, change: -5.5 });
});

test('parseOverview подставляет название из slug, если метаданных нет', () => {
  const out = parseOverview('Currency', overview([{ id: 'perfect-regal-orb', primaryValue: 0.1 }]));
  assert.strictEqual(out[0].name, 'Perfect Regal Orb');
  assert.strictEqual(out[0].volume, null);
});

test('get отдаёт кэш сразу, обновление идёт в фоне, User-Agent отправляется', async () => {
  const f = makeFetch((url) => {
    if (url.endsWith('/leagues')) return { body: LEAGUES };
    return { body: overview([{ id: 'perfect-flux', primaryValue: 8.75, volumePrimaryValue: 2000 }], [{ id: 'perfect-flux', name: 'Perfect Flux' }]), headers: { etag: 'W/"a"' } };
  });
  const n = new Ninja({ fetchImpl: f, types: ['Expedition'], spacingMs: 0, userAgent: 'test-agent/1' });
  const first = await n.get('');
  assert.strictEqual(first.items.length, 0); // кэша ещё нет, но запрос не блокируется сетью
  assert.strictEqual(first.refreshing, true);
  await n.refresh(first.league);
  const second = await n.get(first.league);
  assert.strictEqual(second.items[0].name, 'Perfect Flux');
  assert.ok(f.calls.every((c) => c.headers['User-Agent'] === 'test-agent/1'));
});

test('свежие категории не запрашиваются повторно, устаревшие обновляются по ETag', async () => {
  let t = 1_000_000;
  const f = makeFetch((url, headers) => {
    if (url.endsWith('/leagues')) return { body: LEAGUES };
    if (headers['If-None-Match'] === 'W/"a"') return { status: 304 };
    return { body: overview([{ id: 'x', primaryValue: 1 }]), headers: { etag: 'W/"a"' } };
  });
  const n = new Ninja({ fetchImpl: f, types: ['Runes'], spacingMs: 0, ttlMs: 1000, now: () => t });
  await n.leagues();
  await n.refresh('Standard');
  const afterFirst = f.calls.length;
  await n.refresh('Standard'); // ещё свежо
  assert.strictEqual(f.calls.length, afterFirst);
  t += 5000; // стало устаревшим
  await n.refresh('Standard');
  const last = f.calls[f.calls.length - 1];
  assert.strictEqual(last.headers['If-None-Match'], 'W/"a"');
  assert.strictEqual(n.snapshot('Standard').items.length, 1); // 304 не стёр данные
  assert.strictEqual(n.snapshot('Standard').updatedAt, t); // но обновил отметку времени
});

test('при ошибке сети остаётся последний кэш, ошибка записывается', async () => {
  let fail = false;
  let t = 0;
  const f = makeFetch((url) => {
    if (fail) return new Error('сеть недоступна');
    if (url.endsWith('/leagues')) return { body: LEAGUES };
    return { body: overview([{ id: 'x', primaryValue: 2 }]) };
  });
  const n = new Ninja({ fetchImpl: f, types: ['Currency'], spacingMs: 0, ttlMs: 10, now: () => t });
  await n.leagues();
  await n.refresh('Standard');
  fail = true;
  t += 100;
  await n.refresh('Standard');
  assert.strictEqual(n.snapshot('Standard').items.length, 1);
  assert.match(n.lastErrors[0], /сеть недоступна/);
});

test('HTTP-ошибка (например 429) не затирает кэш', async () => {
  let status = 200;
  let t = 0;
  const f = makeFetch((url) => (url.endsWith('/leagues') ? { body: LEAGUES } : status === 200 ? { body: overview([{ id: 'x', primaryValue: 2 }]) } : { status }));
  const n = new Ninja({ fetchImpl: f, types: ['Currency'], spacingMs: 0, ttlMs: 10, now: () => t });
  await n.leagues();
  await n.refresh('Standard');
  status = 429;
  t += 100;
  await n.refresh('Standard');
  assert.strictEqual(n.snapshot('Standard').items.length, 1);
  assert.match(n.lastErrors[0], /429/);
});

// --- разбор и поиск ---
test('parseLine понимает «3x», «3 x», «3х» (кириллица) и строку без количества', () => {
  assert.deepStrictEqual(Match.parseLine('3x Perfect Regal Orb'), { qty: 3, text: 'Perfect Regal Orb' });
  assert.deepStrictEqual(Match.parseLine('2 x Chaos Orb'), { qty: 2, text: 'Chaos Orb' });
  assert.deepStrictEqual(Match.parseLine('4х Exalted Orb'), { qty: 4, text: 'Exalted Orb' });
  assert.deepStrictEqual(Match.parseLine("Serle's Triumph"), { qty: 1, text: "Serle's Triumph" });
  assert.strictEqual(Match.parseLine('   '), null);
});

test('find: точное совпадение, апостроф, неточное и «не найдено»', () => {
  const items = [
    { name: 'Perfect Regal Orb', value: 0.12, volume: 100 },
    { name: 'Regal Orb', value: 0.01, volume: 900 },
    { name: "Serle's Triumph", value: 0.43, volume: 15 },
    { name: "Uhtred's Sidereus", value: 0.09, volume: 3 },
    { name: 'Perfect Flux', value: 8.75, volume: 2000 },
  ];
  const idx = Match.buildIndex(items);
  assert.strictEqual(Match.find(idx, 'Perfect Regal Orb').item.value, 0.12);
  assert.strictEqual(Match.find(idx, 'Regal Orb').item.value, 0.01); // точное важнее подстроки
  assert.strictEqual(Match.find(idx, 'serles triumph').item.name, "Serle's Triumph"); // без апострофа и в нижнем регистре
  const fuzzy = Match.find(idx, 'Perfect Flx Orb'); // опечатка распознавания не должна давать уверенный ответ «точно»
  assert.ok(!fuzzy || fuzzy.exact === false);
  assert.strictEqual(Match.find(idx, 'Totally Unknown Thing'), null);
});

// --- распознавание строк, прочитанных OCR ---
test('parseLine понимает «lx»/«Ix» как «1x» и режим requireQty отсекает строки без количества', () => {
  assert.deepStrictEqual(Match.parseLine('lx Perfect Flux', { requireQty: true }), { qty: 1, text: 'Perfect Flux' });
  assert.deepStrictEqual(Match.parseLine('IX Serle\'s Triumph', { requireQty: true }), { qty: 1, text: "Serle's Triumph" });
  assert.strictEqual(Match.parseLine('Life', { requireQty: true }), null);
  assert.strictEqual(Match.parseLine('Shield 4,743/4,743', { requireQty: true }), null);
  // название, начинающееся на «Ix…», не должно ломаться
  assert.deepStrictEqual(Match.parseLine('Ixion Orb'), { qty: 1, text: 'Ixion Orb' });
});

// Интеграционный тест: встроенный OCR Windows читает настоящий скриншот списка. Работает только в Windows с английским OCR.
test('OCR Windows читает все шесть наград на скриншоте-образце', { skip: (process.platform !== 'win32' && 'только Windows') || (!!process.env.CI && 'на сборочном сервере нет распознавания текста'), timeout: 120000 }, async () => {
  const path = require('path');
  const { ocrFile } = require('../src/ocr');
  const out = await ocrFile(path.join(__dirname, '..', 'samples', 'runeshape-list.webp'), { scale: 2 });
  assert.ok(out.width > 0 && out.lines.length > 0);
  const parsed = out.lines.map((l) => Match.parseLine(l.text, { requireQty: true })).filter(Boolean);
  const idx = Match.buildIndex([
    'Perfect Flux', 'Perfect Regal Orb', 'Perfect Orb of Transmutation', 'Perfect Orb of Augmentation', "Serle's Triumph", "Uhtred's Sidereus",
  ].map((name) => ({ name, value: 1 })));
  const found = parsed.map((p) => ({ qty: p.qty, m: Match.find(idx, p.text) })).filter((r) => r.m && r.m.score >= 0.7);
  assert.deepStrictEqual(
    found.map((r) => `${r.qty}x ${r.m.item.name}`),
    ['1x Perfect Flux', '3x Perfect Regal Orb', '3x Perfect Orb of Transmutation', '3x Perfect Orb of Augmentation', "1x Serle's Triumph", "1x Uhtred's Sidereus"],
  );
});

// --- разбор реального вывода OCR с мелкого кадра трансляции (955×541): много ошибок чтения ---
test('recognizeRows находит все 7 наград на кадре с ошибками OCR', () => {
  const fs = require('fs');
  const path = require('path');
  const load = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8').replace(/^\uFEFF/, ''));
  const item = (name, value, volume = 10) => ({ name, value, volume });
  const idx = Match.buildIndex([
    item('Ancient Rune of Control', 0.003), item('Rune of Accumulation', 0.0201), item('Rune of Liberation', 0.0494),
    item('Rune of the Hunt', 0.0124), item("Farrul's Rune of the Hunt", 0.049, 17), item('Adaptive Alloy', 0.0138),
    item('Expansive Alloy', 0.018), item('Regal Orb', 0.0037, 77),
    ...[13, 15, 16, 17, 18, 19, 20].map((l) => item(`Thaumaturgic Flux (Level ${l})`, 0.001 * l, l === 18 ? 0.15 : 0.05)),
  ]);
  const rows = Match.recognizeRows([load('stream-scale2.json'), load('stream-scale3.json')], idx);
  const names = rows.map((r) => (r.m ? r.m.item.name : null));
  assert.deepStrictEqual(names, [
    'Ancient Rune of Control', 'Rune of Accumulation', 'Rune of Liberation', 'Rune of the Hunt',
    'Thaumaturgic Flux (Level 18)', 'Adaptive Alloy', 'Regal Orb',
  ]);
  // «Hunt» не должен превратиться в более дорогой «Farrul's Rune of the Hunt»
  assert.strictEqual(rows[3].m.item.value, 0.0124);
  // нечитаемая цифра уровня: показываем все подходящие уровни, а не выдаём один за точный
  assert.ok(rows[4].m.alts.length >= 2 && !rows[4].m.exact);
  // строки без читаемого «1x»: количество помечено как догадка
  assert.strictEqual(rows[5].qtyGuessed, true);
  assert.strictEqual(rows[1].qtyGuessed, false);
  // каждый проход по отдельности тоже даёт все 7 строк
  for (const f of ['stream-scale2.json', 'stream-scale3.json']) assert.strictEqual(Match.recognizeRows([load(f)], idx).filter((r) => r.m).length, 7);
});

test('recognizeRows не принимает чужие строки интерфейса и подписи с ценами', () => {
  const idx = Match.buildIndex([{ name: 'Regal Orb', value: 1, volume: 10 }, { name: 'Perfect Flux', value: 8, volume: 10 }]);
  const ocr = { width: 1000, height: 500, lines: [
    { text: '1x Perfect Flux', x: 100, y: 100, w: 150, h: 10 },
    { text: 'Life 1,813/1,813', x: 20, y: 300, w: 120, h: 10 },
    { text: 'Regal Orb 0.011 Div', x: 100, y: 130, w: 150, h: 10 },
    { text: 'Shield', x: 120, y: 330, w: 130, h: 10 },
  ] };
  const rows = Match.recognizeRows([ocr], idx);
  assert.deepStrictEqual(rows.map((r) => r.m && r.m.item.name), ['Perfect Flux']);
});

test('recognizeRows: количество голосуется по всем чтениям строки, явная цифра важнее «tx»', () => {
  const idx = Match.buildIndex([{ name: 'Regal Orb', value: 0.004, volume: 50 }, { name: 'Perfect Flux', value: 8, volume: 50 }]);
  const ln = (text, x, y = 100) => ({ text, x, y, w: 260 - x, h: 10 });
  const passes = [
    { width: 955, height: 541, lines: [ln('tx Perfect Flux', 150, 60), ln('Regal Orb i', 190)] },
    { width: 955, height: 541, lines: [ln('tx Perfect Flux', 150, 60), ln('Regal Orb', 190)] },
    { width: 955, height: 541, lines: [ln('tx Perfect Flux', 150, 60), ln('3K Regat Orb', 170)] }, // OCR прочитал «3x» как «3K»
  ];
  const rows = Match.recognizeRows(passes, idx);
  assert.deepStrictEqual(rows.map((r) => [r.m.item.name, r.qty, r.qtyGuessed]), [['Perfect Flux', 1, false], ['Regal Orb', 3, false]]);
  // только строка без читаемого количества: цена за 1 шт. и пометка «догадка»
  const only = Match.recognizeRows([passes[0]], idx);
  assert.strictEqual(only[1].qtyGuessed, true);
  // разные цифры в разных чтениях: берём чаще встречающуюся и помечаем конфликт
  const conflict = Match.recognizeRows([
    { width: 955, height: 541, lines: [ln('3x Regal Orb', 170)] },
    { width: 955, height: 541, lines: [ln('3x Regal Orb', 170)] },
    { width: 955, height: 541, lines: [ln('8x Regal Orb', 170)] },
  ], idx);
  assert.strictEqual(conflict[0].qty, 3);
  assert.strictEqual(conflict[0].qtyConflict, true);
});

test('candidates: для испорченного названия возвращает подходящие предметы по убыванию схожести', () => {
  const idx = Match.buildIndex([
    { name: 'Thaumaturgic Flux (Level 15)', value: 0.027 }, { name: 'Thaumaturgic Flux (Level 18)', value: 0.009 }, { name: 'Perfect Flux', value: 8 },
  ]);
  const c = Match.candidates(idx, "Thaumaturgic Flux (Level 'S)", 3).map((x) => x.item.name);
  assert.ok(c.includes('Thaumaturgic Flux (Level 15)') && c.includes('Thaumaturgic Flux (Level 18)'));
  assert.strictEqual(c.indexOf('Perfect Flux') > 1 || c.indexOf('Perfect Flux') === -1, true);
});

test('recognizeRows: список без «1x» и без цен (умения) находится по выравниванию, строки без цены не теряются', () => {
  const idx = Match.buildIndex([{ name: 'Regal Orb', value: 1, volume: 10 }]);
  const ln = (text, y) => ({ text, x: 530 - text.length * 8, y, w: text.length * 8, h: 14 });
  const ocr = { width: 1912, height: 1007, lines: [
    ln('Skill Level 20: Conductive Runes', 80), ln('Skill Level 20: Repulsion', 128), ln('Verisium Pile', 364),
    ln('Support: Concussive Runes', 412), { text: 'Life', x: 30, y: 700, w: 40, h: 14 },
  ] };
  const rows = Match.recognizeRows([ocr], idx);
  assert.deepStrictEqual(rows.map((r) => r.text), ['Skill Level 20: Conductive Runes', 'Skill Level 20: Repulsion', 'Verisium Pile', 'Support: Concussive Runes']);
  assert.ok(rows.every((r) => r.m === null));
});

test('recognizeRows: «Verisium Pile» не превращается в отдельный предмет «Verisium»', () => {
  const idx = Match.buildIndex([{ name: 'Verisium', value: 0.0001, volume: 5 }, { name: 'Regal Orb', value: 1, volume: 10 }]);
  const ln = (text, y) => ({ text, x: 530 - text.length * 8, y, w: text.length * 8, h: 14 });
  const rows = Match.recognizeRows([{ width: 1912, height: 1007, lines: [ln('Verisium Pile', 100), ln('Skill: Repulsion', 148), ln('Skill: Conductive Runes', 196)] }], idx);
  assert.strictEqual(rows.length, 3);
  assert.ok(rows.every((r) => r.m === null));
});

// --- список наград экспедиции (автообновление) ---
const { Rewards, parseRewards, parseTier, diff } = require('../src/rewards');

// Имитация вёрстки PoE2DB: название в ссылке, «x3» после ссылки, уровень в span.default.small; список повторён дважды
const block = (name, qty, tier) =>
  `<div class="col"><div class="d-flex border-top rounded"><div><div><span><a class="item_currency" href="X"><img src="a.webp" alt="x" height="16" />${name}</a>${qty > 1 ? `  x${qty}` : ''}</span> <span class="default small">${tier}</span></div><div>3.38 <a href="Economy_divine"><img/></a></div></div></div></div>`;
function pageOf(entries, twice = true) {
  const once = entries.map((e) => block(...e)).join('');
  return `<html><body><h1>Runeshape Combinations /${entries.length}</h1>${once}${twice ? entries.slice().reverse().map((e) => block(...e)).join('') : ''}</body></html>`;
}
function manyEntries(n) {
  const tiers = ['Lv70+', 'Lv65-74', 'Lv30-74', 'Lv15-16'];
  return Array.from({ length: n }, (_, i) => [`Reward ${i}`, (i % 3) + 1, tiers[i % 4]]);
}
const htmlFetch = (pages) => {
  let i = 0;
  const fn = async (url, opts) => {
    fn.calls.push({ url, headers: opts.headers });
    const p = pages[Math.min(i++, pages.length - 1)];
    if (p instanceof Error) throw p;
    return { ok: p.status ? p.status < 400 : true, status: p.status || 200, text: async () => p.html };
  };
  fn.calls = [];
  return fn;
};

test('parseRewards: количество, апостроф, повторы, уровни', () => {
  const html = pageOf([['Perfect Chaos Orb', 3, 'Lv70+'], ["Serle&#39;s Triumph", 1, 'Lv70+'], ['Rune of the Hunt', 1, 'Lv65-74'], ['Regal Orb', 2, 'Lv15-16']]);
  const out = parseRewards(html);
  assert.strictEqual(out.length, 4); // второй экземпляр списка не удваивает
  assert.deepStrictEqual(out[0], { name: 'Perfect Chaos Orb', qty: 3, tier: 'Lv70+', min: 70, max: null });
  assert.strictEqual(out[1].name, "Serle's Triumph");
  assert.deepStrictEqual(parseTier('Lv65-74'), { min: 65, max: 74 });
  assert.deepStrictEqual(parseTier('Lv15-16'), { min: 15, max: 16 });
});

test('Rewards: обновление, разница после «патча», защита от сломанной страницы и ошибок сети', async () => {
  let t = 1_000_000;
  const v1 = manyEntries(250);
  const v2 = v1.slice(1).concat([['Brand New Reward', 1, 'Lv70+']]); // убрали Reward 0, добавили новую награду
  const f = htmlFetch([{ html: pageOf(v1) }, { html: pageOf(v2) }, { html: '<html>нет списка</html>' }, new Error('network down')]);
  const r = new Rewards({ fetchImpl: f, now: () => t, ttlMs: 1000, retryMs: 500 });
  let s = await r.refresh();
  assert.strictEqual(s.items.length, 250);
  assert.strictEqual(s.changes.length, 0); // первый раз сравнивать не с чем
  assert.match(f.calls[0].headers['User-Agent'], /poe2-reward-prices/);

  r.get(); // свежий кэш: сеть не трогаем
  assert.strictEqual(f.calls.length, 1);

  t += 2000;
  s = await r.refresh();
  assert.strictEqual(s.changes.length, 1);
  assert.deepStrictEqual(s.changes[0].added.map((e) => e.name), ['Brand New Reward']);
  assert.deepStrictEqual(s.changes[0].removed.map((e) => e.name), ['Reward 0']);

  t += 2000;
  s = await r.refresh(); // страница с другой вёрсткой: список не затираем
  assert.strictEqual(s.items.length, 250);
  assert.match(s.error, /выглядит иначе/);

  t += 2000;
  s = await r.refresh(); // сеть упала: остаётся последний список
  assert.strictEqual(s.items.length, 250);
  assert.match(s.error, /network down/);
  assert.ok(s.fetchedAt);
});

test('Rewards: кэш на диске переживает перезапуск', async () => {
  const os = require('os'); const fs = require('fs'); const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-'));
  try {
    const a = new Rewards({ dataDir: dir, fetchImpl: htmlFetch([{ html: pageOf(manyEntries(220)) }]) });
    await a.refresh();
    const b = new Rewards({ dataDir: dir, fetchImpl: htmlFetch([new Error('offline')]) });
    assert.strictEqual(b.snapshot().items.length, 220);
    assert.deepStrictEqual(diff([{ name: 'A', qty: 1, tier: 'Lv70+' }], [{ name: 'B', qty: 1, tier: 'Lv70+' }]).added.map((e) => e.name), ['B']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('sweepTmp: временные снимки удаляются, даже если остались от аварийного закрытия', () => {
  const fs2 = require('node:fs'), os2 = require('node:os'), path2 = require('node:path');
  const { sweepTmp } = require('../src/scan');
  const dir = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'sweep-'));
  fs2.writeFileSync(path2.join(dir, 'a.png'), 'x');
  fs2.writeFileSync(path2.join(dir, 'b-k4.json'), '[]');
  sweepTmp(dir);
  assert.deepEqual(fs2.readdirSync(dir), []);
  sweepTmp(path2.join(dir, 'нет-такой')); // не падает
});
