'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { listFramed, PATCHES } = require('../main/list-anchor');
const { AutoScan, listCheck } = require('../main/auto-scan');

const W = 480, H = 270;

// копия экрана: фон задаётся функцией (x, y) → [r, g, b]
function screen(paint, height = H) {
  const bitmap = Buffer.alloc(W * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < W; x++) {
      const [r, g, b] = paint(x, y);
      bitmap.set([b, g, r, 255], (y * W + x) * 4);
    }
  }
  return { bitmap, width: W, height };
}
// псевдослучайные серые точки, каждый раз одни и те же
const noise = () => { let s = 7; return () => { s = (s * 48271) % 2147483647; const v = s % 256; return [v, v, v]; }; };
const parchment = () => [170, 150, 120];

// нарисовать кусочки рамки поверх копии: со сдвигом, ярче или темнее, не все
function withFrame(frame, { dx = 0, dy = 0, gain = 1, patches = PATCHES } = {}) {
  const out = { ...frame, bitmap: Buffer.from(frame.bitmap) };
  for (const p of patches) {
    for (let j = 0; j < p.size; j++) {
      for (let i = 0; i < p.size; i++) {
        const v = Math.max(0, Math.min(255, Math.round((p.t[j * p.size + i] + 110) * gain)));
        out.bitmap.set([v, v, v, 255], ((p.y + j + dy) * W + p.x + i + dx) * 4);
      }
    }
  }
  return out;
}

test('рамка окна узнаётся на месте, чуть в стороне и в полутьме', () => {
  const back = screen(noise());
  assert.equal(listFramed(withFrame(back)), true);
  assert.equal(listFramed(withFrame(back, { dx: 2, dy: -3 })), true);
  assert.equal(listFramed(withFrame(back, { gain: 0.45 })), true);
  assert.equal(listFramed(withFrame(back, { dx: 9 })), false, 'далеко от своего места это не она');
});

test('часть рамки закрыта подсказкой: двух кусочков хватает, одного нет', () => {
  const back = screen(noise());
  assert.equal(listFramed(withFrame(back, { patches: PATCHES.slice(2) })), true);
  assert.equal(listFramed(withFrame(back, { patches: PATCHES.slice(3) })), false);
});

test('без окна рамки нет: шум, ровный цвет, копия другой высоты', () => {
  assert.equal(listFramed(screen(noise())), false);
  assert.equal(listFramed(screen(parchment)), false);
  assert.equal(listFramed(screen(noise(), 200)), false);
  assert.equal(listFramed(null), false);
});

// ---------- автопоказ ----------
function watcher(first) {
  const state = { frame: first, reads: [], gone: 0 };
  let t = 0;
  const scan = new AutoScan({
    capture: async () => state.frame, allowed: () => true, now: () => (t += 1000),
    onList: async (info) => { state.reads.push(info.framed); return true; },
    onGone: () => { state.gone++; },
  });
  return { scan, state };
}
const ticks = async (scan, n) => { for (let i = 0; i < n; i++) await scan.tick(); };

test('список с рамкой закрылся, а под ним земля цвета пергамента: подписи убираются сразу', async () => {
  const { scan, state } = watcher(withFrame(screen(parchment)));
  await ticks(scan, 3);
  assert.deepEqual(state.reads, [true]);
  state.frame = screen(parchment);
  await ticks(scan, 2);
  assert.equal(state.gone, 1);
});

test('список открывается и по одной рамке, когда цвет не похож на пергамент', async () => {
  const { scan, state } = watcher(withFrame(screen(() => [60, 80, 110])));
  await ticks(scan, 3);
  assert.deepEqual(state.reads, [true]);
  assert.equal(state.gone, 0);
});

test('рамку на этом компьютере не узнать: открыт ли список, решает цвет, как раньше', async () => {
  const { scan, state } = watcher(screen(parchment));
  await ticks(scan, 3);
  assert.deepEqual(state.reads, [false]);
  await ticks(scan, 3);
  assert.equal(state.gone, 0);
  state.frame = screen(noise());
  await ticks(scan, 2);
  assert.equal(state.gone, 1);
});

test('цены по клавише: закрытие тоже смотрится по рамке, если она есть на снимке', () => {
  const isOpen = listCheck(withFrame(screen(parchment)));
  assert.equal(isOpen(withFrame(screen(parchment))), true);
  assert.equal(isOpen(screen(parchment)), false);
});

// ---------- по умолчанию без клавиши ----------
test('автопоказ включён по умолчанию; в файле прежней версии включается один раз, выбор после этого сохраняется', () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const { Settings, DEFAULTS } = require('../src/settings');
  assert.equal(DEFAULTS.autoScan, true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'divornot-settings-'));
  try {
    assert.equal(new Settings(dir).get().autoScan, true);
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ autoScan: false, lang: 'ru' })); // прежняя версия
    const old = new Settings(dir);
    assert.equal(old.get().autoScan, true);
    assert.equal(old.get().lang, 'ru', 'остальное не меняется');
    old.set({ autoScan: false });
    assert.equal(new Settings(dir).get().autoScan, false, 'выключенный сейчас так и остаётся');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('по клавише: подписи прячутся с первого кадра без окна и возвращаются, если кадр был случайным', async () => {
  const { watchClosed } = require('../main/auto-scan');
  let open = true;
  const seen = [];
  const w = watchClosed({ capture: async () => ({}), isOpen: () => open, onClosed: () => seen.push('closed'), onMiss: () => seen.push('hide'), onBack: () => seen.push('show'), interval: 100000 });
  await w.tick();
  open = false; await w.tick();
  open = true; await w.tick(); await w.tick();
  open = false; await w.tick(); await w.tick();
  assert.deepEqual(seen, ['hide', 'show', 'hide', 'closed']);
});
