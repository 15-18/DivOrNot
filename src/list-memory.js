'use strict';
// Длинный список наград показывает только часть строк, и самая дорогая может быть за краем. Здесь складываются строки,
// которые уже были видны: по совпадающим соседям новый вид прикладывается к старому.

// rows: [{ key, total }] сверху вниз. total: цена всей награды (null, если неизвестна)
class ListMemory {
  constructor() { this.known = []; }

  reset() { this.known = []; }

  // Место нового вида в запомненном: сдвиг, при котором совпадает больше всего строк, или null
  _offset(rows) {
    let best = null, most = 0;
    for (let o = -(rows.length - 1); o < this.known.length; o++) {
      let same = 0, differ = 0;
      for (let i = 0; i < rows.length; i++) {
        const k = this.known[i + o];
        if (!k) continue;
        if (k.key === rows[i].key) same++; else differ++;
      }
      // одна строка могла прочитаться иначе; но большинство на перекрытии должно совпасть
      if (same >= Math.min(3, rows.length, this.known.length) && same > differ * 2 && same > most) { most = same; best = o; }
    }
    return best;
  }

  // → { above, below }: строка за верхним или нижним краем, которая дороже всех видимых, или null
  see(rows) {
    const none = { above: null, below: null };
    if (!rows.length) return none;
    let o = this.known.length ? this._offset(rows) : null;
    if (o == null) { this.known = rows.map((r) => ({ ...r })); return none; } // другой список: прежнее забываем
    if (o < 0) { this.known = [...rows.slice(0, -o).map((r) => ({ ...r })), ...this.known]; o = 0; }
    rows.forEach((r, i) => { this.known[o + i] = { ...r }; });
    const top = (list) => list.reduce((b, r) => (r.total != null && (!b || r.total > b.total) ? r : b), null);
    const seen = top(rows);
    const beats = (r) => (r && (!seen || r.total > seen.total) ? r : null);
    const above = beats(top(this.known.slice(0, o))), below = beats(top(this.known.slice(o + rows.length)));
    // называем одну сторону: ту, где дороже
    if (above && below) return above.total >= below.total ? { above, below: null } : { above: null, below };
    return { above, below };
  }
}

module.exports = { ListMemory };
