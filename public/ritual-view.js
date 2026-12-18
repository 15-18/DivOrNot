'use strict';
// Распознавание окна ритуала в браузерной части (нужен canvas): им пользуются окно распознавания программы и страница наград
(() => {
  const loadImage = (src) => new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error('нет картинки')); i.src = src; });
  // Подготовленные картинки предметов хранятся, пока открыто окно распознавания: ключ → обещание
  const templates = new Map();
  function prepare(ref) {
    if (!templates.has(ref.key)) {
      templates.set(ref.key, loadImage('/ninja-icon/' + encodeURIComponent(ref.key)).then((im) => {
        const R = window.Ritual, n = R.pointsFor(ref.w, ref.h), pw = ref.w * n, ph = ref.h * n;
        const cv = document.createElement('canvas');
        cv.width = pw; cv.height = ph;
        const cx = cv.getContext('2d', { willReadFrequently: true });
        const s = Math.min(pw / im.naturalWidth, ph / im.naturalHeight);
        cx.drawImage(im, (pw - im.naturalWidth * s) / 2, (ph - im.naturalHeight * s) / 2, im.naturalWidth * s, im.naturalHeight * s);
        return R.template(ref.key, cx.getImageData(0, 0, pw, ph).data, ref.w, ref.h);
      }).catch(() => { templates.delete(ref.key); return null; })); // не загрузилась: попробуем в следующий раз
    }
    return templates.get(ref.key);
  }
  window.__prepare = async (refs) => {
    const out = [];
    for (let i = 0; i < refs.length; i += 6) out.push(...await Promise.all(refs.slice(i, i + 6).map(prepare))); // не больше шести картинок одновременно
    return out.filter(Boolean);
  };
  // Не ждёт, пока в первый раз скачаются сотни картинок: омены и сферы нужны все, уники берутся те, что успели
  async function ready(refs, waitMs) {
    const got = [];
    const all = window.__prepare(refs);
    refs.forEach((r) => prepare(r).then((t) => { if (t) got.push(t); }));
    const stack = Promise.all(refs.filter((r) => r.w * r.h === 1).map(prepare));
    await Promise.race([all, stack.then(() => new Promise((r) => setTimeout(r, waitMs)))]);
    await stack;
    await new Promise((r) => setTimeout(r, 0));
    return got.slice();
  }
  window.__recognize = async ({ shot, grid, refs, waitMs = 6000 }) => {
    const R = window.Ritual;
    const list = await ready(refs, waitMs);
    if (!list.length) throw new Error('Картинки предметов не загрузились, повтори позже');
    const img = await loadImage(shot);
    if (!grid) { // подписей окна не прочитать (другой язык): сетка ищется по самой картинке
      const full = document.createElement('canvas');
      full.width = img.naturalWidth; full.height = img.naturalHeight;
      const fx = full.getContext('2d', { willReadFrequently: true });
      fx.drawImage(img, 0, 0);
      grid = R.detectGrid(fx.getImageData(0, 0, full.width, full.height));
      if (!grid) return { grid: null, missing: 0, found: [] };
    }
    const x0 = Math.max(0, Math.floor(grid.x - grid.cell)), y0 = Math.max(0, Math.floor(grid.y - grid.cell));
    const w = Math.min(img.naturalWidth - x0, Math.ceil(grid.cell * (grid.cols + 2))), h = Math.min(img.naturalHeight - y0, Math.ceil(grid.cell * (grid.rows + 2)));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(img, x0, y0, w, h, 0, 0, w, h);
    const found = R.recognize(cx.getImageData(0, 0, w, h), { ...grid, x: grid.x - x0, y: grid.y - y0 }, list);
    return {
      grid,
      missing: refs.length - list.length, // картинки, которые ещё не успели загрузиться
      found: found.map((f) => ({ key: f.name, alts: f.alts, x: f.x + x0, y: f.y + y0, size: f.size, width: f.width, height: f.height, deferred: f.deferred, score: f.score })),
    };
  };
})();
