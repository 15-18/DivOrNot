'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { AutoScan, panelLook, changed, partlyHidden, listCheck, ritualCheck, watchClosed, AREA, HEIGHT } = require('../main/auto-scan');

const W = 480, H = HEIGHT;
// Кадр: тёмная игра и, если open, пергамент на месте списка с тёмными «строками»
function frame(open, rows = []) {
  const bitmap = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const inside = open && x >= AREA.x0 * H - 4 && x < AREA.x1 * H + 4 && y >= AREA.y0 * H - 4 && y < AREA.y1 * H + 4;
      const dark = inside && rows.some((r) => y >= r && y < r + 5 && x > 40 && x < 100);
      const [r, g, b] = dark ? [70, 60, 45] : inside ? [150, 138, 115] : [45, 40, 38];
      bitmap.set([b, g, r, 255], (y * W + x) * 4);
    }
  }
  return { bitmap, width: W, height: H };
}

test('пергамент на месте списка замечается, игра без списка нет', () => {
  const a = frame(true), b = frame(false);
  assert.equal(panelLook(a.bitmap, W, H).open, true);
  assert.equal(panelLook(b.bitmap, W, H).open, false);
});

test('другой набор строк считается изменением, тот же нет', () => {
  const look = (rows) => { const f = frame(true, rows); return panelLook(f.bitmap, W, H).print; };
  assert.equal(changed(look([50, 80]), look([50, 80])), false);
  assert.equal(changed(look([50, 80]), look([64, 94, 124])), true);
});

function watcher() {
  const log = [];
  let t = 0, current = frame(false), allowed = true, answer = true;
  const auto = new AutoScan({
    capture: async () => current, allowed: () => allowed, now: () => t,
    onList: async () => { log.push('list'); return answer; }, onGone: () => log.push('gone'),
  });
  return { auto, log, step: async (f, n = 1, ms = 700) => { current = f; for (let i = 0; i < n; i++) { t += ms; await auto.tick(); } }, allow: (v) => { allowed = v; }, list: (v) => { answer = v; } };
}

test('список читается один раз после того, как картинка устоялась, и подписи убираются при закрытии', async () => {
  const w = watcher();
  await w.step(frame(false), 3);
  await w.step(frame(true, [50]), 1);
  assert.deepEqual(w.log, []); // первый кадр: окно ещё могло появляться
  await w.step(frame(true, [50]), 5);
  assert.deepEqual(w.log, ['list']);
  await w.step(frame(false), 1);
  assert.deepEqual(w.log, ['list']); // один пустой кадр не считается
  await w.step(frame(false), 2);
  assert.deepEqual(w.log, ['list', 'gone']);
  await w.step(frame(true, [50]), 3);
  assert.deepEqual(w.log, ['list', 'gone', 'list']); // открыли снова
});

test('изменившийся список читается заново, но не чаще паузы', async () => {
  const w = watcher();
  await w.step(frame(true, [50]), 3);
  await w.step(frame(true, [64, 94, 124]), 2);
  assert.deepEqual(w.log, ['list']); // пауза ещё идёт
  await w.step(frame(true, [64, 94, 124]), 4);
  assert.deepEqual(w.log, ['list', 'list']);
});

test('не в игре не смотрит; похожее, но не список, не перечитывается зря и подписей не убирает', async () => {
  const w = watcher();
  w.allow(false);
  await w.step(frame(true), 4);
  assert.deepEqual(w.log, []);
  w.allow(true);
  w.list(false);
  await w.step(frame(true), 40);
  await w.step(frame(false), 3);
  assert.deepEqual(w.log, ['list', 'list', 'list']); // три попытки и всё
});

test('подсказка поверх части списка его не закрывает, а пропавший список закрывает', () => {
  const full = frame(true, [50, 80]);
  const check = listCheck(full);
  assert.ok(check);
  const tip = frame(true, [50, 80]);
  for (let y = 40; y < 100; y++) for (let x = 20; x < 90; x++) tip.bitmap.set([20, 18, 16, 255], (y * W + x) * 4);
  assert.equal(check(tip), true);
  assert.equal(check(frame(false)), false);
  assert.equal(listCheck(frame(false)), null); // на таком снимке списка не опознать: прежние правила
});

test('окно ритуала: закрыто, когда изменились полосы и над сеткой, и под ней', () => {
  const grid = { x: 100, y: 200, cell: 40, cols: 12, rows: 10 }, scale = 0.25;
  const paint = (top, bottom) => {
    const bitmap = new Uint8Array(W * H * 4).fill(40);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((y < 50 && top) || (y >= 150 && bottom)) bitmap.set([x % 8 < 4 ? 200 : 90, 150, 90, 255], (y * W + x) * 4);
    return { bitmap, width: W, height: H };
  };
  const check = ritualCheck(paint(true, true), grid, scale);
  assert.equal(check(paint(true, true)), true);
  assert.equal(check(paint(false, true)), true); // подсказка закрыла верх
  assert.equal(check(paint(false, false)), false);
});

test('закрытие засчитывается по двум кадрам подряд и сообщается один раз', async () => {
  let open = true, gone = 0;
  const w = watchClosed({ capture: async () => ({}), isOpen: () => open, onClosed: () => gone++, interval: 100000 });
  await w.tick();
  open = false; await w.tick();
  open = true; await w.tick();
  open = false; await w.tick();
  assert.equal(gone, 0);
  await w.tick();
  await w.tick();
  assert.equal(gone, 1);
});

test('мерцающий список читается сразу, а не когда замрёт', async () => {
  const w = watcher();
  // половина кадров отличается строкой-двумя: картинка никогда не «замирает»
  for (let i = 0; i < 4; i++) await w.step(frame(true, i % 2 ? [50, 64] : [50]), 1);
  assert.equal(w.log[0], 'list');
});

test('тот же список под подсказкой и другой список различаются', () => {
  const row = (y, name) => ({ y, h: 20, name });
  const before = [row(100, 'a'), row(140, 'b'), row(180, 'c'), row(220, 'd')];
  assert.equal(partlyHidden(before, [row(101, 'a'), row(221, 'd')]), true); // середина закрыта
  assert.equal(partlyHidden(before, [row(100, null), row(220, 'd')]), true);
  assert.equal(partlyHidden(before, [row(100, 'c'), row(140, 'd')]), false); // переброс: на тех же местах другое
  assert.equal(partlyHidden(before, [row(300, 'a'), row(340, 'b')]), false);
  assert.equal(partlyHidden(before, [row(100, 'a'), row(140, 'b'), row(180, 'c')]), false); // одной строки мало, берём новое
});

test('игру свернули: подписи убираются; окно самой программы их не убирает', async () => {
  let inGame = true, other = false, gone = 0;
  const frame = { bitmap: Buffer.alloc(480 * 270 * 4), width: 480, height: 270 };
  for (let i = 0; i < 480 * 270; i++) frame.bitmap.set([130, 150, 170, 255], i * 4);
  const scan = new AutoScan({ capture: async () => frame, allowed: () => inGame, away: () => other, onList: async () => true, onGone: () => gone++ });
  await scan.tick(); await scan.tick();
  assert.equal(scan.shown, true);
  inGame = false;
  await scan.tick(); await scan.tick(); await scan.tick();
  assert.equal(gone, 0);
  other = true;
  await scan.tick(); await scan.tick();
  assert.equal(gone, 1);
  assert.equal(scan.shown, false);
});

test('выключили, пока список читался: прочитанное убирается', async () => {
  let finish, gone = 0;
  const frame = { bitmap: Buffer.alloc(480 * 270 * 4), width: 480, height: 270 };
  for (let i = 0; i < 480 * 270; i++) frame.bitmap.set([130, 150, 170, 255], i * 4);
  const scan = new AutoScan({ capture: async () => frame, allowed: () => true, onList: () => new Promise((r) => { finish = r; }), onGone: () => gone++ });
  await scan.tick();
  const reading = scan.tick();
  await new Promise((r) => setImmediate(r));
  scan.stop();
  finish(true);
  await reading;
  assert.equal(gone, 1);
  assert.equal(scan.shown, false);
});

test('из испорченного файла язык не берётся', () => {
  const { rememberLanguage } = require('../src/reward-scan');
  assert.equal(rememberLanguage('ru'), 'ru');
  assert.equal(rememberLanguage('en'), 'en');
  for (const bad of ['мусор', '', null, 'toString']) assert.equal(rememberLanguage(bad), null);
});

function hiding(answer = () => true) {
  const log = [];
  let t = 0, cur = frame(false);
  const auto = new AutoScan({
    capture: async () => cur, allowed: () => true, now: () => t,
    onList: async () => { log.push('list'); return answer(); }, onGone: () => log.push('gone'), hide: () => log.push('hide'), show: () => log.push('show'),
  });
  return { auto, log, step: async (f, n = 1) => { cur = f; for (let i = 0; i < n; i++) { t += 700; await auto.tick(); } } };
}
const manyRows = (shift) => Array.from({ length: 8 }, (_, i) => 40 + i * 12 + shift);

test('окно закрылось: подписи прячутся с первого кадра, возвращаются, если кадр был случайным, а со второго убираются', async () => {
  const w = hiding();
  await w.step(frame(true, manyRows(0)), 4);
  assert.deepEqual(w.log, ['list']);
  await w.step(frame(false), 1);
  assert.deepEqual(w.log, ['list', 'hide']);
  await w.step(frame(true, manyRows(0)), 1);
  assert.deepEqual(w.log, ['list', 'hide', 'show']);
  await w.step(frame(false), 2);
  assert.deepEqual(w.log, ['list', 'hide', 'show', 'hide', 'gone']);
});

test('открыли другой список: прежние подписи прячутся сразу, читается он без паузы', async () => {
  const w = hiding();
  await w.step(frame(true, manyRows(0)), 4);
  assert.deepEqual(w.log, ['list']);
  await w.step(frame(true, manyRows(6)), 1); // с прошлого чтения прошло меньше паузы
  assert.deepEqual(w.log, ['list', 'hide', 'list', 'show']);
  await w.step(frame(true, manyRows(6)), 3);
  assert.deepEqual(w.log, ['list', 'hide', 'list', 'show']); // тот же список не перечитывается
});

test('вместо списка стало что-то похожее на пергамент, но не список: подписи убираются совсем', async () => {
  let answer = true;
  const w = hiding(() => answer);
  await w.step(frame(true, manyRows(0)), 4);
  answer = false;
  await w.step(frame(true, manyRows(6)), 1);
  assert.deepEqual(w.log, ['list', 'hide', 'list', 'gone']);
});

test('небольшое изменение списка (подсветка строки) подписей не прячет', async () => {
  const w = hiding();
  await w.step(frame(true, manyRows(0)), 4);
  await w.step(frame(true, [...manyRows(0), 140]), 3);
  assert.ok(!w.log.includes('hide'));
});
