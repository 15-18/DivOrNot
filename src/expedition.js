'use strict';
// Маршрут взрывчатки во время игры: по кадрам копится общая карта экспедиции, считается маршрут и пересчитывается в
// точки на экране. Работает на уменьшенной копии экрана высотой HEIGHT: под неё сняты образцы значков и заданы размеры.

const M = require('../public/expedition-map');
const R = require('../public/route');
const ICONS = require('./expedition-icons.json');

const HEIGHT = 720;
// Радиус взрыва измерен по видео, число зарядов читается с экрана (count здесь на случай, если не прочиталось),
// дальность установки пока предположительная. range и blast в точках кадра по ширине.
const PARAMS = { range: 90, blast: 38, count: 15 };
const FAINT = ['chest', 'mystery'];
const MOVED = 3; // карта сдвинулась сильнее: персонаж бежит, рисовать поверх неё нечего
const NEW_PLACE = 4; // сдвиг больше этого: кадр с другого места и подтверждает значки
const LOST = 3; // столько кадров подряд карта не совпала с собранной: это уже другая карта
const MARK = 13; // половина стороны места, закрытого своим номером на экране: там значки не ищутся

const templates = ICONS.map((i) => M.template(i.type, { width: i.size, height: i.size, data: Buffer.from(i.data, 'base64') }, i.size >> 1, i.size >> 1, i.size, i.minScore));

// Интерфейс игры, под которым карты нет. width: ширина кадра высотой HEIGHT
const hud = (width) => [
  { x: 0, y: 0, w: 345, h: 105 }, // значки эффектов
  { x: width - 240, y: 0, w: 240, h: 255 }, // задания
  { x: 0, y: 520, w: 340, h: 200 }, // жизни и фляги
  { x: width - 340, y: 620, w: 340, h: 100 }, // умения и мана
  { x: width - 480, y: 590, w: 140, h: 130 }, // кнопка взрывчатки со счётчиком
  { x: 340, y: 640, w: width - 680, h: 80 },
];

const apart = (a, b) => Math.hypot(a.dx - b.dx, a.dy - b.dy);

class Session {
  constructor({ plan = R.planRoute } = {}) {
    this.plan = plan;
    this.reset();
  }

  reset() {
    this.map = [];
    this.shift = null; // где лежал прошлый кадр
    this.counted = null; // с какого места значки подтверждались в последний раз
    this.lost = 0;
    this.route = null; // { charges, start, total, key }, в точках общей карты
    this.covered = []; // где на экране стоят номера прошлого кадра
    this.count = null; // сколько зарядов всего, по счётчику
    this.placing = false; // уже ставят: маршрут не меняется
  }

  // Показание счётчика зарядов. Меньше прежнего: начали ставить; снова столько же или больше: отменили
  setCount(n) {
    if (this.count == null || n >= this.count) { this.count = n; this.placing = false; }
    else this.placing = true;
  }

  // shot: кадр высотой HEIGHT, точки BGRA → { visible, moving, remnants, points: [{ x, y }], start, … } в точках кадра
  add(shot) {
    const markers = M.detectMarkers(shot, templates, { skip: [...hud(shot.width), ...this.covered] });
    let shift = M.locate(this.map, markers, { faint: FAINT });
    if (!shift) {
      const clear = markers.filter((m) => !FAINT.includes(m.type)).length;
      if (!this.map.length || clear < 4 || ++this.lost < LOST) { this.covered = []; return { visible: false }; }
      this.reset(); // значков много, а с прежней картой не сходятся: это новая карта
      shift = M.locate(this.map, markers, { faint: FAINT });
    }
    this.lost = 0;
    const moving = !this.shift || apart(shift, this.shift) > MOVED;
    const grow = !this.counted || apart(shift, this.counted) > NEW_PLACE;
    M.addFrame(this.map, markers, shift, { grow });
    if (grow) this.counted = shift;
    this.shift = shift;

    const known = M.confirmed(this.map, { faint: FAINT });
    const remnants = known.filter((m) => m.type === 'remnant').length;
    // игрок всегда в середине экрана: отсюда и начинается цепочка, пока заряды не начали ставить
    const player = { x: shot.width / 2 + shift.dx, y: shot.height / 2 + shift.dy };
    // реликвии бывают только в экспедиции: без них это не она (или их ещё не видно)
    if (remnants >= 2 && !moving && !(this.placing && this.route)) {
      const count = this.count || PARAMS.count;
      const key = [known.length, remnants, count, Math.round(player.x / 30), Math.round(player.y / 30)].join();
      if (!this.route || this.route.key !== key) {
        const { charges, total } = this.plan(known, { start: player, count, range: PARAMS.range, blast: PARAMS.blast });
        this.route = { key, charges, total, start: player };
      }
    }

    const onScreen = (p) => ({ x: p.x - shift.dx, y: p.y - shift.dy });
    const route = remnants >= 2 ? this.route : null;
    const points = route ? route.charges.map(onScreen) : [];
    this.covered = moving ? [] : points.map((p) => ({ x: p.x - MARK, y: p.y - MARK, w: MARK * 2, h: MARK * 2 }));
    return {
      visible: true, moving, remnants, found: known.length, points,
      start: route ? onScreen(route.start) : null,
      count: this.count || PARAMS.count, countRead: this.count != null, placing: this.placing,
      blast: PARAMS.blast, tilt: R.TILT,
    };
  }
}

// ---------- счётчик зарядов ----------
// Число над кнопкой взрывчатки справа внизу. width, height: полный снимок экрана
function counterBox(width, height) {
  const k = height / 1080;
  return { x: Math.round(width - 662 * k), y: Math.round(height - 162 * k), width: Math.round(52 * k), height: Math.round(44 * k) };
}

// Windows плохо читает мелкое светлое число на тёмном, особенно однозначное. Поэтому из вырезки берутся только сами
// цифры, делаются чёрными на белом и повторяются несколько раз в ряд. bitmap: точки BGRA (цифры белые, порядок цветов
// не важен) → { data, width, height } или null, если светлого числа там нет
function digitsImage(bitmap, width, height, { size = 48, copies = 3 } = {}) {
  const gray = (x, y) => { const k = (y * width + x) * 4; return Math.min(bitmap[k], bitmap[k + 1], bitmap[k + 2]); };
  const mx = Math.round(width * 0.08), my = Math.round(height * 0.08); // по краям рамка кнопки
  let max = 0;
  for (let y = my; y < height - my; y++) for (let x = mx; x < width - mx; x++) max = Math.max(max, gray(x, y));
  if (max < 110) return null;
  const level = max * 0.55;
  let x0 = width, x1 = -1, y0 = height, y1 = -1;
  for (let y = my; y < height - my; y++) {
    for (let x = mx; x < width - mx; x++) {
      if (gray(x, y) <= level) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  if (h < 5 || w > h * 3 || h < height * 0.12) return null; // блик или кусок интерфейса, а не число
  const k = size / h, dw = Math.round(w * k), gap = Math.round(size * 0.6), pad = Math.round(size * 0.5);
  const out = { width: pad * 2 + dw * copies + gap * (copies - 1), height: size + pad * 2 };
  out.data = Buffer.alloc(out.width * out.height * 4, 255);
  const at = (x, y) => gray(Math.min(x1 + 1, Math.max(x0 - 1, x)), Math.min(y1 + 1, Math.max(y0 - 1, y)));
  for (let y = 0; y < size; y++) {
    const sy = y0 + (y + 0.5) / k - 0.5, iy = Math.floor(sy), fy = sy - iy;
    for (let x = 0; x < dw; x++) {
      const sx = x0 + (x + 0.5) / k - 0.5, ix = Math.floor(sx), fx = sx - ix;
      const g = (at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy) + (at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy;
      const v = Math.round(255 - 255 * Math.min(1, Math.max(0, (g - level * 0.6) / (max - level * 0.6))));
      for (let c = 0; c < copies; c++) out.data.fill(v, ((y + pad) * out.width + pad + c * (dw + gap) + x) * 4, ((y + pad) * out.width + pad + c * (dw + gap) + x) * 4 + 3);
    }
  }
  return out;
}

// Распознанный текст (число, повторённое трижды) → число зарядов или null. Берётся только то, что прочиталось одинаково
// хотя бы дважды и похоже на небольшое число
function parseCount(text) {
  const clean = String(text || '').replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').trim();
  let parts = clean.split(/\s+/);
  const all = parts.join('');
  if (parts.length < 3 && all.length % 3 === 0 && all.length) parts = [0, 1, 2].map((i) => all.slice((i * all.length) / 3, ((i + 1) * all.length) / 3));
  const good = parts.filter((p) => /^\d{1,2}$/.test(p) && +p > 0 && +p <= 60);
  const best = good.find((p) => good.filter((q) => q === p).length >= 2);
  return best ? +best : null;
}

module.exports = { Session, counterBox, digitsImage, parseCount, HEIGHT, PARAMS };
