'use strict';
// Подписи наград убираются, когда курсор уходит от списка: окно наград обычно закрывают, отведя мышь к крестику.
// Пока курсор ходит по самому списку (выбирают награду), подписи остаются. Экран при этом не читается: смотрим только, где курсор.

const PAD = 40; // запас вокруг подписей, DIP
const LABEL_W = 220; // ширина подписи справа от строки награды, DIP
const AWAY = 60; // на сколько DIP подряд надо отойти от списка, чтобы подписи убрались

// rects: [{ x, y, w, h }] в пикселях снимка; sf: масштаб экрана; origin: левый верхний угол экрана в DIP.
// Возвращает прямоугольник подписей вместе с запасом (в DIP) или null, если подписей нет.
function boxOf(rects, sf, origin, extraRight = 0) {
  if (!rects || !rects.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const r of rects) {
    x1 = Math.min(x1, r.x); y1 = Math.min(y1, r.y);
    x2 = Math.max(x2, r.x + r.w); y2 = Math.max(y2, r.y + r.h);
  }
  const s = sf || 1;
  return { x: origin.x + x1 / s - PAD, y: origin.y + y1 / s - PAD, w: (x2 - x1) / s + 2 * PAD + extraRight, h: (y2 - y1) / s + 2 * PAD };
}

// Расстояние от точки до прямоугольника; внутри 0
function distance(box, p) {
  const dx = Math.max(box.x - p.x, 0, p.x - (box.x + box.w));
  const dy = Math.max(box.y - p.y, 0, p.y - (box.y + box.h));
  return Math.hypot(dx, dy);
}

// Вызывается с положением курсора на каждом шаге; true, когда пора убрать подписи.
// Считает, сколько курсор прошёл прочь от подписей без возврата: движение к ним или по ним счёт обнуляет,
// так что курсор, который стоял далеко и идёт к списку, подписи не убирает.
function awayTracker(box, threshold = AWAY) {
  let prev = null, away = 0;
  return (p) => {
    const d = distance(box, p);
    if (prev !== null) {
      if (d > prev) away += d - prev;
      else if (d < prev) away = 0;
    }
    prev = d;
    return away >= threshold;
  };
}

const EDGE = 16; // выход за рамку окна цены на столько DIP его закрывает: задетый край ещё не выход

// Окно цены открывается рядом с курсором, а не под ним, поэтому «курсор вне окна» ещё не повод его убирать:
//  - курсор побывал в окне и вышел за рамку: убрать сразу;
//  - в окно не заходил, но уходит прочь (дальше от предмета и от окна): убрать, как подписи наград.
// Вызывается с положением курсора и текущими границами окна { x, y, w, h }; true, когда пора убрать.
function popupTracker() {
  let prev = null, away = 0, entered = false, shape = '';
  return (p, box) => {
    // окно подросло, когда пришла цена, или передвинулось: прежнее «был внутри» к новой рамке не относится
    const key = `${box.x},${box.y},${box.w},${box.h}`;
    if (key !== shape) { shape = key; entered = false; }
    const d = distance(box, p);
    if (d === 0) { entered = true; away = 0; }
    else if (prev) {
      const was = distance(box, prev);
      if (d > was) away += d - was;
      else if (d < was) away = 0;
    }
    prev = p;
    return entered ? d > EDGE : away >= AWAY;
  };
}

module.exports = { boxOf, distance, awayTracker, popupTracker, LABEL_W, PAD, AWAY, EDGE };
