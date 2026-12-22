'use strict';
const Ritual = require('../public/ritual');
const { listFramed } = require('./list-anchor');

// Окна наград на экране: когда открылся список экспедиции или окно ритуала (автопоказ) и когда окно закрылось (подписи держатся
// ровно пока оно открыто). Автопоказ: замечает, что открылся список наград экспедиции. Он всегда стоит в одном месте слева,
// поэтому сначала смотрится только это место на маленькой копии экрана (рамка окна, list-anchor.js, и цвет пергамента),
// а текст читается, лишь когда список появился или изменился. Работает только по настройке и только пока активна игра; игре ничего не шлёт.

// Место внутри списка в долях высоты экрана. Подписи программы (правее и выше) сюда не попадают.
const AREA = { x0: 0.04, x1: 0.47, y0: 0.13, y1: 0.66 };
const CELL = 4; // сторона клетки отпечатка в точках маленькой копии
const HEIGHT = 270; // высота маленькой копии экрана
const WARM_SHARE = 0.8, LUMA = 85; // пергамент: не меньше такой доли тёплых точек и такая средняя яркость
const DIFF = 12, DIFF_SHARE = 0.03; // список изменился: столько клеток стали заметно другими
const BIG_SHARE = 0.1; // так сильно картинка меняется, только когда список другой: читаем, даже если она не замерла
const STALE = 0.15; // так сильно меняется мелкая сетка места списка (FINE, ниже), когда список другой или закрыт
const LOOK_AGAIN = 60; // мс: так скоро смотрим второй раз, когда окно только появилось (один случайный кадр читать не стоит)
const TRIES = 3; // не прочитался (окно ещё появлялось, что-то его закрывало): пробуем ещё, но не бесконечно
// уже открытый список не считается закрытым из-за всплывающей подсказки поверх его части
const STILL_WARM = 0.5, STILL_LUMA = 70;
const GONE_SHARE = 0.35; // окно ритуала закрыто: столько клеток его рамки стали другими

// bitmap: точки BGRA. → { open: похоже на пергамент, stillOpen: то же с запасом, print: средняя яркость по клеткам }
function panelLook(bitmap, width, height) {
  const x0 = Math.round(AREA.x0 * height), x1 = Math.min(width, Math.round(AREA.x1 * height));
  const y0 = Math.round(AREA.y0 * height), y1 = Math.round(AREA.y1 * height);
  if (x1 - x0 < CELL || y1 - y0 < CELL) return { open: false, stillOpen: false, print: [] };
  const print = [];
  let warm = 0, sum = 0, n = 0;
  for (let cy = y0; cy + CELL <= y1; cy += CELL) {
    for (let cx = x0; cx + CELL <= x1; cx += CELL) {
      let cell = 0;
      for (let y = cy; y < cy + CELL; y++) {
        for (let x = cx; x < cx + CELL; x++) {
          const k = (y * width + x) * 4, b = bitmap[k], g = bitmap[k + 1], r = bitmap[k + 2];
          const l = (r + g + b) / 3;
          cell += l; sum += l; n++;
          if (r >= 55 && r <= 230 && r >= g - 3 && g >= b - 3 && r - b >= 4 && r - b <= 70) warm++;
        }
      }
      print.push(cell / (CELL * CELL));
    }
  }
  return { open: warm / n >= WARM_SHARE && sum / n >= LUMA, stillOpen: warm / n >= STILL_WARM && sum / n >= STILL_LUMA, print };
}

// какая доля клеток двух отпечатков заметно отличается (1, если сравнивать нечего)
function diffShare(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return 1;
  let n = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > DIFF) n++;
  return n / a.length;
}

function changed(a, b, share = DIFF_SHARE) {
  return diffShare(a, b) > share;
}

// Место списка мелкими клетками: по нему видно, что список уже другой, даже когда крупные клетки почти не отличаются
const listPrint = (frame) => regionPrint(frame, { x: AREA.x0 * frame.height, y: AREA.y0 * frame.height, w: (AREA.x1 - AREA.x0) * frame.height, h: (AREA.y1 - AREA.y0) * frame.height }, FINE);

// средняя яркость по клеткам прямоугольника кадра
function regionPrint({ bitmap, width, height }, box, size = CELL) {
  const out = [];
  const x1 = Math.min(width, Math.round(box.x + box.w)), y1 = Math.min(height, Math.round(box.y + box.h));
  for (let cy = Math.max(0, Math.round(box.y)); cy + size <= y1; cy += size) {
    for (let cx = Math.max(0, Math.round(box.x)); cx + size <= x1; cx += size) {
      let cell = 0;
      for (let y = cy; y < cy + size; y++) for (let x = cx; x < cx + size; x++) { const k = (y * width + x) * 4; cell += bitmap[k] + bitmap[k + 1] + bitmap[k + 2]; }
      out.push(cell / (size * size * 3));
    }
  }
  return out;
}

// Проверки «окно ещё открыто» по кадру, с которого читались награды. Возвращают функцию (кадр) → boolean или null,
// если на этом кадре окно не опознать.
function listCheck(reference) {
  if (listFramed(reference)) return listFramed; // рамка узнана: закрытие видно точно, даже если под окном бежевая земля
  return panelLook(reference.bitmap, reference.width, reference.height).open ? (f) => panelLook(f.bitmap, f.width, f.height).stillOpen : null;
}

// grid: сетка ритуала в точках полного снимка; scale: во сколько раз кадр меньше него. Смотрятся полосы над и под
// сеткой (там нет ни предметов, ни подписей программы); подсказка предмета не закрывает обе сразу
function ritualCheck(reference, grid, scale) {
  const c = grid.cell * scale, x = grid.x * scale, y = grid.y * scale, w = grid.cols * c;
  const boxes = [{ x, y: y - 1.8 * c, w, h: 1.6 * c }, { x, y: y + grid.rows * c + 0.2 * c, w, h: 1.6 * c }];
  const before = boxes.map((b) => regionPrint(reference, b));
  if (before.every((p) => p.length < 8)) return null;
  return (f) => boxes.some((b, i) => before[i].length >= 8 && !changed(before[i], regionPrint(f, b), GONE_SHARE));
}

// Новое чтение это тот же список, часть которого чем-то закрыта (всплывающей подсказкой): строк заметно меньше, и каждая
// уже стояла на том же месте с той же наградой. Другой список (переброс рун, другая реликвия) так не выглядит.
// Строки: { y, h, name }, name null у неузнанной
function partlyHidden(before, after) {
  return after.length < before.length - 1 && after.every((r) => before.some((b) => Math.abs(b.y - r.y) <= r.h / 2 && (!r.name || !b.name || b.name === r.name)));
}

// Смотрит, пока окно не закроется (два кадра подряд), и один раз вызывает onClosed. → { stop() }
// onMiss: на кадре окна нет (ещё не решено), onBack: снова есть, кадр был случайным
function watchClosed({ capture, isOpen, onClosed, onMiss = () => {}, onBack = () => {}, interval = 500 }) {
  let closed = 0, busy = false, done = false;
  const stop = () => { done = true; clearInterval(timer); };
  const tick = async () => {
    if (busy || done) return;
    busy = true;
    try {
      const frame = await capture();
      if (done || !frame) return;
      if (isOpen(frame)) {
        if (closed) onBack();
        closed = 0;
      } else if (++closed >= 2) { stop(); onClosed(); }
      else onMiss();
    } catch (e) {
      console.error('close watch:', e.message);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, interval);
  if (timer.unref) timer.unref();
  return { stop, tick };
}

// Есть ли на маленькой копии экрана два огонька свечей далеко друг от друга в нижней части. Это только повод посмотреть
// внимательнее. → { mid, print: отпечаток середины между ними (окно стоит неподвижно, а игровой мир за огнями движется) }
// или null. last: mid прошлого взгляда; огни мерцают, и пока середина почти та же, смотрится то же место
function candleLook({ bitmap, width, height }, last = null) {
  const xs = [];
  for (let y = Math.round(height * 0.55); y < Math.round(height * 0.95); y++) {
    for (let x = 0; x < width; x++) if (Ritual.isFlame(bitmap, (y * width + x) * 4)) xs.push(x);
  }
  if (xs.length < 8) return null;
  xs.sort((a, b) => a - b);
  // одиночные яркие точки по краям не в счёт
  const skip = Math.floor(xs.length * 0.03), lo = xs[skip], hi = xs[xs.length - 1 - skip];
  if (hi - lo < height * 0.45 || hi - lo > height * 1.1) return null;
  const near = (x) => xs.filter((v) => Math.abs(v - x) <= height * 0.12).length;
  if (near(lo) < 4 || near(hi) < 4) return null;
  const seen = Math.round((lo + hi) / 2);
  const mid = last != null && Math.abs(seen - last) <= height * 0.04 ? last : seen;
  return { mid, print: regionPrint({ bitmap, width, height }, { x: mid - height * 0.24, y: height * 0.24, w: height * 0.48, h: height * 0.36 }) };
}

// Полоса над сеткой ритуала: заголовок и счётчик дани. Подписи программы туда не попадают, а меняется она, когда дань
// потрачена: покупка, откладывание, новый набор наград
const tributeBox = (grid, scale) => ({ x: grid.x * scale, y: (grid.y - 1.8 * grid.cell) * scale, w: grid.cols * grid.cell * scale, h: 1.6 * grid.cell * scale });
const SPENT = 0.004, FINE = 2; // столько мелких клеток полосы меняются вместе с числом дани (даже с одной цифрой)
const COVERED = 0.3; // а столько, только когда полосу чем-то закрыли: подсказкой, окном

// Автопоказ в ритуале: заметил окно, подписал цены, держит их, пока окно открыто, и читает заново, когда потрачена дань.
// onOpen() → Promise<{ grid, scale, key } | null>: внимательно посмотреть на экран и, если это окно ритуала, подписать;
// scale: во сколько раз маленькая копия меньше снимка, на котором найдена сетка; key: что подписано
class RitualAuto {
  constructor({ capture, allowed, onOpen, onGone, hide = () => {}, show = () => {}, away = () => false, interval = 700, pause = 3000, now = Date.now }) {
    Object.assign(this, { capture, allowed, onOpen, onGone, hide, show, away, interval, pause, now });
    this.generation = 0;
    this.timer = null;
    this.busy = false;
    this._reset();
  }

  _reset() {
    this.seen = null; // отпечаток прошлого взгляда
    this.mid = null; // где между огнями смотрели в прошлый раз
    this.shown = null; // { isOpen, box, spent, key } пока окно подписано
    this.closed = 0;
    this.hid = false; // подписи спрятаны: окно, возможно, закрылось
    this.left = 0;
    this.after = 0; // раньше этого времени заново внимательно не смотреть
    this.tries = 0; // сколько раз подряд на этой картине окна не оказалось: смотрим всё реже
  }

  start() {
    if (this.timer) return;
    this._arm();
  }

  _arm() {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick().catch((e) => console.error('ritual auto:', e.message)), this.interval);
    if (this.timer.unref) this.timer.unref();
  }

  // как часто смотреть на экран (мс): реже, когда снимок экрана дорогой
  pace(ms) {
    this.interval = ms;
    if (this.timer) this._arm();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    clearTimeout(this.soon);
    this.generation++;
    if (this.shown) this.onGone();
    this._reset();
  }

  async tick() {
    if (this.busy) return;
    if (!this.allowed()) {
      if (this.shown && this.away() && ++this.left >= 2) { this.onGone(); this._reset(); }
      return;
    }
    this.left = 0;
    this.busy = true;
    try {
      const frame = await this.capture();
      if (!frame || !this.allowed()) return;
      if (this.shown) await this._watch(frame);
      else await this._search(frame);
    } finally {
      this.busy = false;
    }
  }

  async _search(frame) {
    const look = candleLook(frame, this.mid);
    if (!look) { this.seen = this.mid = null; this.tries = 0; this.after = 0; return; }
    const { print } = look;
    const first = !this.seen;
    const still = !first && look.mid === this.mid && !changed(this.seen, print, BIG_SHARE);
    if (!still) { this.tries = 0; this.after = 0; }
    this.seen = print;
    this.mid = look.mid;
    if (first && this.timer) { // окно только появилось: смотрим ещё раз сразу, не дожидаясь следующего раза
      clearTimeout(this.soon);
      this.soon = setTimeout(() => this.tick().catch((e) => console.error('ritual auto:', e.message)), LOOK_AGAIN);
    }
    if (still && this.now() >= this.after) await this._read(frame);
  }

  async _watch(frame) {
    const { isOpen, box, spent } = this.shown;
    if (!isOpen(frame)) {
      if (!this.hid) { this.hid = true; this.hide(); } // не ждём второго кадра
      if (++this.closed >= 2) { this.onGone(); this._reset(); }
      return;
    }
    if (this.hid) { this.hid = false; this.show(); } // кадр был случайным
    this.closed = 0;
    const now = regionPrint(frame, box, FINE);
    if (!changed(spent, now, SPENT) || changed(spent, now, COVERED)) { this.seen = null; return; }
    // число ещё может меняться на глазах: читаем, когда полоса замерла
    const still = !!this.seen && !changed(this.seen, now, SPENT);
    this.seen = now;
    if (still && this.now() >= this.after) await this._read(frame);
  }

  // frame: копия экрана, снятая до того, как поверх окна появились новые подписи
  async _read(frame) {
    const generation = this.generation;
    const found = await this.onOpen();
    if (generation !== this.generation) { if (found) this.onGone(); return; } // автопоказ выключили, пока читали
    if (!found) {
      this.after = this.now() + this.pause * 2 ** Math.min(this.tries++, 3);
      return;
    }
    // перечитали, а подписи те же: полосу меняет что-то другое, и смотреть на это можно реже
    if (this.shown && found.key != null && found.key === this.shown.key) this.after = this.now() + this.pause * 2 ** Math.min(this.tries++, 3);
    else { this.tries = 0; this.after = 0; }
    const isOpen = ritualCheck(frame, found.grid, found.scale);
    const box = tributeBox(found.grid, found.scale);
    this.seen = null;
    this.shown = isOpen ? { isOpen, box, spent: regionPrint(frame, box, FINE), key: found.key } : null;
    if (!isOpen) this.after = this.now() + this.pause;
  }
}

class AutoScan {
  // capture() → { bitmap, width, height }; allowed() → можно ли смотреть сейчас (игра активна);
  // onList() → Promise<boolean>: прочитать и показать, true если это действительно список; onGone() убирает подписи;
  // away() → перед пользователем другая программа (не игра и не окна самой программы)
  // hide() и show() прячут подписи на время и возвращают: список закрылся или стал другим, а решение ещё не принято
  constructor({ capture, allowed, onList, onGone, hide = () => {}, show = () => {}, away = () => false, interval = 700, pause = 2500, retry = 3000, now = Date.now }) {
    Object.assign(this, { capture, allowed, onList, onGone, hide, show, away, interval, pause, retry, now });
    this.generation = 0; // растёт при выключении: чтение, начатое раньше, уже никому не нужно
    this.timer = null;
    this.busy = false;
    this._reset();
  }

  _reset() {
    this.seen = null; // отпечаток прошлого взгляда
    this.failed = 0; // сколько раз подряд список не прочитался
    this.read = null; // отпечаток уже прочитанного списка
    this.readFine = null; // он же мелкими клетками
    this.shown = false;
    this.hidden = false; // подписи спрятаны, пока решается, тот ли это список
    this.stale = false; // список уже другой: прежние подписи не нужны
    this.anchored = false; // при чтении списка была видна рамка окна: тогда открыт он или закрыт, решает только она
    this.firstAt = 0; // когда список заметили впервые
    this.closed = 0;
    this.left = 0; // сколько раз подряд впереди была другая программа
    this.after = 0; // раньше этого времени заново не читать
  }

  start() {
    if (this.timer) return;
    this._arm();
  }

  _arm() {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick().catch((e) => console.error('auto scan:', e.message)), this.interval);
    if (this.timer.unref) this.timer.unref();
  }

  // как часто смотреть на экран (мс): реже, когда снимок экрана дорогой
  pace(ms) {
    this.interval = ms;
    if (this.timer) this._arm();
  }

  stop() {
    clearInterval(this.timer);
    clearTimeout(this.soon);
    this.timer = null;
    this.generation++;
    if (this.shown) this.onGone();
    this._reset();
  }

  async tick() {
    if (this.busy) return;
    if (!this.allowed()) {
      // игру свернули: подписи не должны висеть поверх других программ. Окна самой программы (цена предмета) не в счёт
      if (this.shown && this.away() && ++this.left >= 2) { this.onGone(); this._reset(); }
      return;
    }
    this.left = 0;
    this.busy = true;
    try {
      const frame = await this.capture();
      if (!frame || !this.allowed()) return;
      const look = panelLook(frame.bitmap, frame.width, frame.height);
      const { print } = look;
      const framed = listFramed(frame);
      // рамки нет там, где она была при чтении: окно закрыто, какого бы цвета ни было то, что под ним
      const present = this.shown ? (this.anchored ? framed : look.stillOpen) : framed || look.open;
      if (!present) {
        this.seen = null;
        if (this.shown && !this.hidden) { this.hidden = true; this.hide(); } // не ждём второго кадра: подписи уже ни к чему
        if (++this.closed < 2) return; // один кадр мог быть случайным: вспышка, затемнение
        if (this.shown) this.onGone();
        this._reset();
        return;
      }
      this.closed = 0;
      // список другой (или закрыт, а под ним похожая земля): прежние цены стоят не на тех местах
      let fine = null, different = false;
      if (this.shown && this.readFine) {
        fine = listPrint(frame);
        different = diffShare(this.readFine, fine) > STALE;
        if (different && !this.hidden) { this.hidden = true; this.hide(); }
        if (different && !this.stale) this.firstAt = this.now(); // для журнала: с этого момента ждём новых цен
        this.stale = this.stale || different;
      }
      if (this.hidden && !this.stale) { this.hidden = false; this.show(); } // кадр был случайным
      const first = this.seen === null;
      if (first) this.firstAt = this.now();
      const still = !changed(this.seen, print);
      this.seen = print;
      if (first) { // окно только появилось: смотрим ещё раз сразу, не дожидаясь следующего раза
        clearTimeout(this.soon);
        if (this.timer) this.soon = setTimeout(() => this.tick().catch((e) => console.error('auto scan:', e.message)), LOOK_AGAIN);
        return;
      }
      if (this.now() < this.after && !this.stale) return;
      // в живой игре список может мерцать и под мышью подсвечиваться, поэтому в первый раз не ждём, пока картинка замрёт
      if (this.read && !this.stale) {
        const again = !this.shown && this.failed < TRIES;
        if (!again && !(changed(this.read, print) && (still || changed(this.read, print, BIG_SHARE)))) return;
      }
      this.read = print;
      fine = fine || listPrint(frame);
      const generation = this.generation;
      const list = await this.onList({ waited: this.now() - this.firstAt, framed });
      if (generation !== this.generation) { if (list) this.onGone(); return; } // автопоказ выключили, пока список читался
      this.after = this.now() + (list ? this.pause : this.retry);
      this.failed = list ? 0 : this.failed + 1;
      if (list) {
        this.shown = true;
        this.anchored = framed;
        this.readFine = fine;
        this.stale = false;
        if (this.hidden) { this.hidden = false; this.show(); }
      } else if (this.shown && this.stale) { // там уже не список: прежние подписи убираем совсем
        this.onGone();
        this._reset();
        this.read = print; // тот же вид не перечитывается зря
      }
    } finally {
      this.busy = false;
    }
  }
}

module.exports = { AutoScan, RitualAuto, candleLook, regionPrint, panelLook, changed, diffShare, partlyHidden, listCheck, ritualCheck, watchClosed, AREA, HEIGHT };
