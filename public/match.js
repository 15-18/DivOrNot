// Разбор строк вида «3x Perfect Regal Orb» и поиск предмета по названию.
// Работает и в браузере (window.Match), и в Node (require) для тестов.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Match = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // Буквы и цифры любого языка. ё = е (так читает OCR); между иероглифами пробелы убираются: OCR вставляет их сам.
  const NO_SPACE = /(?<=[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]) (?=[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af])/g;
  const norm = (s) =>
    String(s)
      .toLowerCase()
      .replace(/['’`]/g, '')
      .replace(/ё/g, 'е')
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
      .trim()
      .replace(NO_SPACE, '');
  // Похоже на название: несколько букв подряд (иероглифам хватает двух)
  const wordy = (s) => /\p{L}{4}/u.test(s) || /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]{2}/.test(s);

  // Что OCR читает вместо «1x»: «lx», «Ix», «tx», «'x», «|x». Цифры («3x») читаются обычно верно.
  const QTY_RE = /^\s*(\d+|[lI|!t'‘’`i])\s*[xх×k]\s+(.+?)\s*$/i; // «k»: так OCR иногда читает «x»

  // «3x Name», «3 x Name», «3х Name» (кириллическая х), «3 Name» или просто «Name».
  // requireQty: принимать только строки с явным количеством (для распознавания с экрана).
  function parseLine(line, opts = {}) {
    const s = String(line);
    let m = /^\s*(\d+)\s*[xх×]\s*(.+?)\s*$/i.exec(s);
    if (m) return { qty: Number(m[1]), text: m[2] };
    m = QTY_RE.exec(s);
    if (m) return { qty: /^\d+$/.test(m[1]) ? Number(m[1]) : 1, text: m[2] };
    if (opts.requireQty) return null;
    m = /^\s*(\d+)\s+(.+?)\s*$/.exec(s);
    if (m) return { qty: Number(m[1]), text: m[2] };
    const t = s.trim();
    return t ? { qty: 1, text: t } : null;
  }

  // Символы, которые OCR путает между собой: замена одного на другой стоит дешевле обычной.
  const CONFUSABLE = new Set(['i1', 'l1', 'il', 's5', 's8', 'o0', 'b8', 'g9', 'z2', 't1', 'uv', 'nh']);
  const sub = (a, b) => (a === b ? 0 : CONFUSABLE.has(a + b) || CONFUSABLE.has(b + a) ? 0.3 : 1);

  // Расстояние Левенштейна с удешевлёнными заменами похожих символов.
  function distance(a, b) {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + sub(a[i - 1], b[j - 1]));
      }
      prev = cur;
    }
    return prev[b.length];
  }

  function buildIndex(items) {
    return items.map((it) => {
      const n = norm(it.name);
      return { it, n, tokens: new Set(n.split(' ')) };
    });
  }

  function scoreOf(e, q, qt) {
    if (e.n === q) return 1;
    let score = 0;
    if (e.n.includes(q) || q.includes(e.n)) score = 0.85 - Math.min(0.3, Math.abs(e.n.length - q.length) / 100);
    else {
      let hit = 0;
      for (const t of qt) if (e.tokens.has(t)) hit++;
      score = (0.7 * hit) / Math.max(qt.length, e.tokens.size);
    }
    // Побуквенное сходство для ошибок распознавания («Hum» вместо «Hunt»). Потолок 0.95: это не точное совпадение.
    const lev = 0.95 * (1 - distance(q, e.n) / Math.max(q.length, e.n.length));
    return Math.max(score, lev);
  }

  // Возвращает лучшее совпадение или null. exact = названия совпали полностью.
  // alts: если несколько разных предметов подходят одинаково хорошо (например, Thaumaturgic Flux разных уровней
  // при нечитаемой цифре), здесь все они, а item = самый торгуемый из них.
  function find(index, text) {
    const q = norm(text);
    if (!q) return null;
    const qt = q.split(' ');
    let best = null;
    let bestScore = 0;
    const scored = [];
    for (const e of index) {
      const score = scoreOf(e, q, qt);
      scored.push({ e, score });
      const better = score > bestScore || (score === bestScore && best && (e.it.volume || 0) > (best.it.volume || 0));
      if (better) {
        best = e;
        bestScore = score;
      }
    }
    if (!best || bestScore < 0.5) return null;
    const res = { item: best.it, exact: bestScore === 1, score: bestScore };
    if (bestScore < 1) {
      const alts = scored.filter((s) => bestScore - s.score < 0.02 && s.score >= 0.5).map((s) => s.e.it);
      if (alts.length > 1) res.alts = alts;
    }
    return res;
  }

  const MIN_SCORE = 0.65; // ниже этого считаем, что предмет не найден
  
  // Строки OCR → награды. ocrs: результаты распознавания (можно несколько проходов с разным масштабом,
  // тогда для каждой строки списка выбирается лучший вариант чтения).
  // Возвращает [{ ln, qty, text, m, qtyGuessed }], m = результат find или null.
  // Совпадение для строки OCR. Название предмета внутри более длинного текста («Verisium» в «Verisium Pile») не считаем:
  // лишние слова значат, что это другой предмет.
  // В окне экспедиции умения подписаны «Skill Level 20: X», «Skill: X», «Support: X», в списке наград они «X (Level 20)» и «X».
  function canon(text) {
    let m = /^\s*skill\s+level\s+(\d{1,2})[^a-z]*\s*(.+)$/i.exec(text);
    if (m) return `${m[2].trim()} (Level ${m[1]})`;
    m = /^\s*(?:skill|support)\s*[:;.,]\s*(.+)$/i.exec(text);
    return m ? m[1].trim() : text;
  }

  function lookup(index, rawText) {
    const text = canon(rawText);
    const m = find(index, text);
    if (!m || m.score < MIN_SCORE) return null;
    const nq = norm(text), ni = norm(m.item.name);
    if (!m.exact && nq !== ni && nq.includes(ni) && nq.length - ni.length >= 4) return null;
    return m;
  }

  function recognizeRows(ocrs, index) {
    const cands = [];
    for (const ocr of ocrs) {
      const strict = [];
      const loose = [];
      for (const ln of ocr.lines) {
        if (/\bdiv\b/i.test(ln.text)) continue; // наши же метки или цена на экране
        const p = parseLine(ln.text, { requireQty: true });
        if (p) {
          strict.push({ ln, qty: p.qty, text: p.text, m: lookup(index, p.text), qtyGuessed: false });
        } else loose.push(ln);
      }
      // Строки без читаемого «1x»: берём, если они стоят в одной колонке со строками списка (правый край рядом).
      const tol = Math.max(12, ocr.width * 0.012);
      let edges = strict.filter((r) => r.m).map((r) => r.ln.x + r.ln.w).sort((x, y) => x - y);
      // Нет ни одной награды с ценой (например, список из умений): ищем колонку по выравниванию строк по правому краю
      let colMode = false;
      if (!edges.length) {
        const rights = loose.filter((l) => wordy(l.text) && !/\d{3}/.test(l.text)).map((l) => l.x + l.w);
        let bestCol = [];
        for (const r0 of rights) {
          const col = rights.filter((r) => Math.abs(r - r0) <= tol);
          if (col.length > bestCol.length) bestCol = col;
        }
        if (bestCol.length >= 3) { edges = bestCol.sort((x, y) => x - y); colMode = true; }
      }
      if (edges.length) {
        const med = edges[Math.floor(edges.length / 2)];
        for (const ln of loose) {
          if (Math.abs(ln.x + ln.w - med) > tol) continue;
          const text = ln.text.replace(/\s+[a-z!|]$/i, ''); // одиночный мусорный символ в конце строки
          if (!wordy(text) || /\d{3}/.test(text)) continue; // не название награды
          const hit = lookup(index, text);
          if (hit || colMode) strict.push({ ln, qty: 1, text, m: hit, qtyGuessed: true });
        }
      }
      cands.push(...strict);
    }
    // одна строка списка могла прочитаться в нескольких проходах: группируем чтения по высоте
    const quality = (r) => (r.m ? (r.qtyGuessed ? 1 : 2) + r.m.score : 0);
    const cy = (r) => r.ln.y + r.ln.h / 2;
    const groups = [];
    for (const r of cands.sort((a, b) => cy(a) - cy(b))) {
      const g = groups[groups.length - 1];
      if (g && Math.abs(cy(g.ref) - cy(r)) < Math.max(g.ref.ln.h, r.ln.h) * 0.8) {
        g.reads.push(r);
        if (quality(r) > quality(g.ref)) g.ref = r;
      } else groups.push({ ref: r, reads: [r] });
    }
    const rowsOut = groups.map((g) => {
      const row = { ...g.ref, readCount: g.reads.length, qtyConflict: false };
      // название точно прочиталось хотя бы в одном проходе — «≈» не нужен
      if (row.m && !row.m.exact && g.reads.some((r) => r.m && r.m.exact && r.m.item === row.m.item)) row.m = { ...row.m, exact: true, alts: undefined };
      // Количество голосуем по всем чтениям строки: явно прочитанная цифра надёжнее «tx/lx» (так OCR читает «1x»)
      const votes = new Map();
      for (const r of g.reads) {
        if (r.qtyGuessed) continue;
        const m = /^\s*(\d+)/.exec(r.ln.text);
        if (m) votes.set(r.qty, (votes.get(r.qty) || 0) + 1);
      }
      if (votes.size) {
        const sorted = [...votes].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
        row.qty = sorted[0][0];
        row.qtyGuessed = false;
        row.qtyConflict = votes.size > 1;
      }
      return row;
    });
    // Посторонний текст на экране (чат, боковые панели) отбрасываем: строки списка стоят в одной колонке, правый край общий.
    const edgeOf = (r) => r.ln.x + r.ln.w;
    const matched = rowsOut.filter((r) => r.m).map(edgeOf).sort((x, y) => x - y);
    if (matched.length >= 2) {
      const med = matched[Math.floor(matched.length / 2)];
      const tol = 2.5 * Math.max(12, (ocrs[0].width || 0) * 0.012);
      return rowsOut.filter((r) => Math.abs(edgeOf(r) - med) <= tol);
    }
    return rowsOut;
  }

  // Самые подходящие предметы для текста (для ручного выбора, если OCR не уверен).
  function candidates(index, text, n = 8) {
    const q = norm(text);
    if (!q) return [];
    const qt = q.split(' ');
    return index
      .map((e) => ({ item: e.it, score: scoreOf(e, q, qt) }))
      .filter((c) => c.score >= 0.5)
      .sort((a, b) => b.score - a.score || (b.item.volume || 0) - (a.item.volume || 0))
      .slice(0, n);
  }

  return { norm, parseLine, buildIndex, find, distance, recognizeRows, candidates, lookup, canon, MIN_SCORE };
});
