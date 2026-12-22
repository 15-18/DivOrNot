const test = require('node:test');
const assert = require('node:assert/strict');
const Ritual = require('../public/ritual');
const { RitualAuto, candleLook } = require('../main/auto-scan');

// кадр 480×270 (точки BGRA): окно с сеткой cell=14 в точках кадра, свечи по нижним углам
const grid = { x: 70, y: 60, cell: 14, cols: 12, rows: 10 };
function frame({ candles = true, spent = 0, open = true, digit = false, flicker = 0 } = {}) {
  const width = 480, height = 270, data = Buffer.alloc(width * height * 4, open ? 25 : 120);
  const paint = (x0, y0, w, h, [b, g, r]) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) data.set([b, g, r, 255], (y * width + x) * 4); };
  if (candles) for (const x of [grid.x - 14, grid.x + grid.cols * grid.cell + 4]) paint(x + flicker, 196, 6, 8, [60, 170, 250]);
  if (open) paint(grid.x, 36, 60, 16, [90, 110, 130]); // заголовок
  if (spent) paint(grid.x + 70, 40, 4 * spent, 12, [220, 230, 240]); // цифры дани
  if (digit) paint(grid.x + 72, 42, 2, 6, [220, 230, 240]); // один штрих одной цифры не в счёт цвета окна
  return { bitmap: data, width, height };
}

test('свечи по нижним углам сетки отличают окно ритуала от других сеток', () => {
  const f = frame();
  const shot = { data: f.bitmap, width: f.width, height: f.height };
  assert.ok(Ritual.hasCandles(shot, grid));
  const dark = frame({ candles: false });
  assert.equal(Ritual.hasCandles({ data: dark.bitmap, width: 480, height: 270 }, grid), false);
  assert.ok(candleLook(f));
  assert.equal(candleLook(dark), null);
});

test('автопоказ ритуала: ждёт, пока окно замрёт, читает, перечитывает после траты дани и убирает, когда окно закрыто', async () => {
  let shot = frame({ candles: false }), reads = 0, gone = 0, time = 0;
  const watch = new RitualAuto({
    capture: async () => shot, allowed: () => true, now: () => time,
    onOpen: async () => { reads++; return { grid, scale: 1 }; },
    onGone: () => { gone++; },
  });
  const tick = async () => { time += 700; await watch.tick(); };
  await tick();
  shot = frame();
  await tick();
  assert.equal(reads, 0); // только появилось
  await tick();
  assert.equal(reads, 1);
  await tick();
  assert.equal(reads, 1); // ничего не изменилось
  shot = frame({ spent: 3 });
  await tick();
  assert.equal(reads, 1); // число ещё может меняться
  await tick();
  assert.equal(reads, 2);
  shot = frame({ candles: false, open: false });
  await tick();
  assert.equal(gone, 0); // один кадр мог быть случайным
  await tick();
  assert.equal(gone, 1);
  assert.equal(reads, 2);
});

test('огни есть, а окна нет: смотрит всё реже, а не каждый раз', async () => {
  let reads = 0, time = 0;
  const watch = new RitualAuto({ capture: async () => frame(), allowed: () => true, now: () => time, onOpen: async () => { reads++; return null; }, onGone: () => {} });
  for (let i = 0; i < 40; i++) { time += 700; await watch.tick(); }
  assert.ok(reads >= 2 && reads <= 4, String(reads));
});

test('после траты дани не прочиталось: пробует ещё, всё реже; закрытую подсказкой полосу не читает', async () => {
  let shot = frame(), ok = true, reads = 0, time = 0;
  const watch = new RitualAuto({ capture: async () => shot, allowed: () => true, now: () => time, onOpen: async () => { reads++; return ok ? { grid, scale: 1 } : null; }, onGone: () => {} });
  const ticks = async (n) => { for (let i = 0; i < n; i++) { time += 700; await watch.tick(); } };
  await ticks(2);
  assert.equal(reads, 1);
  shot = frame({ spent: 30 }); // большая часть полосы другая: поверх подсказка
  await ticks(3);
  assert.equal(reads, 1);
  shot = frame({ spent: 3 });
  ok = false;
  await ticks(20);
  assert.ok(reads >= 3 && reads <= 4, String(reads));
  ok = true;
  await ticks(40);
  const after = reads;
  await ticks(10);
  assert.equal(reads, after); // прочиталось: успокоился
});

test('мерцающие свечи не мешают заметить окно, а изменение пары точек в числе дани замечается', async () => {
  let flicker = 0, digit = false, reads = 0, time = 0;
  const watch = new RitualAuto({
    capture: async () => frame({ flicker: (flicker = flicker ? 0 : 3), digit }), allowed: () => true, now: () => time,
    onOpen: async () => { reads++; return { grid, scale: 1, key: digit ? 'b' : 'a' }; }, onGone: () => {},
  });
  const ticks = async (n) => { for (let i = 0; i < n; i++) { time += 700; await watch.tick(); } };
  await ticks(2);
  assert.equal(reads, 1);
  await ticks(5);
  assert.equal(reads, 1);
  digit = true;
  await ticks(2);
  assert.equal(reads, 2);
});
