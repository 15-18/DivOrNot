'use strict';
const { t: T } = require('../public/i18n');
// Что сравнивать с ячейками окна ритуала и что подписать на узнанных предметах
const crypto = require('crypto');
const Evaluate = require('../public/evaluate');

// Омены, сферы, ключи и уники бывают в дарах постоянно. Остальные разделы редко, поэтому для них нужно сходство выше:
// иначе на сотнях лишних картинок находится что-то похожее на кусок чужого предмета
const USUAL = new Set(['Ritual', 'Currency', 'Fragments']);
const FEW = 20; // при таком числе предложений цена уника неточная

// «50.0 Ex» → «50 Ex»: подпись должна помещаться в ячейку
const short = (s) => s.replace(/(\.\d*?)0+(?=$| |–)/g, '$1').replace(/\.(?=$| |–)/g, '');

const iconKey = (url) => 'u-' + crypto.createHash('sha1').update(url).digest('hex').slice(0, 16);

// Сколько клеток занимает предмет: записано в адресе картинки (web.poecdn.com/gen/image/<base64>/…)
function footprint(url) {
  try {
    const o = JSON.parse(Buffer.from(url.match(/\/gen\/image\/([^/]+)\//)[1], 'base64').toString('utf8'))[2];
    return { w: o.w || 1, h: o.h || 1 };
  } catch {
    return { w: 1, h: 1 };
  }
}

// По одной записи на картинку уника. Из вариантов берётся не осквернённый с наибольшим числом предложений.
function uniqueRefs(rows) {
  const byIcon = new Map();
  for (const r of rows || []) {
    if (!r.icon || r.div == null) continue;
    const prev = byIcon.get(r.icon);
    const better = !prev || (prev.corrupted && !r.corrupted) || (!!prev.corrupted === !!r.corrupted && (r.listings || 0) > (prev.listings || 0));
    if (better) byIcon.set(r.icon, r);
  }
  return [...byIcon].map(([icon, r]) => ({ key: iconKey(icon), icon, ...footprint(icon), unique: true, items: [{ name: r.name, value: r.div, listings: r.listings }] }));
}

// В дарах бывает не только «своё» (омены, сферы, ключи), но и идолы и прочее, поэтому сравниваются предметы всех разделов.
// По одной записи на картинку: у обычной, Greater и Perfect сферы картинка общая
function ritualRefs(items, uniques = []) {
  const byIcon = new Map();
  for (const i of items || []) {
    if (!i.icon || i.value == null) continue;
    if (!byIcon.has(i.icon)) byIcon.set(i.icon, { key: i.slug, icon: i.icon, w: 1, h: 1, items: [], ...(USUAL.has(i.category) ? {} : { strict: true }) });
    byIcon.get(i.icon).items.push(i);
  }
  const own = [...byIcon.values()];
  // в таком порядке картинки и готовятся: редкие в дарах в конце
  return [...own.filter((r) => !r.strict), ...uniqueRefs(uniques), ...own.filter((r) => r.strict)];
}

// found: [{ key, alts, x, y, size, width, height, deferred }] из окна распознавания; thr в Div. Возвращает { labels, head, … }
function ritualLabels(found, refs, { exDiv = 0, thr = 0 } = {}) {
  const byKey = new Map(refs.map((r) => [r.key, r]));
  const labels = [];
  for (const f of found || []) {
    // alts: картинки, неотличимые от найденной; тогда показывается разброс цен по всем
    const same = [f.key, ...(f.alts || [])].map((k) => byKey.get(k)).filter(Boolean);
    if (!same.length) continue;
    const items = same.flatMap((r) => r.items);
    const values = items.map((i) => i.value);
    const low = Math.min(...values), high = Math.max(...values);
    const unique = !!same[0].unique;
    const family = !unique && items.length > 1;
    const names = [...new Set(items.map((i) => i.name))];
    const name = unique ? names.join(' / ') : names.sort((a, b) => a.length - b.length)[0];
    const range = high > low;
    const price = short(range ? Evaluate.moneyRange(low, high, exDiv) : Evaluate.money(high, exDiv));
    // вилка в две строки, иначе подписи соседних ячеек налезают друг на друга
    let text = range ? `${short(Evaluate.money(low, exDiv))}\n${T('до {0}', short(Evaluate.money(high, exDiv)))}` : price;
    if (unique) {
      const few = items.some((i) => i.listings != null && i.listings < FEW);
      // название уника подписывается, когда предмет широкий: так видно, что он узнан правильно
      text = (f.width > f.size * 1.5 ? name + '\n' : '') + price + (few ? ' ?' : '');
    }
    labels.push({ x: f.x, y: f.y, size: f.size, width: f.width || f.size, height: f.height || f.size, name, unique, family, low, high, deferred: !!f.deferred, price, text, kind: thr && high < thr ? 'skip' : 'normal' });
  }
  // лучшее выбирается по гарантированной цене: у семейства это самый дешёвый вариант
  const best = labels.filter((l) => l.kind !== 'skip').sort((a, b) => b.low - a.low)[0];
  if (best) best.kind = 'best';
  return {
    labels,
    head: best ? T('Самое дорогое: {0}{1} — {2}{3}', best.name, best.unique ? T(' (уник)') : '', best.price, best.deferred ? T(' (отложен)') : '') : '',
    families: labels.some((l) => l.family),
    uniques: labels.some((l) => l.unique),
  };
}

// Свежие цены и всё, что может лежать в окне ритуала: все предметы с ценами и уники
async function ritualCatalog(ninja, league) {
  const snap = await ninja.current(league);
  const { rows } = await ninja.uniqueCatalog(snap.league);
  const refs = ritualRefs(snap.items, rows);
  const ex = snap.items.find((i) => i.name === 'Exalted Orb' && i.value > 0);
  return { snap, refs, keys: refs.map((r) => ({ key: r.key, w: r.w, h: r.h, ...(r.strict ? { strict: true } : {}), ...(r.unique ? { unique: true } : {}) })), exDiv: ex ? ex.value : 0 };
}

module.exports = { ritualCatalog, ritualRefs, uniqueRefs, ritualLabels, footprint, iconKey };
