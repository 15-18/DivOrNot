// Общий расчёт для страницы и оверлея: строки OCR → награды → цены → лучший вариант.
// Работает и в браузере (window.Evaluate), и в Node (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./match'));
  else root.Evaluate = factory(root.Match);
})(typeof self !== 'undefined' ? self : this, function (Match) {
  function fmt(v) {
    if (v == null || !Number.isFinite(v)) return '—';
    if (v >= 100) return v.toFixed(0);
    const s = String(Number(v.toFixed(1))); // один знак после точки, «10.0» пишем как «10»: в игре читать некогда
    return v > 0 && s === '0' ? '<0.1' : s;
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
    const runes = new Map(); // название → количество → руны рецепта
    for (const e of rewards || []) {
      if (e.runes) { if (!runes.has(e.name)) runes.set(e.name, new Map()); runes.get(e.name).set(e.qty, e.runes); }
      if (!known.has(e.name)) known.set(e.name, new Set());
      known.get(e.name).add(e.qty);
      if (!names.has(e.name)) {
        names.add(e.name);
        extra.push({ name: e.name, ...(e.english ? { english: e.english } : {}), value: null, noPrice: true, volume: null, category: 'Reward', unit: 'divine' });
      }
    }
    const items = priced.concat(extra);
    const exalt = priced.find((i) => (i.english || i.name) === 'Exalted Orb' && i.value > 0);
    return { items, index: Match.buildIndex(items), known, runes, ex: exalt ? exalt.value : 0, byName: new Map(items.map((i) => [i.name, i])) };
  }

  // ---------- руны реликвии ----------
  // Ценность рун по гайду стримера Fubgun по экспедициям (версия 1.0, декабрь 2026): Opulent важнее всех, затем
  // Power, Death, Bond, Oath, затем Time и Rebirth; остальные руны на порядок взятия почти не влияют.
  const RUNES = {
    Opulent: { weight: 40, name: 'богатства' },
    Power: { weight: 10, name: 'силы' }, Death: { weight: 10, name: 'смерти' }, Bond: { weight: 10, name: 'связи' }, Oath: { weight: 10, name: 'клятвы' },
    Time: { weight: 4, name: 'времени' }, Rebirth: { weight: 4, name: 'перерождения' },
  };
  const BIG = 7; // реликвии с таким числом рун выгоднее брать под конец
  const goodRunes = (runes) => [...new Set(runes || [])].filter((r) => RUNES[r]).sort((a, b) => RUNES[b].weight - RUNES[a].weight);
  const runeScore = (runes) => goodRunes(runes).reduce((s, r) => s + RUNES[r].weight, 0);
  const runeNames = (runes) => goodRunes(runes).map((r) => T(RUNES[r].name)).join(', ');

  // Что за реликвия: сколько на ней рун (по самой длинной строке списка) и какие ценные можно на неё нанести
  // → { slots, good: [руны], best: строка с самыми ценными рунами | null, advice } или null, если руны неизвестны
  function remnant(rows) {
    const known = rows.filter((r) => r.runes);
    if (known.length < 2) return null;
    const slots = Math.max(...known.map((r) => r.runes.length));
    const good = goodRunes(known.flatMap((r) => r.runes));
    const best = good.length ? [...known].sort((a, b) => runeScore(b.runes) - runeScore(a.runes) || (b.total || 0) - (a.total || 0))[0] : null;
    const advice = good.includes('Opulent') ? 'opulent' : slots >= BIG ? 'late' : good.length ? 'take' : slots <= 5 ? 'reroll' : 'plain';
    return { slots, good, best, advice };
  }

  const ADVICE = {
    opulent: 'Есть руна богатства: стоит брать.',
    late: 'Большая реликвия: такие выгоднее брать ближе к концу.',
    take: 'Есть ценные руны: стоит взять.',
    reroll: 'Ценных рун нет: в начале экспедиции выгоднее перебросить руны.',
    plain: 'Ценных рун нет.',
  };

  // Строки для заголовка поверх игры
  function remnantText(rows) {
    const r = remnant(rows);
    if (!r) return null;
    const lines = [T('Реликвия, рун: {0}. {1}', r.slots, T(ADVICE[r.advice]))];
    // одна и та же награда бывает в списке дважды с разным количеством: называем вместе с ним
    if (r.best) lines.push(T('Лучшие руны: {0} ({1})', r.best.item.name + (r.best.qty > 1 ? ' ×' + r.best.qty : ''), runeNames(r.best.runes)));
    return lines;
  }

  // ocrs — результаты распознавания (несколько проходов). over[i] = {qty?, name?} — ручные правки строки i.
  // opts.price(item) → цена в Div для награды, которой нет на poe.ninja (из трейда), opts.pending(item) → её ещё узнают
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
      const valueOf = (x) => (!x.noPrice && x.value != null ? x.value : opts.price ? opts.price(x) : null);
      const values = (alts || (item ? [item] : [])).map(valueOf).filter((x) => x != null);
      const priced = values.length > 0;
      const lo = priced ? Math.min(...values) : null;
      const hi = priced ? Math.max(...values) : null;
      const pending = !priced && !!item && !!opts.pending && opts.pending(item);
      // руны этой награды: по названию и количеству, а если количество прочиталось плохо, то по названию, когда рецепт один
      const recipes = item && v.runes.get(item.name);
      const runes = recipes ? recipes.get(qty) || (recipes.size === 1 ? [...recipes.values()][0] : null) : null;
      return {
        i, ex: v.ex, ln: r.ln, text: r.text, qty, item, alts, exact, qtyUnsure, qtyFromList, qtyGuessed: !!r.qtyGuessed, runes,
        levelUnsure: !!alts && alts.length > 1, priced, pending, lo, hi, total: priced ? lo * qty : null, isBest: false, skip: false,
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

  // «Умение: …», «Поддержка: …», «Уровень умения 20: …»: камни умений, цены у них нет. Распознавание путает буквы внутри слов
  // Перед словом бывает мусор от рамки, а от «Уровень умения 20:» иногда остаётся только число с двоеточием
  const SKILL_RE = /^.{0,8}?((уро\S{2,4}|у\S{2,5}ния)\s.{0,12}?\d{1,2}|уме\S{2,5}|по\S{0,3}ержка|skill(\s+level\s+\d{1,2})?|support)\s*[:;.•]|^\D{0,8}\d{1,2}\s*:/i;

  // перевод подписи: в программе и тестах из модуля, на странице из подключённого i18n.js
  const T = (s, ...args) => {
    const I18n = typeof require === 'function' && typeof module === 'object' ? require('./i18n') : typeof self !== 'undefined' ? self.I18n : null;
    return I18n ? I18n.t(s, ...args) : s.replace(/\{(\d)\}/g, (m, n) => args[n] ?? m);
  };

  // «Unique Ring», «Уникальное кольцо», «Random Currency»: что выпадет, неизвестно, и цену там не пишем. Строку, которую
  // не удалось опознать (в русском клиенте названия есть не у всех таких наград), узнаём по первому слову
  // Перед названием бывает мусор от рамки и количество, причём распознавание путает «x» с русской «х», а «1» с «l»
  const RANDOM_RE = /^[^a-zа-яё]*(?:(?:[\dli|]{1,2}\s*[xх×]|[xх×]\s*\d{1,2})[^a-zа-яё]*)?(?:(?:(?:very\s+)?rare\s+)?unique\s|random\s|(?:(?:очень\s+)?редк\S*\s+)?(?:уникальн|случайн))/i;
  const isRandom = (r) => !r.priced && RANDOM_RE.test((r.item ? r.item.english || r.item.name : r.text) || '');

  // Короткая подпись для метки (оверлей). kind: best | skip | normal | np (нет цены) | nf (не опознано) | rnd (случайная награда, без подписи)
  function labelText(r) {
    if (isRandom(r)) return { text: '', kind: 'rnd' };
    if (!r.item) return SKILL_RE.test(r.text || '') ? { text: T('нет цены'), kind: 'np' } : { text: T('не найдено'), kind: 'nf' };
    if (r.pending) return { text: '…', kind: 'np' };
    if (!r.priced) return { text: T('нет цены'), kind: 'np' };
    const q = r.qtyUnsure ? T(' кол-во?') : '';
    let text;
    if (r.levelUnsure && r.hi > r.lo) text = `${moneyRange(r.lo * r.qty, r.hi * r.qty, r.ex)} ${T('(уровень?)')}${q}`;
    else text = `${r.exact ? '' : '≈'}${money(r.total, r.ex)}${r.qty > 1 ? ` (${r.qty}×${money(r.lo, r.ex).replace(/ (Div|Ex)$/, '')})` : ''}${q}`;
    return { text: (r.isBest ? '★ ' : '') + text, kind: r.isBest ? 'best' : r.skip ? 'skip' : 'normal' };
  }

  return { fmt, money, moneyRange, vocab, run, isRandom, labelText, remnant, remnantText, runeNames };
});
