'use strict';
// Окно наград ритуала (Favours): названий в нём нет, только картинки. Сетка находится по подписям окна (их читает OCR),
// а предмет узнаётся сравнением с его картинкой. Предмет может занимать несколько клеток (уники до 2×4).
// Используется в окне распознавания и в тестах (без зависимостей).
(function (root) {
  const COLS = 12;
  const ROWS = 10;
  const N = 40; // точек на клетку при сравнении одиночных предметов
  const N_BIG = 20; // и больших: им хватает, а считается вчетверо быстрее
  const pointsFor = (w, h) => (w * h === 1 ? N : N_BIG);

  // lines: [{ text, x, y, w, h }] из OCR. Возвращает { x, y, cell, cols, rows } в пикселях снимка или null.
  function findGrid(lines) {
    const find = (re) => {
      const l = (lines || []).find((z) => re.test(z.text));
      return l ? { x: l.x + l.w / 2, y: l.y + l.h / 2 } : null;
    };
    const fav = find(/^\W*FAVOU?RS\W*$/i);
    const tribute = find(/TRIBUTE\s+REMAINING/i);
    const defer = find(/DEFER\s+ITEM/i);
    // расстояния по вертикали сняты с окна игры: заголовок → кнопка 575, счётчик дани → кнопка 509.5, сторона клетки 44.75
    let cell, top, cx;
    if (fav && defer) { const k = (defer.y - fav.y) / 575; cell = 44.75 * k; top = fav.y + 97.5 * k; cx = fav.x - 1 * k; }
    else if (tribute && defer) { const k = (defer.y - tribute.y) / 509.5; cell = 44.75 * k; top = tribute.y + 32 * k; cx = defer.x - 4 * k; }
    else if (fav && tribute) { const k = (tribute.y - fav.y) / 65.5; cell = 44.75 * k; top = fav.y + 97.5 * k; cx = fav.x - 1 * k; }
    else return null;
    if (!(cell > 10)) return null;
    return { x: cx - (COLS / 2) * cell, y: top, cell, cols: COLS, rows: ROWS };
  }

  // Поиск сетки по самой картинке, без подписей окна (они переведены на язык игры): ищется решётка 12×10
  // из длинных тонких границ клеток. Возвращает то же, что findGrid, или null.
  // minFill: у настоящих окон решётка набирает 1.4–1.6 (по двум снимкам), случайный узор игрового поля около 0.7
  // near: где сетка была в прошлый раз на снимке того же размера: ищем только рядом, это в десятки раз быстрее
  function detectGrid(shot, { min = 28, max = 140, threshold = 4, minFill = 1, near = null } = {}) {
    if (near) { min = near.cell - 0.5; max = near.cell + 0.5; }
    const { width: W, height: H, data } = shot;
    const gray = new Float32Array(W * H);
    for (let k = 0; k < W * H; k++) gray[k] = (data[k * 4] + data[k * 4 + 1] + data[k * 4 + 2]) / 3;
    // сколько точек линии x (или y) лежит на длинных отрезках края
    const lineStrength = (along, across, at) => {
      const out = new Float32Array(across);
      for (let a = 1; a < across; a++) {
        let run = 0;
        for (let b = 0; b < along; b++) {
          if (Math.abs(at(a, b) - at(a - 1, b)) > threshold) { run++; continue; }
          if (run >= 14) out[a] += run;
          run = 0;
        }
        if (run >= 14) out[a] += run;
      }
      return out;
    };
    // отклик гребёнки из n+1 равных промежутков; две самые слабые линии не считаются (их могут закрывать предметы)
    const v = new Float64Array(32);
    const comb = (a, p, off, n) => {
      for (let k = 0; k <= n; k++) { const i = Math.round(off + k * p); v[k] = Math.max(a[i - 1] || 0, a[i] || 0, a[i + 1] || 0); }
      const part = v.subarray(0, n + 1).sort();
      let s = 0;
      for (let k = 0; k < n - 2; k++) s += part[k];
      return s / (n - 2);
    };
    const columns = lineStrength(H, W, (x, y) => gray[y * W + x]);
    const cands = [];
    for (let p = min; p <= max; p += 0.25) {
      const from = near ? Math.max(1, Math.round(near.x) - 3) : 1, to = near ? Math.round(near.x) + 3 : W;
      for (let off = from; off <= to && off + COLS * p < W - 1; off++) {
        const s = comb(columns, p, off, COLS);
        if (s >= p * COLS * 0.03) cands.push([s, p, off]);
      }
    }
    cands.sort((a, b) => b[0] - a[0]);
    const top = [];
    for (const c of cands) {
      if (top.every((o) => Math.abs(o[1] - c[1]) > 3 || Math.abs(o[2] - c[2]) > 10)) top.push(c);
      if (top.length === 6) break;
    }
    let best = null;
    for (const [sx, p, x] of top) {
      const x0 = Math.round(x), x1 = Math.min(W, Math.round(x + COLS * p));
      const rows = lineStrength(x1 - x0, H, (y, i) => gray[y * W + x0 + i]);
      const from = near ? Math.max(1, Math.round(near.y) - 3) : 1, to = near ? Math.round(near.y) + 3 : H;
      for (let y = from; y <= to && y + ROWS * p < H - 1; y++) {
        const sy = comb(rows, p, y, ROWS);
        const fill = sy / (COLS * p) + sx / (ROWS * p); // какая доля решётки действительно прорисована
        if (!best || fill > best.fill) best = { x, y, cell: p, cols: COLS, rows: ROWS, fill };
      }
    }
    return best && best.fill >= minFill ? best : null;
  }

  // Примета окна ритуала, не зависящая от языка: по обоим нижним углам горят свечи. Ни у тайника, ни у инвентаря, ни у
  // списка наград их нет, а сетка клеток есть у всех. Пламя: ярко-оранжевые точки (порядок цветов BGRA или RGBA неважен
  // для зелёного, а красный и синий берутся как больший и меньший из крайних)
  function isFlame(data, k) {
    const red = Math.max(data[k], data[k + 2]), blue = Math.min(data[k], data[k + 2]), green = data[k + 1];
    return red > 200 && green > 110 && blue < 150 && red - blue > 90;
  }
  // → доля пламени у левого и правого нижнего угла сетки. На настоящих окнах 2.6–7%
  function candles(shot, grid) {
    const { width, height, data } = shot, c = grid.cell, bottom = grid.y + grid.rows * c, right = grid.x + grid.cols * c;
    const share = (x0) => {
      let n = 0, all = 0;
      for (let y = Math.max(0, Math.round(bottom - c)); y < Math.min(height, Math.round(bottom + 1.5 * c)); y++) {
        for (let x = Math.max(0, Math.round(x0)); x < Math.min(width, Math.round(x0 + 3 * c)); x++) { all++; if (isFlame(data, (y * width + x) * 4)) n++; }
      }
      return all ? n / all : 0;
    };
    return { left: share(grid.x - 2 * c), right: share(right - c) };
  }
  const hasCandles = (shot, grid) => { const s = candles(shot, grid); return Math.min(s.left, s.right) >= 0.008; };

  // Прямоугольник снимка → pw×ph×3, с усреднением по 2×2 точкам
  function patch(shot, x, y, width, height, pw = N, ph = N) {
    const out = new Float32Array(pw * ph * 3);
    const { data } = shot;
    const sx = width / pw, sy = height / ph;
    const maxX = shot.width - 1.001, maxY = shot.height - 1.001, line = shot.width * 4;
    for (let j = 0; j < ph; j++) {
      for (let i = 0; i < pw; i++) {
        let r = 0, g = 0, b = 0;
        for (let s = 0; s < 4; s++) {
          let fx = x + (i + 0.25 + 0.5 * (s & 1)) * sx - 0.5, fy = y + (j + 0.25 + 0.5 * (s >> 1)) * sy - 0.5;
          fx = fx < 0 ? 0 : fx > maxX ? maxX : fx;
          fy = fy < 0 ? 0 : fy > maxY ? maxY : fy;
          const x0 = fx | 0, y0 = fy | 0, dx = fx - x0, dy = fy - y0;
          const a = y0 * line + x0 * 4, c = a + line;
          const w00 = (1 - dx) * (1 - dy), w10 = dx * (1 - dy), w01 = (1 - dx) * dy, w11 = dx * dy;
          r += data[a] * w00 + data[a + 4] * w10 + data[c] * w01 + data[c + 4] * w11;
          g += data[a + 1] * w00 + data[a + 5] * w10 + data[c + 1] * w01 + data[c + 5] * w11;
          b += data[a + 2] * w00 + data[a + 6] * w10 + data[c + 2] * w01 + data[c + 6] * w11;
        }
        const o = (j * pw + i) * 3;
        out[o] = r / 4; out[o + 1] = g / 4; out[o + 2] = b / 4;
      }
    }
    return out;
  }

  // Картинка предмета w×h клеток (RGBA) → то, что нужно для сравнения: точки рисунка и прозрачные точки вокруг него
  function template(name, rgba, w = 1, h = 1) {
    const n = pointsFor(w, h), pw = w * n, ph = h * n, edge = Math.round(n * 0.075);
    const idx = [], bg = [];
    for (let j = 0; j < ph; j++) {
      for (let i = 0; i < pw; i++) {
        if (w * h === 1 && i < n * 0.4 && j < n * 0.35) continue; // здесь рисуется число стопки
        const a = rgba[(j * pw + i) * 4 + 3];
        if (a > 220) idx.push(j * pw + i);
        else if (a < 20 && i >= edge && i < pw - edge && j >= edge && j < ph - edge) bg.push(j * pw + i);
      }
    }
    const px = new Float32Array(idx.length * 3);
    idx.forEach((p, k) => { for (let ch = 0; ch < 3; ch++) px[k * 3 + ch] = rgba[p * 4 + ch]; });
    // средние и разброс рисунка не зависят от снимка: считаются один раз
    const mean = [0, 0, 0];
    for (let k = 0; k < idx.length; k++) for (let ch = 0; ch < 3; ch++) mean[ch] += px[k * 3 + ch] / idx.length;
    let spread = 0;
    for (let k = 0; k < idx.length; k++) for (let ch = 0; ch < 3; ch++) spread += (px[k * 3 + ch] - mean[ch]) ** 2;
    return { name, w, h, n, idx: Int32Array.from(idx), px, bg: Int32Array.from(bg), mean, spread };
  }

  // Насколько неровный фон вокруг рисунка: у своего предмета там заливка клеток, у куска чужого его части
  function roughness(t, p) {
    const n = t.bg.length;
    if (n < 20) return 0;
    let sum = 0, sq = 0;
    for (let k = 0; k < n; k++) { const o = t.bg[k] * 3, l = (p[o] + p[o + 1] + p[o + 2]) / 3; sum += l; sq += l * l; }
    return Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2));
  }

  // Разброс яркости и средняя цветность середины клетки
  function cellStats(shot, grid, col, row) {
    const c = grid.cell, p = patch(shot, grid.x + col * c + c * 0.12, grid.y + row * c + c * 0.12, c * 0.76, c * 0.76);
    let sum = 0, sq = 0, chroma = 0;
    const n = N * N;
    for (let k = 0; k < n; k++) {
      const r = p[k * 3], g = p[k * 3 + 1], b = p[k * 3 + 2], l = (r + g + b) / 3;
      sum += l; sq += l * l; chroma += Math.max(r, g, b) - Math.min(r, g, b);
    }
    return { sd: Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2)), chroma: chroma / n };
  }

  // Занята ли клетка: в пустой почти ровная тёмная заливка
  function occupied(shot, grid, col, row) {
    const s = cellStats(shot, grid, col, row);
    return s.sd > 14 || s.chroma > 16;
  }

  // Похожесть: корреляция рисунка минус штраф за разницу яркости и цвета
  function score(t, p) {
    const n = t.idx.length;
    if (n < 80 || !t.spread) return -1;
    const { idx, px, mean } = t;
    let m0 = 0, m1 = 0, m2 = 0;
    for (let k = 0; k < n; k++) { const o = idx[k] * 3; m0 += p[o]; m1 += p[o + 1]; m2 += p[o + 2]; }
    m0 /= n; m1 /= n; m2 /= n;
    let tp = 0, pp = 0, diff = 0;
    for (let k = 0; k < n; k++) {
      const o = idx[k] * 3, j = k * 3;
      const a0 = px[j], a1 = px[j + 1], a2 = px[j + 2], b0 = p[o], b1 = p[o + 1], b2 = p[o + 2];
      const d0 = b0 - m0, d1 = b1 - m1, d2 = b2 - m2;
      tp += (a0 - mean[0]) * d0 + (a1 - mean[1]) * d1 + (a2 - mean[2]) * d2;
      pp += d0 * d0 + d1 * d1 + d2 * d2;
      diff += Math.abs(a0 - b0) + Math.abs(a1 - b1) + Math.abs(a2 - b2);
    }
    if (!pp) return -1;
    return tp / Math.sqrt(t.spread * pp) - 0.5 * (diff / (n * 3 * 255));
  }

  // Лучшая картинка для прямоугольника w×h: сначала все на месте, затем несколько лучших с подбором сдвига и размера
  function matchAt(shot, grid, col, row, templates) {
    const { w, h, n } = templates[0];
    const c = grid.cell, x = grid.x + col * c, y = grid.y + row * c, W = w * c, H = h * c;
    const base = patch(shot, x, y, W, H, w * n, h * n);
    const all = templates.map((t) => ({ t, s: score(t, base) })).sort((a, b) => b.s - a.s);
    if (all[0].s < 0.3) return null; // ничего похожего: не тратим время на подбор
    const short = all.slice(0, w * h === 1 ? 6 : 4);
    const best = short.map((z) => ({ t: z.t, s: z.s, at: null }));
    const tried = new Set();
    const tryAt = (k, dx, dy) => {
      const key = k + ':' + dx + ':' + dy;
      if (tried.has(key)) return;
      tried.add(key);
      // большой предмет растягивается вокруг центра на ту же долю клетки, что и одиночный
      const sw = W + c * (k - 1) * (w === 1 ? 1 : 1.5), sh = H + c * (k - 1) * (h === 1 ? 1 : 1.5);
      const p = patch(shot, x + (W - sw) / 2 + dx * c * 0.04, y + (H - sh) / 2 + dy * c * 0.04, sw, sh, w * n, h * n);
      for (const z of best) { const s = score(z.t, p); if (s > z.s) { z.s = s; z.at = [k, dx, dy]; } }
    };
    // сначала через шаг, потом все соседи лучших мест: в два с лишним раза меньше проб, чем подряд все
    for (const k of [0.92, 0.97, 1.02, 1.07]) for (const dy of [-2, 0, 2]) for (const dx of [-2, 0, 2]) tryAt(k, dx, dy);
    if (Math.max(...best.map((z) => z.s)) < 0.45) return null; // до порога уже не дотянет
    for (const z of [...best].sort((a, b) => b.s - a.s).slice(0, 3)) {
      if (!z.at) continue;
      const [k, dx, dy] = z.at;
      for (let ddy = -1; ddy <= 1; ddy++) for (let ddx = -1; ddx <= 1; ddx++) if (Math.abs(dx + ddx) <= 2 && Math.abs(dy + ddy) <= 2) tryAt(k, dx + ddx, dy + ddy);
    }
    best.sort((a, b) => b.s - a.s);
    const top = best[0];
    // одинаковые картинки (обычная и Greater сфера) не считаются соперниками
    const rival = short.find((z) => z.t !== top.t && z.s < short[0].s - 0.001);
    const second = Math.max(best.find((z) => z.s < top.s - 0.001)?.s ?? -1, rival ? rival.s : -1);
    // картинки, неотличимые от лучшей: пусть цена покажет все варианты
    const alts = best.slice(1).filter((z) => top.s - z.s < 0.008).map((z) => z.t.name);
    return { col, row, w, h, name: top.t.name, alts, score: top.s, second, rough: roughness(top.t, base), strict: !!top.t.strict };
  }

  // Все узнанные предметы окна: [{ col, row, w, h, name, alts, score, x, y, size, width, height, deferred }]
  // strictScore: порог для картинок с пометкой strict (редкие в этом окне предметы)
  const bySize = (templates) => {
    const sizes = new Map();
    for (const t of templates) {
      const key = t.w + 'x' + t.h;
      if (!sizes.has(key)) sizes.set(key, []);
      sizes.get(key).push(t);
    }
    return sizes;
  };

  // Где вообще может лежать предмет какого размера: [{ key, col, row }]
  function places(shot, grid, templates) {
    const filled = Array.from({ length: grid.rows }, (_, row) => Array.from({ length: grid.cols }, (_, col) => occupied(shot, grid, col, row)));
    const out = [];
    for (const [key, group] of bySize(templates)) {
      const { w, h } = group[0];
      for (let row = 0; row + h <= grid.rows; row++) {
        for (let col = 0; col + w <= grid.cols; col++) {
          let n = 0;
          for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) n += filled[row + j][col + i] ? 1 : 0;
          if (n >= Math.ceil(w * h * 0.6)) out.push({ key, col, row });
        }
      }
    }
    return out;
  }

  // Что из этих мест похоже на предмет
  function judge(shot, grid, templates, list, { minScore = 0.6, strictScore = 0.75 } = {}) {
    const sizes = bySize(templates);
    const candidates = [];
    for (const { key, col, row } of list) {
      const m = matchAt(shot, grid, col, row, sizes.get(key));
      if (!m || m.score < (m.strict ? strictScore : minScore)) continue;
      // ровный фон вокруг рисунка: предмет целиком. Отложенный предмет серый и с печатью поверх,
      // поэтому для серой клетки вместо ровного фона требуется явный отрыв от остальных картинок
      const deferred = m.rough > 10 && cellStats(shot, grid, col, row).chroma < 14 && m.score - m.second >= 0.2;
      // очень похожая картинка с большим отрывом от остальных это тот самый предмет, даже если фон вокруг неровный
      // (сжатый кадр трансляции, уголки рамки у уников). У куска большого предмета фон гораздо пестрее
      const sure = m.rough <= 25 && m.score >= 0.75 && m.score - m.second >= 0.15;
      if (m.rough > 10 && !deferred && !sure) continue;
      candidates.push({ ...m, deferred });
    }
    return candidates;
  }

  // Клетка принадлежит только одному предмету: сначала самые уверенные
  function settle(grid, candidates) {
    const taken = new Set();
    const found = [];
    // при равенстве по месту: порядок не должен зависеть от того, какой поток ответил первым
    for (const m of [...candidates].sort((a, b) => b.score - a.score || a.row - b.row || a.col - b.col)) {
      const cells = [];
      for (let j = 0; j < m.h; j++) for (let i = 0; i < m.w; i++) cells.push((m.row + j) * grid.cols + m.col + i);
      if (cells.some((k) => taken.has(k))) continue;
      cells.forEach((k) => taken.add(k));
      found.push({ ...m, x: grid.x + m.col * grid.cell, y: grid.y + m.row * grid.cell, size: grid.cell, width: m.w * grid.cell, height: m.h * grid.cell });
    }
    return found.sort((a, b) => a.row - b.row || a.col - b.col);
  }

  const recognize = (shot, grid, templates, options) => settle(grid, judge(shot, grid, templates, places(shot, grid, templates), options));

  const api = { N, N_BIG, COLS, ROWS, pointsFor, findGrid, detectGrid, patch, template, score, roughness, cellStats, occupied, matchAt, places, judge, settle, recognize, isFlame, candles, hasCandles };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Ritual = api;
})(this);
