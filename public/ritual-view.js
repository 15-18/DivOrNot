'use strict';
// Распознавание окна ритуала в браузерной части (нужен canvas): им пользуются окно распознавания программы и страница наград
(() => {
  const loadImage = (src) => new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error('нет картинки')); i.src = src; });
  // Браузер держит с одним сервером не больше шести соединений. Картинок больше тысячи: если занять ими все, до первой
  // загрузки всего списка не откроются ни потоки сравнения, ни окно подписей. Поэтому картинкам только четыре
  let active = 0;
  const waiting = [];
  const slot = () => new Promise((ok) => { if (active < 4) { active++; ok(); } else waiting.push(ok); });
  const free = () => { const next = waiting.shift(); if (next) next(); else active--; };
  // Подготовленные картинки предметов хранятся, пока открыто окно распознавания: ключ → обещание
  const templates = new Map();
  function prepare(ref) {
    if (!templates.has(ref.key)) {
      templates.set(ref.key, slot().then(() => loadImage('/ninja-icon/' + encodeURIComponent(ref.key)).finally(free)).then((im) => {
        const R = window.Ritual, n = R.pointsFor(ref.w, ref.h), pw = ref.w * n, ph = ref.h * n;
        const cv = document.createElement('canvas');
        cv.width = pw; cv.height = ph;
        const cx = cv.getContext('2d', { willReadFrequently: true });
        const s = Math.min(pw / im.naturalWidth, ph / im.naturalHeight);
        cx.drawImage(im, (pw - im.naturalWidth * s) / 2, (ph - im.naturalHeight * s) / 2, im.naturalWidth * s, im.naturalHeight * s);
        return { ...R.template(ref.key, cx.getImageData(0, 0, pw, ph).data, ref.w, ref.h), strict: !!ref.strict };
      }).catch(() => { templates.delete(ref.key); return null; })); // не загрузилась: попробуем в следующий раз
    }
    return templates.get(ref.key);
  }
  window.__prepare = async (refs) => {
    const out = [];
    for (let i = 0; i < refs.length; i += 6) out.push(...await Promise.all(refs.slice(i, i + 6).map(prepare))); // не больше шести картинок одновременно
    return out.filter(Boolean);
  };
  // Не ждёт, пока в первый раз скачаются сотни картинок: омены и сферы нужны все (но и их не дольше limitMs),
  // остальные берутся те, что успели; о недостающих окно говорит само
  async function ready(refs, waitMs, limitMs = 4000) {
    const got = [];
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const all = window.__prepare(refs);
    refs.forEach((r) => prepare(r).then((t) => { if (t) got.push(t); }));
    const stack = Promise.all(refs.filter((r) => r.w * r.h === 1 && !r.strict && !r.unique).map(prepare));
    await Promise.race([all, stack.then(() => sleep(waitMs)), sleep(limitMs)]);
    if (!got.length) await Promise.race([stack, all]); // не готово ещё ничего: сравнивать не с чем
    await sleep(0);
    return got.slice();
  }
  // Сравнение с картинками раздаётся потокам: не больше четырёх, игра тоже считает, а у каждого своя копия картинок
  const COUNT = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));
  let pool = null, sent = '', jobs = 0;
  function workers() {
    if (!pool) pool = Array.from({ length: COUNT }, () => new Worker('/ritual-worker.js'));
    return pool;
  }
  async function judge(shot, grid, list) {
    const R = window.Ritual;
    const all = R.places(shot, grid, list);
    const signature = list.map((t) => t.name).join();
    try {
      const parts = await Promise.all(workers().map((worker, i) => new Promise((ok, fail) => {
        const id = ++jobs;
        worker.onmessage = (e) => { if (e.data.id === id) ok(e.data.found); };
        worker.onerror = (e) => fail(new Error(e.message || 'поток не запустился'));
        // места вперемешку: занятые клетки лежат рядом, так нагрузка делится ровнее
        worker.postMessage({ id, templates: sent === signature ? null : list, shot, grid, places: all.filter((_, n) => n % COUNT === i) });
      })));
      sent = signature;
      return R.settle(grid, parts.flat());
    } catch (e) {
      console.error('ritual workers:', e.message);
      if (pool) pool.forEach((w) => w.terminate());
      pool = null; sent = '';
      return R.settle(grid, R.judge(shot, grid, list, all));
    }
  }
  if (/[?&]recognize\b/.test(location.search)) workers(); // окно распознавания: запускаются сразу, пока соединения свободны
  const gridAt = new Map(); // размер снимка → где была сетка
  // candles: сетка годится, только если у неё горят свечи (так автопоказ отличает ритуал от тайника)
  window.__recognize = async ({ shot, grid, refs, waitMs = 1500, candles = false }) => {
    const R = window.Ritual;
    const list = await ready(refs, waitMs);
    if (!list.length) throw new Error('Картинки предметов не загрузились, повтори позже');
    const img = await loadImage(shot);
    if (!grid) { // подписей окна не прочитать (другой язык): сетка ищется по самой картинке
      const full = document.createElement('canvas');
      full.width = img.naturalWidth; full.height = img.naturalHeight;
      const fx = full.getContext('2d', { willReadFrequently: true });
      fx.drawImage(img, 0, 0);
      const pixels = fx.getImageData(0, 0, full.width, full.height), size = full.width + 'x' + full.height;
      grid = (gridAt.has(size) && R.detectGrid(pixels, { near: gridAt.get(size) })) || R.detectGrid(pixels);
      if (!grid || (candles && !R.hasCandles(pixels, grid))) return { grid: null, missing: 0, found: [] };
      gridAt.set(size, grid);
    }
    const x0 = Math.max(0, Math.floor(grid.x - grid.cell)), y0 = Math.max(0, Math.floor(grid.y - grid.cell));
    const w = Math.min(img.naturalWidth - x0, Math.ceil(grid.cell * (grid.cols + 2))), h = Math.min(img.naturalHeight - y0, Math.ceil(grid.cell * (grid.rows + 2)));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(img, x0, y0, w, h, 0, 0, w, h);
    const found = await judge(cx.getImageData(0, 0, w, h), { ...grid, x: grid.x - x0, y: grid.y - y0 }, list);
    return {
      grid,
      missing: refs.length - list.length, // картинки, которые ещё не успели загрузиться
      found: found.map((f) => ({ key: f.name, alts: f.alts, x: f.x + x0, y: f.y + y0, size: f.size, width: f.width, height: f.height, deferred: f.deferred, score: f.score })),
    };
  };
})();
