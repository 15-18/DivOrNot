const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/ritual');
const { ritualRefs, ritualLabels, footprint } = require('../src/ritual-prices');
const { Ninja } = require('../src/ninja');

const near = (a, b, eps = 2) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('сетка по подписям окна: координаты с настоящего скрина, в другом масштабе и без заголовка', () => {
  const lines = [{ text: 'FAVOURS', x: 256, y: 10, w: 81, h: 17 }, { text: '2,093 TRIBUTE REMAINING', x: 162, y: 75, w: 222, h: 18 }, { text: 'DEFER ITEM', x: 255, y: 588, w: 89, h: 11 }];
  for (const [k, use] of [[1, lines], [2.5, lines], [1, lines.slice(1)], [1, lines.slice(0, 2)]]) {
    const g = R.findGrid(use.map((l) => ({ text: l.text, x: l.x * k, y: l.y * k, w: l.w * k, h: l.h * k })));
    near(g.x, 27 * k, 6 * k); near(g.y, 116 * k, 4 * k); near(g.cell, 44.75 * k, k);
  }
  assert.equal(R.findGrid([{ text: 'Favours of the court', x: 0, y: 0, w: 1, h: 1 }]), null);
  assert.equal(R.findGrid([{ text: 'DEFER ITEM', x: 0, y: 0, w: 1, h: 1 }]), null);
});

test('уверенное совпадение с большим отрывом не отбрасывается из-за неровного фона вокруг', () => {
  const templates = [R.template('a', icon(1)), R.template('b', icon(2)), R.template('c', icon(3))];
  const rgba = icon(2), n = R.N;
  const shot = screen([[2, 2, rgba]]);
  // уголок рамки (правый верхний: левый занят числом стопки), как у уников в окне: фон вокруг рисунка перестаёт быть ровным
  for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) shot.data.set([200, 100, 40, 255], (((2 * n) + y) * shot.width + 3 * n - 1 - x) * 4);
  const found = R.recognize(shot, { x: 0, y: 0, cell: n, cols: 12, rows: 10 }, templates);
  assert.deepEqual(found.map((f) => [f.col, f.row, f.name]), [[2, 2, 'b']]);
  assert.ok(found[0].rough > 10, `фон ровный: ${found[0].rough}`);
});

test('картинке редкого в дарах предмета мало отдалённого сходства', () => {
  const shot = screen([[2, 2, icon(2)]]);
  // портим часть рисунка: сходство остаётся средним
  const n = R.N;
  for (let y = Math.round(n * 0.65); y < n; y++) for (let x = 0; x < n; x++) {
    const d = ((2 * n + y) * shot.width + 2 * n + x) * 4;
    if (shot.data[d + 2] !== 50) shot.data.set([shot.data[d + 1], shot.data[d + 2], shot.data[d], 255], d);
  }
  const grid = { x: 0, y: 0, cell: n, cols: 12, rows: 10 };
  const usual = R.recognize(shot, grid, [R.template('b', icon(2))]);
  assert.equal(usual.length, 1, 'проверка рассчитана на среднее сходство');
  assert.ok(usual[0].score < 0.75, `сходство ${usual[0].score}`);
  assert.deepEqual(R.recognize(shot, grid, [{ ...R.template('b', icon(2)), strict: true }]), []);
});

// Картинки для проверки: круг с узором своего цвета на прозрачном фоне
function icon(seed) {
  const n = R.N, out = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (Math.hypot(x - n / 2, y - n / 2) > n * 0.36) continue;
      const i = (y * n + x) * 4;
      out[i] = 128 + 120 * Math.sin((x * seed) / 3); out[i + 1] = 128 + 120 * Math.cos((y * seed) / 4); out[i + 2] = 60 + 30 * seed; out[i + 3] = 255;
    }
  }
  return out;
}

// Снимок: сетка с ячейкой N, предметы рисуются на тёмной заливке
function screen(items) {
  const n = R.N, width = n * 12, height = n * 10, data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([12, 12, 12, 255], i * 4);
  for (const [col, row, rgba, noisy] of items) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const s = (y * n + x) * 4, d = (((row * n) + y) * width + col * n + x) * 4;
        if (rgba[s + 3]) data.set([rgba[s], rgba[s + 1], rgba[s + 2], 255], d);
        else if (noisy) { const v = ((x + y) % 14) * 16; data.set([v, v / 2, v / 3, 255], d); } // вокруг не ровная заливка, а части большого предмета
        else data.set([12, 12, 50, 255], d);
      }
    }
  }
  return { data, width, height };
}

test('узнаёт предметы в ячейках, кусок большого предмета и пустые ячейки пропускает', () => {
  const templates = [R.template('a', icon(1)), R.template('b', icon(2)), R.template('c', icon(3))];
  const shot = screen([[1, 0, icon(1)], [4, 2, icon(3)], [6, 3, icon(2), true]]);
  const found = R.recognize(shot, { x: 0, y: 0, cell: R.N, cols: 12, rows: 10 }, templates);
  assert.deepEqual(found.map((f) => [f.col, f.row, f.name]), [[1, 0, 'a'], [4, 2, 'c']]);
});

test('подписи: семейство с общей картинкой даёт вилку цен, лучшее по гарантированной цене', () => {
  const item = (slug, name, value, icon2, category = 'Currency') => ({ slug, name, value, icon: icon2, category });
  const refs = ritualRefs([
    item('aug', 'Orb of Augmentation', 0.001, 'u/aug'), item('paug', 'Perfect Orb of Augmentation', 0.2, 'u/aug'),
    item('omen', 'Omen of Light', 0.05, 'u/omen', 'Ritual'), item('idol', 'Some Idol', 0.02, 'u/idol', 'Idols'), item('noicon', 'X', 1, undefined), item('noprice', 'Y', null, 'u/noprice'),
  ]);
  assert.deepEqual(refs.map((r) => r.key), ['aug', 'omen', 'idol']); // идолы тоже бывают в дарах; без картинки и цены нечего подписывать
  assert.deepEqual(refs.map((r) => !!r.strict), [false, false, true]);
  const at = { x: 0, y: 0, size: 40 };
  const out = ritualLabels([{ key: 'aug', ...at }, { key: 'omen', deferred: true, ...at }], refs, { exDiv: 0.004, thr: 0 });
  assert.equal(out.labels[0].text, '0.3 Ex\nдо 50 Ex');
  assert.equal(out.labels[0].price, '0.3–50 Ex');
  assert.equal(out.labels[0].name, 'Orb of Augmentation');
  assert.equal(out.labels[1].kind, 'best'); // у семейства гарантированы только 0.3 Ex
  assert.match(out.head, /Omen of Light — 12\.5 Ex \(отложен\)/);
  assert.equal(out.families, true);
  assert.equal(ritualLabels([{ key: 'omen', ...at }], refs, { thr: 1 }).labels[0].kind, 'skip');
});

test('картинка предмета берётся из poe.ninja; кэш прошлой версии перечитывается без If-None-Match', async () => {
  let t = 1000;
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push(opts.headers['If-None-Match']);
    const body = url.endsWith('/leagues') ? [{ id: 'L', name: 'L' }] : { core: { primary: 'divine' }, items: [{ id: 'x', name: 'X', image: '/poe2/items/x.webp' }], lines: [{ id: 'x', primaryValue: 1 }] };
    return { ok: true, status: 200, headers: { get: () => 'W/"e"' }, json: async () => body };
  };
  const n = new Ninja({ fetchImpl, types: ['Ritual'], spacingMs: 0, now: () => t });
  n.cache.overview['L|Ritual'] = { items: [{ slug: 'x', name: 'X', value: 1 }], ts: t, etag: 'W/"old"' };
  const snap = await n.current('L');
  assert.equal(snap.items[0].icon, 'https://assets.poe.ninja/poe2/items/x.webp');
  assert.ok(!seen.includes('W/"old"'));
});

test('предмет на несколько клеток узнаётся целиком; одиночные картинки внутри него не срабатывают', () => {
  const n = R.N_BIG, w = 2, h = 3, rgba = new Uint8ClampedArray(w * n * h * n * 4);
  for (let y = 0; y < h * n; y++) {
    for (let x = 0; x < w * n; x++) {
      if (((x - n) / n) ** 2 + ((y - 1.5 * n) / (1.4 * n)) ** 2 > 1) continue;
      rgba.set([128 + 120 * Math.sin(x / 3), 128 + 120 * Math.cos(y / 5), 90, 255], (y * w * n + x) * 4);
    }
  }
  // снимок с клеткой N: тот же рисунок вдвое крупнее, в клетках (3..4, 1..3)
  const shot = screen([]);
  const c = R.N, k = c / n;
  for (let y = 0; y < h * c; y++) {
    for (let x = 0; x < w * c; x++) {
      const s = (Math.floor(y / k) * w * n + Math.floor(x / k)) * 4, d = ((c + y) * shot.width + 3 * c + x) * 4;
      shot.data.set(rgba[s + 3] ? [rgba[s], rgba[s + 1], rgba[s + 2], 255] : [12, 12, 50, 255], d);
    }
  }
  const found = R.recognize(shot, { x: 0, y: 0, cell: c, cols: 12, rows: 10 }, [R.template('unique', rgba, w, h), R.template('orb', icon(1))]);
  assert.deepEqual(found.map((f) => [f.col, f.row, f.name, f.width, f.height]), [[3, 1, 'unique', 2 * c, 3 * c]]);
});

test('уники: размер из адреса картинки, обычный вариант, подпись с названием и пометка редкой цены', () => {
  const url = (file, wh) => `https://web.poecdn.com/gen/image/${Buffer.from(JSON.stringify([25, 14, { f: file, ...wh }])).toString('base64')}/x/y.png`;
  assert.deepEqual(footprint(url('a', { w: 2, h: 3 })), { w: 2, h: 3 });
  assert.deepEqual(footprint(url('ring', {})), { w: 1, h: 1 });
  assert.deepEqual(footprint('https://web.poecdn.com/other.png'), { w: 1, h: 1 });
  const refs = ritualRefs([], [
    { name: 'Big Unique', icon: url('a', { w: 2, h: 2 }), div: 9, listings: 3000, corrupted: true },
    { name: 'Big Unique', icon: url('a', { w: 2, h: 2 }), div: 3, listings: 100 },
    { name: 'Rare Ring', icon: url('ring', {}), div: 40, listings: 5 },
    { name: 'No price', icon: url('b', {}), div: null },
  ]);
  assert.deepEqual(refs.map((r) => [r.items[0].value, r.w, r.h]), [[3, 2, 2], [40, 1, 1]]);
  const out = ritualLabels([
    { key: refs[0].key, x: 0, y: 0, size: 50, width: 100, height: 100 },
    { key: refs[1].key, x: 0, y: 0, size: 50, width: 50, height: 50 },
  ], refs, { exDiv: 0.004 });
  assert.equal(out.labels[0].text, 'Big Unique\n3 Div');
  assert.equal(out.labels[1].text, '40 Div ?'); // мало предложений; название в узкую клетку не влезает
  assert.match(out.head, /Rare Ring \(уник\) — 40 Div/);
  assert.equal(out.uniques, true);
});

test('список уников ритуала: все разделы, повторный вызов из кэша', async () => {
  const urls = [];
  const fetchImpl = async (u) => {
    urls.push(u);
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ core: { primary: 'divine' }, lines: [{ name: 'U' + urls.length, icon: 'https://web.poecdn.com/i' + urls.length, primaryValue: 1 }] }) };
  };
  const n = new Ninja({ fetchImpl, spacingMs: 0 });
  const [a, b] = await Promise.all([n.uniqueCatalog('L'), n.uniqueCatalog('L')]); // параллельные вызовы не дублируют запросы
  assert.equal(a.rows.length, 6);
  assert.equal(b, a);
  await n.uniqueCatalog('L');
  assert.equal(urls.length, 6);
  assert.ok(a.rows.every((r) => r.icon));
});

test('сетка окна находится по самой картинке, без подписей; на пустом экране не находится', () => {
  const width = 900, height = 700, shot = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const fill = (x, y, w, h, v) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) shot.data.set([v, v, v, 255], (j * width + i) * 4); };
  fill(0, 0, width, height, 30);
  assert.equal(R.detectGrid(shot), null);
  const x0 = 140, y0 = 90, c = 45;
  for (let row = 0; row < 10; row++) for (let col = 0; col < 12; col++) fill(x0 + col * c + 1, y0 + row * c + 1, c - 2, c - 2, 55);
  const g = R.detectGrid(shot);
  assert.ok(g && Math.abs(g.cell - c) <= 0.25 && Math.abs(g.x - x0) <= 2 && Math.abs(g.y - y0) <= 2, JSON.stringify(g));
});

test('слабый узор игрового поля не принимается за сетку ритуала', () => {
  const width = 900, height = 700, x0 = 140, y0 = 90, c = 45;
  const shot = { width, height, data: new Uint8Array(width * height * 4) };
  const fill = (x, y, w, h, v) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) shot.data.set([v, v, v, 255], (j * width + i) * 4); };
  fill(0, 0, width, height, 30);
  // от решётки прорисовано по 40% каждой линии: раньше этого хватало, и на обычном экране «находилось» окно ритуала
  for (let col = 0; col <= 12; col++) fill(x0 + col * c, y0, 2, 180, 90);
  for (let row = 0; row <= 10; row++) fill(x0, y0 + row * c, 216, 2, 90);
  assert.notEqual(R.detectGrid(shot, { minFill: 0.7 }), null);
  assert.equal(R.detectGrid(shot), null);
});
