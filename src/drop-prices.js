'use strict';
// Цены предметов из списка добычи босса: уникальные из разделов уников poe.ninja, ключи из общих категорий
function makeDropPrices({ ninja, getLeague }) {
  return async function dropPrices(boss) {
    const league = getLeague() || '';
    const snap = await (ninja.current ? ninja.current(league) : ninja.get(league));
    const prices = new Map();
    for (const i of snap.items || []) if (i.value != null) prices.set(i.name, { div: i.value, listings: null });
    const wanted = boss.drops.map((d) => d.name).filter((n) => !prices.has(n));
    const uniques = await ninja.uniques(snap.league, wanted);
    for (const [name, v] of uniques) prices.set(name, v);
    const times = [snap.updatedAt, uniques.updatedAt].filter(Boolean);
    const ex = (snap.items || []).find((i) => i.name === 'Exalted Orb' && i.value > 0);
    const rows = boss.drops.map((d) => {
      const p = prices.get(d.name);
      return { name: d.name, div: p ? p.div : null, listings: p ? p.listings : null };
    });
    return { rows, exDiv: ex ? ex.value : 0, league: snap.league, updatedAt: times.length ? Math.min(...times) : null };
  };
}

module.exports = { makeDropPrices };
