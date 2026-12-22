const test = require('node:test');
const assert = require('node:assert/strict');
const ICONS = require('../src/expedition-icons.json');
const { Session, counterBox, digitsImage, parseCount } = require('../src/expedition');
const { ExpeditionRoute } = require('../main/expedition-route');

// кадр 1280x720: тёмный фон и значки из образцов в заданных местах карты, сдвинутой на (dx, dy)
const PLACES = [['remnant', 500, 300], ['remnant', 640, 250], ['remnant', 760, 420], ['reward', 560, 420], ['poi', 700, 300], ['reward', 450, 380], ['glow', 800, 320]];
function frame(dx = 0, dy = 0, places = PLACES) {
  const width = 1280, height = 720, data = Buffer.alloc(width * height * 4, 30);
  for (const [type, x, y] of places) {
    const icon = ICONS.find((i) => i.type === type), px = Buffer.from(icon.data, 'base64');
    for (let row = 0; row < icon.size; row++) px.copy(data, ((y - dy - 4 + row) * width + x - dx - 4) * 4, row * icon.size * 4, (row + 1) * icon.size * 4);
  }
  return { data, width, height };
}

test('маршрут появляется, когда значки увидены с двух мест и персонаж остановился', () => {
  const s = new Session();
  assert.equal(s.add(frame()).points.length, 0); // первый кадр: неизвестно, стоит ли персонаж
  assert.equal(s.add(frame()).points.length, 0); // стоит на месте: значки не подтверждены
  const moving = s.add(frame(20, 10));
  assert.equal(moving.moving, true);
  const still = s.add(frame(20, 10));
  assert.equal(still.moving, false);
  assert.equal(still.remnants, 3);
  assert.ok(still.points.length >= 1);
  assert.deepEqual(still.start, { x: 640, y: 360 }); // персонаж в середине экрана
});

test('пока ставят заряды, маршрут не меняется, только едет вместе с картой', () => {
  let calls = 0;
  const s = new Session({ plan: () => { calls++; return { charges: [{ x: 600, y: 300 }], total: 1 }; } });
  s.add(frame()); s.add(frame(20, 0)); s.add(frame(20, 0));
  assert.equal(calls, 1);
  s.setCount(12);
  s.setCount(11); // поставили заряд
  const view = s.add(frame(100, 0));
  s.add(frame(100, 0));
  assert.equal(calls, 1);
  assert.equal(view.placing, true);
  assert.deepEqual(view.points, [{ x: 500, y: 300 }]); // точка общей карты минус сдвиг кадра
  s.setCount(12); // отменили
  s.add(frame(100, 0));
  assert.equal(calls, 2);
});

test('без реликвий это не экспедиция: маршрута нет', () => {
  const s = new Session();
  const places = PLACES.filter(([type]) => type !== 'remnant');
  for (const dx of [0, 20, 20]) assert.equal(s.add(frame(dx, 0, places)).points.length, 0);
});

test('совсем другая карта: после нескольких кадров собранная забывается', () => {
  const s = new Session();
  s.add(frame()); s.add(frame(20, 0)); s.setCount(9);
  const other = [['remnant', 300, 200], ['remnant', 900, 500], ['reward', 420, 480], ['poi', 1000, 220], ['reward', 610, 180]];
  assert.equal(s.add(frame(0, 0, other)).visible, false);
  assert.equal(s.add(frame(0, 0, other)).visible, false);
  assert.equal(s.add(frame(0, 0, other)).visible, true);
  assert.equal(s.count, null);
});

test('счётчик зарядов: место на экране и разбор числа', () => {
  const box = counterBox(1920, 1080);
  assert.ok(box.x <= 1290 && box.x + box.width >= 1290 && box.y <= 932 && box.y + box.height >= 932);
  const wide = counterBox(3440, 1440);
  assert.ok(wide.x + wide.width <= 3440 && wide.y + wide.height <= 1440);
  assert.equal(parseCount('15 15 15'), 15);
  assert.equal(parseCount('1O 1O 1O'), 10);
  assert.equal(parseCount('999'), 9);
  assert.equal(parseCount('20 2020'), 20);
  for (const bad of ['', '15', '0 0 0', '99 99 99', 'ooo', '15 20 12']) assert.equal(parseCount(bad), null, bad);
});

test('из вырезки счётчика берутся только цифры, чёрными на белом и трижды', () => {
  const width = 52, height = 44, crop = Buffer.alloc(width * height * 4, 20);
  assert.equal(digitsImage(crop, width, height), null); // пусто
  for (let y = 15; y < 30; y++) for (let x = 24; x < 30; x++) crop.fill(235, (y * width + x) * 4, (y * width + x) * 4 + 3);
  const out = digitsImage(crop, width, height, { size: 30 });
  const dark = (x) => { for (let y = 0; y < out.height; y++) if (out.data[(y * out.width + x) * 4] < 100) return true; return false; };
  let groups = 0;
  for (let x = 0, was = false; x < out.width; x++) { const is = dark(x); if (is && !was) groups++; was = is; }
  assert.equal(groups, 3);
});

test('цикл: рисует маршрут, стоя на месте, прячет на бегу и без игры, выключается', async () => {
  const log = [];
  let view = { visible: true, moving: false, remnants: 2, points: [{ x: 1, y: 2 }] }, allowed = true;
  const posted = [];
  const worker = () => {
    const handlers = {};
    return { on: (name, fn) => { handlers[name] = fn; }, unref() {}, terminate() { log.push('terminate'); }, postMessage: (m) => { posted.push(m); if (m.id) setImmediate(() => handlers.message({ id: m.id, view })); } };
  };
  const route = new ExpeditionRoute({ capture: async () => ({}), readCount: async () => 14, allowed: () => allowed, show: async () => log.push('show'), hide: () => log.push('hide'), worker, now: () => 0 });
  await route.tick();
  assert.deepEqual(log, ['show']);
  assert.deepEqual(posted.at(-1), { count: 14 });
  view = { ...view, moving: true };
  await route.tick();
  assert.equal(log.at(-1), 'hide');
  allowed = false;
  await route.tick();
  assert.equal(log.at(-1), 'hide');
  route.stop();
  assert.ok(log.includes('terminate'));
});

test('цикл: без экспедиции на экране смотрит реже', async () => {
  let time = 0, captured = 0;
  const worker = () => {
    const handlers = {};
    return { on: (name, fn) => { handlers[name] = fn; }, unref() {}, terminate() {}, postMessage: (m) => setImmediate(() => handlers.message({ id: m.id, view: { visible: false } })) };
  };
  const route = new ExpeditionRoute({ capture: async () => { captured++; return {}; }, readCount: async () => null, allowed: () => true, show: async () => {}, hide: () => {}, worker, now: () => time });
  for (time = 0; time <= 3000; time += 600) await route.tick();
  assert.equal(captured, 2);
  route.stop();
});
