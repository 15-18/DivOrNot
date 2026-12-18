// Общий расчёт для страницы и оверлея: строки OCR → награды → цены → лучший вариант.
// Работает и в браузере (window.Evaluate), и в Node (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./match'));
  else root.Evaluate = factory(root.Match);
})(typeof self !== 'undefined' ? self : this, function (Match) {
  function fmt(v) {
    if (v == null || !Number.isFinite(v)) return '—';
    if (v >= 100) return v.toFixed(0);
    if (v >= 10) return v.toFixed(1);
    if (v >= 1) return v.toFixed(2);
    return v.toFixed(3);
  }

  // Цена в Div; всё дешевле 1 Div показываем в Exalted Orb (ex — цена одного Exalted в Div), так числа читаются проще
  function money(v, ex) {
    if (v == null || !Number.isFinite(v)) return '—';
    if (ex > 0 && v < 1) return fmt(v / ex) + ' Ex';
    return fmt(v) + ' Div';
  }

  // Словарь для сопоставления: предметы с ценами poe.ninja + награды из списка экспедиции, у которых цены нет
  // (умения, Verisium Pile и т.п.). Так такие строки опознаются, а не считаются мусором. known: название → допустимые количества.
  function vocab(priced, rewards) {
    const names = new Set(priced.map((i) => i.name));
    const extra = [];
    const known = new Map();
    for (const e of rewards || []) {
      if (!known.has(e.name)) known.set(e.name, new Set());
      known.get(e.name).add(e.qty);
      if (!names.has(e.name)) {
        names.add(e.name);
        extra.push({ name: e.name, value: null, noPrice: true, volume: null, category: 'Reward', unit: 'divine' });
      }
    }
    const items = priced.concat(extra);
    const exalt = priced.find((i) => i.name === 'Exalted Orb' && i.value > 0);
    return { items, index: Match.buildIndex(items), known, ex: exalt ? exalt.value : 0, byName: new Map(items.map((i) => [i.name, i])) };
  }

  // ocrs — результаты распознавания (несколько проходов). over[i] = {qty?, name?} — ручные правки строки i.
  function run(ocrs, v, opts = {}) {
    const over = opts.over || {};
    const thr = opts.thr || 0;
    const rows = Match.recognizeRows(ocrs, v.index).map((r, i) => {
      const o = over[i] || {};
      let qty = o.qty != null ? o.qty : r.qty;
      let item = r.m ? r.m.item : null;
      let alts = r.m && r.m.alts ? r.m.alts : null;
      let exact = !!(r.m && r.m.exact);
      if (o.name) { item = v.byName.get(o.name) || null; alts = null; exact = true; }
      let qtyUnsure = o.qty == null && !!(r.qtyGuessed || r.qtyConflict);
      let qtyFromList = false;
      // Допустимые количества для этой награды берём из списка экспедиции
      const ks = item && v.known.get(item.name);
      if (ks && o.qty == null) {
        if (ks.size === 1) {
          const only = [...ks][0];
          if (qtyUnsure || !ks.has(qty)) { qtyFromList = qty !== only; qty = only; qtyUnsure = false; }
        } else if (!ks.has(qty)) qtyUnsure = true;
      }
      const pricedAlts = (alts || (item ? [item] : [])).filter((x) => !x.noPrice && x.value != null);
      const priced = !!item && !item.noPrice && pricedAlts.length > 0;
      const lo = priced ? Math.min(...pricedAlts.map((x) => x.value)) : null;
      const hi = priced ? Math.max(...pricedAlts.map((x) => x.value)) : null;
      return {
        i, ex: v.ex, ln: r.ln, text: r.text, qty, item, alts, exact, qtyUnsure, qtyFromList, qtyGuessed: !!r.qtyGuessed,
        levelUnsure: !!alts && alts.length > 1, priced, lo, hi, total: priced ? lo * qty : null, isBest: false, skip: false,
      };
    });
    const priced = rows.filter((r) => r.priced);
    for (const r of priced) r.skip = r.total < thr;
    const best = priced.filter((r) => !r.skip).sort((a, b) => b.total - a.total)[0];
    if (best) best.isBest = true;
    return { rows, bestIndex: best ? best.i : -1 };
  }

  // Диапазон «от–до» в одной единице (по большему значению)
  function moneyRange(lo, hi, ex) {
    const u = ex > 0 && hi < 1 ? ex : 1;
    return fmt(lo / u) + '–' + money(hi, ex);
  }

  // перевод подписи: в программе и тестах из модуля, на странице из подключённого i18n.js
  const T = (s) => {
    const I18n = typeof require === 'function' && typeof module === 'object' ? require('./i18n') : typeof self !== 'undefined' ? self.I18n : null;
    return I18n ? I18n.t(s) : s;
  };

  // Короткая подпись для метки (оверлей). kind: best | skip | normal | np (нет цены) | nf (не опознано)
  function labelText(r) {
    if (!r.item) return { text: T('не найдено'), kind: 'nf' };
    if (!r.priced) return { text: T('нет цены'), kind: 'np' };
    const q = r.qtyUnsure ? T(' кол-во?') : '';
    let text;
    if (r.levelUnsure && r.hi > r.lo) text = `${moneyRange(r.lo * r.qty, r.hi * r.qty, r.ex)} ${T('(уровень?)')}${q}`;
    else text = `${r.exact ? '' : '≈'}${money(r.total, r.ex)}${r.qty > 1 ? ` (${r.qty}×${money(r.lo, r.ex).replace(/ (Div|Ex)$/, '')})` : ''}${q}`;
    return { text: (r.isBest ? '★ ' : '') + text, kind: r.isBest ? 'best' : r.skip ? 'skip' : 'normal' };
  }

  return { fmt, money, moneyRange, vocab, run, labelText };
});
