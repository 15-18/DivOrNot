'use strict';
// Карта экспедиции поверх игры: поиск значков на кадре и склейка кадров в одну карту. Карта рисуется поверх мира и
// сдвигается вместе с персонажем, поэтому на каждом кадре видна только её часть; значки на ней стоят на тех же местах
// друг относительно друга, по ним кадры и совмещаются. Без зависимостей: работает в программе и в тестах.
(function (root) {
  // shot: { width, height, data } — точки по 4 байта; порядок цветов у кадра и образцов должен быть одинаковым
  // Образец значка вырезается из кадра: центр (cx, cy), сторона size (нечётная)
  function template(type, shot, cx, cy, size = 9, minScore) {
    const half = size >> 1, px = new Float32Array(size * size * 3);
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const k = ((cy - half + j) * shot.width + (cx - half + i)) * 4;
        for (let c = 0; c < 3; c++) px[(j * size + i) * 3 + c] = shot.data[k + c];
      }
    }
    return { type, size, minScore, ...normalize(px) };
  }

  // Убирает средний цвет и запоминает разброс: тогда похожесть не зависит от того, светлее фон или темнее
  function normalize(px) {
    const n = px.length / 3, mean = [0, 0, 0];
    for (let k = 0; k < n; k++) for (let c = 0; c < 3; c++) mean[c] += px[k * 3 + c] / n;
    let spread = 0;
    for (let k = 0; k < n; k++) for (let c = 0; c < 3; c++) { px[k * 3 + c] -= mean[c]; spread += px[k * 3 + c] ** 2; }
    return { px, spread, mean };
  }

  // Похожесть образца на место кадра с центром (x, y): 1 — совпадает, 0 — ничего общего
  function similarity(shot, t, x, y) {
    const { size, px } = t, half = size >> 1, n = size * size;
    const { data, width } = shot;
    let m0 = 0, m1 = 0, m2 = 0;
    for (let j = 0; j < size; j++) {
      let k = ((y - half + j) * width + (x - half)) * 4;
      for (let i = 0; i < size; i++, k += 4) { m0 += data[k]; m1 += data[k + 1]; m2 += data[k + 2]; }
    }
    m0 /= n; m1 /= n; m2 /= n;
    // цвет значка должен быть похож и сам по себе: иначе узор огня или камней той же формы считается значком
    const off = Math.abs(m0 - t.mean[0]) + Math.abs(m1 - t.mean[1]) + Math.abs(m2 - t.mean[2]);
    if (off > 150) return 0;
    let tp = 0, pp = 0, o = 0;
    for (let j = 0; j < size; j++) {
      let k = ((y - half + j) * width + (x - half)) * 4;
      for (let i = 0; i < size; i++, k += 4, o += 3) {
        const d0 = data[k] - m0, d1 = data[k + 1] - m1, d2 = data[k + 2] - m2;
        tp += px[o] * d0 + px[o + 1] * d1 + px[o + 2] * d2;
        pp += d0 * d0 + d1 * d1 + d2 * d2;
      }
    }
    return pp && t.spread ? (tp / Math.sqrt(t.spread * pp)) * (1 - off / 600) : 0;
  }

  const inside = (x, y, r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

  // Все значки кадра: [{ type, x, y, score }]. skip: прямоугольники интерфейса, где карты нет
  function detectMarkers(shot, templates, { minScore = 0.72, skip = [], gap = 9 } = {}) {
    const found = [];
    for (const t of templates) {
      const half = t.size >> 1;
      for (let y = half; y < shot.height - half - 1; y++) {
        for (let x = half; x < shot.width - half - 1; x++) {
          // сначала быстрый отсев по цвету центра
          const k = (y * shot.width + x) * 4, c = (half * t.size + half) * 3;
          let far = 0;
          for (let ch = 0; ch < 3; ch++) far += Math.abs(shot.data[k + ch] - (t.px[c + ch] + t.mean[ch]));
          if (far > 170 || skip.some((r) => inside(x, y, r))) continue;
          const score = similarity(shot, t, x, y);
          if (score >= (t.minScore || minScore)) found.push({ type: t.type, x, y, score });
        }
      }
    }
    // на одном месте остаётся только самый похожий
    found.sort((a, b) => b.score - a.score);
    const out = [];
    for (const m of found) if (!out.some((o) => Math.abs(o.x - m.x) < gap && Math.abs(o.y - m.y) < gap)) out.push(m);
    return out;
  }

  // Насколько сдвинут кадр b относительно a: → { dx, dy, hits } (точка b + сдвиг = точка a) или null, если общих
  // значков меньше min. Перебираются сдвиги «значок на значок того же вида»; выигрывает тот, при котором совпало больше.
  function findShift(a, b, { tolerance = 4, min = 4 } = {}) {
    let best = null;
    for (const p of b) {
      for (const q of a) {
        if (p.type !== q.type) continue;
        const dx = q.x - p.x, dy = q.y - p.y;
        if (best && Math.abs(dx - best.dx) <= 2 && Math.abs(dy - best.dy) <= 2) continue;
        let hits = 0, sx = 0, sy = 0;
        const used = new Set();
        for (const m of b) {
          const near = a.find((z) => !used.has(z) && z.type === m.type && Math.abs(z.x - m.x - dx) <= tolerance && Math.abs(z.y - m.y - dy) <= tolerance);
          if (near) { used.add(near); hits++; sx += near.x - m.x; sy += near.y - m.y; }
        }
        if (hits >= min && (!best || hits > best.hits)) best = { dx: sx / hits, dy: sy / hits, hits };
      }
    }
    return best;
  }

  // Где кадр лежит на уже собранной карте: → { dx, dy, hits } или null. Пустую карту начинает только кадр, на котором
  // хватает значков: иначе все следующие будет не с чем совместить.
  // faint: бледные виды значков, по ним кадры не совмещаются (на земле слишком много похожего на них)
  function locate(map, markers, { tolerance = 4, min = 4, faint = [] } = {}) {
    const clear = (list) => list.filter((m) => !faint.includes(m.type));
    if (map.length) return findShift(clear(map), clear(markers), { tolerance, min });
    const count = clear(markers).length;
    return count >= min ? { dx: 0, dy: 0, hits: count } : null;
  }

  // Добавляет значки кадра в карту. grow: false — кадр повторяет прошлый (персонаж стоит): новые значки добавляются,
  // но уже известные не считаются увиденными ещё раз, иначе камень на земле подтвердит сам себя
  function addFrame(map, markers, shift, { tolerance = 4, grow = true } = {}) {
    for (const m of markers) {
      const x = m.x + shift.dx, y = m.y + shift.dy;
      const old = map.find((z) => z.type === m.type && Math.abs(z.x - x) <= tolerance && Math.abs(z.y - y) <= tolerance);
      if (!old) map.push({ type: m.type, x, y, seen: 1 });
      else if (grow) { old.x += (x - old.x) / (old.seen + 1); old.y += (y - old.y) / (old.seen + 1); old.seen++; }
    }
  }

  // Общая карта из нескольких кадров. frames: [{ markers }] по порядку; координаты общей карты это координаты первого.
  // → { markers: [{ type, x, y, seen }], shifts: [{ dx, dy, hits } | null] }
  function stitch(frames, options = {}) {
    const map = [], shifts = [];
    for (const frame of frames) {
      const shift = locate(map, frame.markers, options);
      shifts.push(shift);
      if (shift) addFrame(map, frame.markers, shift, options); // не с чем совместить: кадр пропускается, чтобы не портить карту
    }
    return { markers: map, shifts };
  }

  // Что оставить: значок карты стоит на своём месте от кадра к кадру, а похожий на него камень на земле уезжает,
  // потому что мир и карта сдвигаются по-разному. Бледным значкам нужно больше подтверждений.
  const confirmed = (markers, { faint = [], times = 2, faintTimes = 3 } = {}) => markers.filter((m) => m.seen >= (faint.includes(m.type) ? faintTimes : times));

  const api = { template, similarity, detectMarkers, findShift, locate, addFrame, stitch, confirmed };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ExpeditionMap = api;
})(this);
