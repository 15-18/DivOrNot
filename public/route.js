'use strict';
// Маршрут взрывчатки в экспедиции: куда и в каком порядке ставить заряды, чтобы накрыть самое ценное.
// Заряды ставятся цепочкой: первый не дальше range от детонатора, каждый следующий не дальше range от предыдущего,
// взрыв накрывает всё в радиусе blast. Порядок важен: реликвии выгоднее взять раньше, чтобы их руны действовали
// на всё следующее, а с пометкой late (7+ рун) наоборот в конце. Без зависимостей: работает в программе и в тестах.
(function (root) {
  const WEIGHTS = { remnant: 10, reward: 6, mystery: 5, glow: 3, chest: 2, poi: 1 };

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  // Точки, куда имеет смысл ставить заряд: сами значки и, для соседних, места, откуда взрыв накрывает оба:
  // середина между ними и две точки по бокам (у края радиуса, оттуда дальше дотянуться следующим зарядом)
  function spots(targets, blast) {
    const out = targets.map((t) => ({ x: t.x, y: t.y }));
    const r = blast * 0.98;
    for (let i = 0; i < targets.length; i++) {
      for (let j = i + 1; j < targets.length; j++) {
        const a = targets[i], b = targets[j], d = dist(a, b);
        if (d > r * 2) continue;
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        out.push({ x: mx, y: my });
        if (!d) continue;
        const h = Math.sqrt(r * r - (d * d) / 4), ux = -(b.y - a.y) / d, uy = (b.x - a.x) / d;
        out.push({ x: mx + ux * h, y: my + uy * h }, { x: mx - ux * h, y: my - uy * h });
      }
    }
    return out;
  }

  // Камера игры смотрит под углом, поэтому круг на земле выглядит на экране и на карте эллипсом: по высоте он в
  // TILT раз меньше, чем по ширине. range и blast задаются по ширине.
  const TILT = 0.72;

  // targets: [{ type, x, y, value?, late? }] → { charges: [{ x, y, gets: [номера целей] }], score, total }
  // total: сколько ценности (без надбавок за порядок) накрыто
  function planRoute(targets, { tilt = TILT, start, ...options }) {
    const flat = (p) => ({ ...p, y: p.y / tilt }); // вид сверху: здесь круг снова круг
    const plan = planFlat(targets.map(flat), { ...options, start: flat(start) });
    return { ...plan, charges: plan.charges.map((c) => ({ ...c, y: c.y * tilt })) };
  }

  function planFlat(targets, { start, count, range, blast, weights = WEIGHTS, early = 0.5, width = 1500 }) {
    const value = targets.map((t) => (t.value != null ? t.value : weights[t.type] || 0));
    const ordered = targets.map((t) => t.type === 'remnant');
    const worth = (i, step) => {
      if (!ordered[i] || count < 2) return value[i];
      const late = step / (count - 1);
      return value[i] * (1 + early * (targets[i].late ? late : 1 - late));
    };
    const base = spots(targets, blast);
    let states = [{ x: start.x, y: start.y, got: 0n, score: 0, path: [] }];
    let best = states[0];

    for (let step = 0; step < count; step++) {
      const next = new Map();
      for (const s of states) {
        const moves = base.filter((c) => dist(s, c) <= range + 1e-6);
        // до дальних целей идут промежуточными зарядами: шаг в их сторону на всю длину
        targets.map((t, i) => ({ t, i, d: dist(s, t) }))
          .filter((o) => !(s.got >> BigInt(o.i) & 1n) && o.d > range)
          .sort((a, b) => value[b.i] / b.d - value[a.i] / a.d)
          .slice(0, 6)
          .forEach(({ t, d }) => moves.push({ x: s.x + ((t.x - s.x) * range) / d, y: s.y + ((t.y - s.y) * range) / d }));

        for (const c of moves) {
          let got = s.got, score = s.score;
          const gets = [];
          for (let i = 0; i < targets.length; i++) {
            const bit = 1n << BigInt(i);
            if (got & bit || dist(c, targets[i]) > blast) continue;
            got |= bit;
            score += worth(i, step);
            gets.push(i);
          }
          const key = `${got}:${Math.round(c.x / 4)}:${Math.round(c.y / 4)}`;
          const old = next.get(key);
          if (old && old.score >= score) continue;
          // чем ближе к ещё не взятому, тем перспективнее это место
          let ahead = 0;
          for (let i = 0; i < targets.length; i++) {
            if (!(got >> BigInt(i) & 1n)) ahead += value[i] / (1 + dist(c, targets[i]) / range) ** 3;
          }
          next.set(key, { x: c.x, y: c.y, got, score, rank: score + ahead, path: [...s.path, { x: c.x, y: c.y, gets }] });
        }
      }
      if (!next.size) break;
      states = [...next.values()].sort((a, b) => b.rank - a.rank).slice(0, width);
      for (const s of states) if (s.score > best.score) best = s;
    }

    const charges = best.path.slice();
    while (charges.length && !charges[charges.length - 1].gets.length) charges.pop();
    const total = charges.reduce((sum, c) => sum + c.gets.reduce((n, i) => n + value[i], 0), 0);
    return { charges, score: best.score, total };
  }

  const api = { planRoute, WEIGHTS, TILT };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ExpeditionRoute = api;
})(this);
