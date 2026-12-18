'use strict';
// Массовая проверка прайс-чекера без игры и без сети: по справочникам трейда (кэш на диске) строятся тестовые
// предметы и моды и прогоняются через наш разбор и подбор фильтров. Показывает, что чекер «не узнаёт».
//   node tools/audit.js [папка-с-данными] [--json отчёт.json]
// Что проверяется:
//   1. Все базы: разбор редкого и магического предмета (база находится по названию).
//   2. Все уникальные: разбор, запрос по имени и базе.
//   3. Валюта и камни: тип запроса, есть ли цена на poe.ninja (иначе придётся идти в трейд).
//   4. Все моды (explicit/implicit/fractured/crafted/enchant/rune/desecrated/sanctum/skill): строка мода в формате игры
//      превращается в нужный стат трейда.
//   5. Категории предметов трейда и таблица «класс предмета → категория».
// Это проверка по формату трейда, а не по настоящим текстам игры: реальные строки могут отличаться.

const fs = require('fs');
const path = require('path');
const { TradeData, normText } = require('../src/trade-data');
const { PriceChecker } = require('../src/pricing');
const { parseItem, parseModLine, resolveBase } = require('../src/item-parser');

const args = process.argv.slice(2);
const jsonIdx = args.indexOf('--json');
const jsonOut = jsonIdx >= 0 ? args[jsonIdx + 1] : null;
const dataDir = args.find((a, i) => !a.startsWith('--') && i !== jsonIdx + 1) || path.join(process.env.APPDATA || '.', 'poe2-hub', 'data');

const data = new TradeData({ client: null, dataDir, ttlMs: Infinity });
const report = { dataDir, sections: {} };
const bad = (name) => (report.sections[name] = report.sections[name] || { total: 0, ok: 0, failures: [] });
function check(section, ok, info) {
  const s = bad(section);
  s.total++;
  if (ok) s.ok++; else s.failures.push(info);
}

function ninjaStub() {
  let items = [];
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dataDir, 'cache.json'), 'utf8'));
    for (const [k, v] of Object.entries(c.overview || {})) for (const i of (v.items || v.rows || [])) items.push(i);
  } catch { /* нет кэша цен */ }
  return { items, get: async () => ({ league: 'Test', items }) };
}

const TAG = { implicit: ' (implicit)', rune: ' (rune)', enchant: ' (enchant)', desecrated: ' (desecrated)', fractured: ' (fractured)', crafted: ' (crafted)' };
const stripBrackets = (s) => s.replace(/\[([^\]|]*\|)?([^\]]*)\]/g, '$2');

(async () => {
  await data.ready();
  const checker = new PriceChecker({ trade: null, data, ninja: ninjaStub(), getLeague: () => 'Test' });
  const nin = new Set(checker.ninja.items.map((i) => String(i.name).toLowerCase()));

  // ---- 1. базы ----
  for (const g of data.raw.items) {
    if (g.id === 'currency' || g.id === 'gem') continue;
    for (const e of g.entries) {
      if (e.flags && e.flags.unique) continue;
      const base = e.type;
      const rare = parseItem(`Rarity: Rare\nTest Name\n${base}\n--------\nItem Level: 80\n--------\n+7 to Strength`);
      check('bases:rare', !!rare && rare.baseType === base, { group: g.id, base, got: rare && rare.baseType });
      const magic = parseItem(`Rarity: Magic\nSturdy ${base} of the Whale\n--------\nItem Level: 80`);
      if (magic) resolveBase(magic, data.baseTypes);
      check('bases:magic', !!magic && magic.baseType === base, { group: g.id, base, got: magic && magic.baseType });
    }
  }

  // ---- 2. уникальные ----
  for (const [name, list] of data.uniques) {
    for (const e of list) {
      const a = await checker.analyze(`Rarity: Unique\n${name}\n${e.type}\n--------\nItem Level: 80\n--------\n+7 to Strength`);
      const q = a && checker.buildQuery(a).query;
      check('uniques', !!a && a.kind === 'unique' && a.item.name === name && a.item.baseType === e.type && q.name === name && q.type === e.type, { name, base: e.type });
    }
  }
  report.uniqueNamesWithSeveralBases = [...data.uniques].filter(([, l]) => l.length > 1).map(([n, l]) => `${n}: ${l.map((x) => x.type).join(' / ')}`);

  // ---- 3. валюта и камни ----
  const gemsGroup = data.raw.items.find((g) => g.id === 'gem');
  const currencyGroup = data.raw.items.find((g) => g.id === 'currency');
  const currencyNames = new Set([...(currencyGroup ? currencyGroup.entries.map((e) => e.type) : []), ...[...data.currencyName.values()]]);
  for (const name of currencyNames) {
    const a = await checker.analyze(`Item Class: Stackable Currency\nRarity: Currency\n${name}\n--------\nStack Size: 3/20\n--------\nSome description`);
    const q = a && checker.buildQuery(a).query;
    check('currency:query', !!a && (a.kind === 'currency' || a.kind === 'gem') && q.type === name, { name, kind: a && a.kind, type: q && q.type });
    check('currency:ninja', nin.has(name.toLowerCase()), { name }); // нет на poe.ninja: цена из трейда (медленнее)
  }
  for (const e of (gemsGroup ? gemsGroup.entries : [])) {
    const a = await checker.analyze(`Item Class: Skill Gems\nRarity: Gem\n${e.type}\n--------\nLevel: 5\n--------\nSome description`);
    const q = a && checker.buildQuery(a).query;
    check('gems', !!a && a.kind === 'gem' && q.type === e.type && a.item.gemLevel === 5, { name: e.type, kind: a && a.kind });
  }

  // ---- 4. моды ----
  const GROUPS = ['explicit', 'implicit', 'fractured', 'crafted', 'enchant', 'rune', 'desecrated', 'sanctum', 'skill'];
  let ambiguous = 0;
  for (const g of data.raw.stats) {
    if (!GROUPS.includes(g.id)) continue;
    const byText = new Map();
    for (const e of g.entries) { const k = normText(stripBrackets(e.text)); byText.set(k, (byText.get(k) || 0) + 1); }
    for (const e of g.entries) {
      const lines = stripBrackets(e.text).split('\n');
      if (lines.length > 1) {
        // длинный мод: строки идут отдельно друг за другом (или одной строкой, если игра их не переносит)
        let k = 7;
        const lineOf = (l) => l.replace(/#/g, () => String((k += 2))) + (TAG[g.id] || '');
        const sep = await checker.analyze(`Rarity: Rare\nTest\nRing\n--------\nItem Level: 80\n--------\n${lines.map(lineOf).join('\n')}`);
        const one = await checker.analyze(`Rarity: Rare\nTest\nRing\n--------\nItem Level: 80\n--------\n${lineOf(lines.join(' '))}`);
        const okSep = sep && sep.mods.length === 1 && sep.mods[0].statId && (sep.mods[0].altIds || [sep.mods[0].statId]).includes(e.id);
        const okOne = one && one.mods.length === 1 && one.mods[0].statId && (one.mods[0].altIds || [one.mods[0].statId]).includes(e.id);
        check(`mods:${g.id}:multiline(строки отдельно)`, !!okSep, { id: e.id, text: e.text, mods: sep && sep.mods.map((m) => m.statId) });
        check(`mods:${g.id}:multiline(одной строкой)`, !!okOne, { id: e.id, text: e.text });
        continue;
      }
      let n = 7;
      const line = lines[0].replace(/#/g, () => String((n += 2)));
      const mod = parseModLine(line + (TAG[g.id] || ''), null);
      const hit = data.matchMod(mod);
      const same = hit && normText(stripBrackets(hit.text)) === normText(stripBrackets(e.text));
      const exact = hit && (hit.alts || [hit.id]).includes(e.id);
      if (byText.get(normText(stripBrackets(e.text))) > 1) ambiguous++;
      check(`mods:${g.id}`, !!same, { id: e.id, text: e.text, line, got: hit && `${hit.id} «${hit.text}»` });
      check(`mods:${g.id}:exactId`, !!exact, { id: e.id, text: e.text, got: hit && hit.id });
      // постоянные числа не должны попадать в значения для фильтра: «#» в тексте стата = числа в строке
      const hashes = (e.text.match(/#/g) || []).length;
      check(`mods:${g.id}:values`, !!hit && hit.valueIdx.length === hashes, { id: e.id, text: e.text, line, valueIdx: hit && hit.valueIdx, hashes });
    }
  }
  report.ambiguousStatTexts = ambiguous;

  // ---- 5. категории ----
  const cats = data.raw.filters.find((f) => f.id === 'type_filters').filters.find((f) => f.id === 'category').option.options.map((o) => o.id).filter(Boolean);
  const CLASS = require('../src/trade-data').CLASS_TO_CATEGORY || null;
  report.categories = { inTrade: cats };
  if (CLASS) {
    const mapped = new Set(Object.values(CLASS));
    report.categories.withoutClassMapping = cats.filter((c) => !mapped.has(c));
    report.categories.mappedButMissingInTrade = [...mapped].filter((c) => !cats.includes(c));
  }

  // ---- итог ----
  const rows = Object.entries(report.sections).map(([k, s]) => ({ section: k, total: s.total, ok: s.ok, failed: s.total - s.ok, pct: s.total ? (100 * s.ok / s.total).toFixed(1) + '%' : '-' }));
  console.table(rows);
  console.log('Одинаковый текст у нескольких статов трейда (подбор берёт первый):', ambiguous);
  if (report.uniqueNamesWithSeveralBases.length) console.log('Уникальные с одним именем на нескольких базах:', report.uniqueNamesWithSeveralBases.length);
  if (CLASS) console.log('Категории трейда без таблицы классов:', report.categories.withoutClassMapping.join(', ') || '—');
  if (jsonOut) { fs.writeFileSync(jsonOut, JSON.stringify(report, null, 1)); console.log('Отчёт:', jsonOut); }
})().catch((e) => { console.error(e); process.exit(1); });
