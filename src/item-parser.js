'use strict';
// Разбор текста предмета PoE2, который игра кладёт в буфер обмена по Ctrl+C (обычный вид)
// и по Ctrl+Alt+C (расширенный: строки вида { Prefix Modifier "…" (Tier: 4) — … } и диапазоны 27(20-30)).
// Работает без внешних данных: названия модов превращаются в шаблоны «# to maximum Life», дальше их сопоставляет tradedata.js.

const { detect, normalize, stripSuperior } = require('./lang');

const RARITIES = new Set(['Normal', 'Magic', 'Rare', 'Unique', 'Currency', 'Gem', 'Quest', 'Divination Card']);
const TAG_RE = /\s+\((implicit|rune|enchant|desecrated|fractured|crafted)\)\s*$/i;
const RANGE_RE = /(-?\d+(?:\.\d+)?)\((-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\)/g;
const NUM_RE = /[+-]?\d+(?:\.\d+)?/g;
// Строки-флаги: не моды
const FLAG_LINES = new Set(['corrupted', 'mirrored', 'unidentified', 'fractured item', 'unmodifiable', 'sanctified', 'split']);
// Начала строк, которые не являются модами (инструкции, цена владельца и т.п.)
const NON_MOD_START = /^(Right Click|Place |Can be used|Note:|Shift Click|Travel to|Creates |Use |Stack Size|Limited to)/i;

function num(s) {
  return Number(String(s).replace(/^\+/, ''));
}

function splitSections(text) {
  const sections = [[]];
  for (const raw of String(text).replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (/^-{6,}$/.test(line)) sections.push([]);
    else if (line) sections[sections.length - 1].push(line);
  }
  return sections.filter((s) => s.length);
}

// «{ Prefix Modifier "Shocking" (Tier: 4) — Damage }» → описание заголовка мода
function parseHeader(line) {
  const m = line.match(/^\{\s*(.*?)\s*\}$/);
  if (!m) return null;
  const inner = m[1];
  const kind = (inner.match(/\b(Prefix|Suffix|Implicit|Unique|Enchant|Crafted)\b/i) || [])[1];
  const tier = (inner.match(/Tier:\s*(\d+)/i) || [])[1];
  const name = (inner.match(/"([^"]+)"/) || [])[1];
  return {
    kind: kind ? kind.toLowerCase() : null,
    tier: tier ? Number(tier) : null,
    name: name || null,
    fractured: /\bFractured\b/i.test(inner),
    desecrated: /\bDesecrated\b/i.test(inner),
  };
}

// Одна строка мода → { text, template, values, ranges, tag }
function parseModLine(raw, header) {
  let text = raw.trim();
  let tag = null;
  const t = text.match(TAG_RE);
  if (t) { tag = t[1].toLowerCase(); text = text.slice(0, t.index); }
  const ranges = [];
  text = text.replace(RANGE_RE, (_, v, lo, hi) => { ranges.push({ value: num(v), min: num(lo), max: num(hi) }); return v; });
  const values = (text.match(NUM_RE) || []).map(num);
  const template = text.replace(NUM_RE, '#').replace(/\s+/g, ' ').trim();
  if (!tag && header) {
    if (header.fractured) tag = 'fractured';
    else if (header.desecrated) tag = 'desecrated';
    else if (header.kind === 'implicit') tag = 'implicit';
    else if (header.kind === 'enchant') tag = 'enchant';
    else if (header.kind === 'crafted') tag = 'crafted';
  }
  return { raw: raw.trim(), text, template, values, ranges, tag: tag || 'explicit', affix: header && (header.kind === 'prefix' || header.kind === 'suffix') ? header.kind : null, tier: header ? header.tier : null, modName: header ? header.name : null };
}

function parseSectionMods(lines, out) {
  let header = null;
  for (const line of lines) {
    const h = parseHeader(line);
    if (h) { header = h; continue; }
    if (FLAG_LINES.has(line.toLowerCase()) || NON_MOD_START.test(line)) continue;
    out.push(parseModLine(line, header));
  }
}

function parseItem(raw, opts = {}) {
  // подписи на языке игры приводятся к английским, названия предметов и модов остаются как в игре
  const { lang, text } = normalize(raw);
  const sections = splitSections(text);
  if (!sections.length) return null;
  const head = sections[0];
  const item = {
    lang, itemClass: null, rarity: null, name: '', baseType: '', typeLine: '', itemLevel: null, quality: 0,
    requiredLevel: null, sockets: 0, stackSize: null, gemLevel: null, tier: null,
    corrupted: false, mirrored: false, unidentified: false, fractured: false,
    mods: [], properties: {}, raw: String(raw),
  };

  const names = [];
  for (const line of head) {
    const kv = line.match(/^([A-Za-z ]+):\s*(.*)$/);
    if (kv && kv[1] === 'Item Class') item.itemClass = kv[2].trim();
    else if (kv && kv[1] === 'Rarity') item.rarity = kv[2].trim();
    else names.push(line);
  }
  if (!item.rarity || !RARITIES.has(item.rarity)) return null; // не предмет (обычный текст в буфере)

  if (item.rarity === 'Rare' || item.rarity === 'Unique') {
    item.name = names[0] || '';
    item.baseType = names[1] || names[0] || ''; // у неопознанной вещи одна строка названия: это база
    item.typeLine = item.baseType;
  } else {
    item.name = stripSuperior(names[0] || '', lang);
    item.typeLine = item.name;
    item.baseType = item.name; // у магических потом уточняется по списку баз (resolveBase)
  }

  // Остальные секции: свойства до «Item Level», моды после него
  let ilvlSection = -1;
  for (let i = 1; i < sections.length; i++) {
    if (sections[i].some((l) => /^Item Level:/i.test(l))) { ilvlSection = i; break; }
  }
  for (let i = 1; i < sections.length; i++) {
    const sec = sections[i];
    for (const line of sec) {
      let m;
      if ((m = line.match(/^Item Level:\s*(\d+)/i))) item.itemLevel = Number(m[1]);
      else if ((m = line.match(/^Quality:\s*\+?(\d+)%/i))) item.quality = Number(m[1]);
      else if ((m = line.match(/^Stack Size:\s*([\d,]+)\s*\/\s*([\d,]+)/i))) item.stackSize = { n: Number(m[1].replace(/,/g, '')), max: Number(m[2].replace(/,/g, '')) };
      else if ((m = line.match(/^Sockets:\s*(.+)$/i))) item.sockets = m[1].trim().split(/\s+/).filter((x) => /^[A-Za-z]$/.test(x)).length;
      else if ((m = line.match(/^Requires?:?\s*(.*)$/i)) || (m = line.match(/^Requirements:$/i))) {
        const lvl = line.match(/Level:?\s*(\d+)/i);
        if (lvl) item.requiredLevel = Number(lvl[1]);
      } else if ((m = line.match(/^(?:Waystone Tier|Map Tier|Tier):\s*(\d+)/i))) item.tier = Number(m[1]);
      else if ((m = line.match(/^Level:\s*(\d+)\s*$/i))) { if (item.rarity === 'Gem') item.gemLevel = Number(m[1]); else item.requiredLevel = item.requiredLevel || Number(m[1]); }
      else if (/^corrupted$/i.test(line)) item.corrupted = true;
      else if (/^mirrored$/i.test(line)) item.mirrored = true;
      else if (/^unidentified$/i.test(line)) item.unidentified = true;
      else if (/^fractured item$/i.test(line)) item.fractured = true;
    }
  }
  const gl = item.name.match(/\(Level (\d+)\)/i);
  if (gl && item.gemLevel == null) item.gemLevel = Number(gl[1]);

  // Моды: секции после «Item Level». Последнюю секцию уникальной вещи без чисел считаем описанием (flavour text).
  if (ilvlSection >= 0) {
    const modSections = sections.slice(ilvlSection + 1);
    modSections.forEach((sec, idx) => {
      const isLast = idx === modSections.length - 1;
      const hasMarker = sec.some((l) => /^\{/.test(l) || TAG_RE.test(l) || /\d/.test(l));
      if (item.rarity === 'Unique' && isLast && !hasMarker) return;
      const onlyFlags = sec.every((l) => FLAG_LINES.has(l.toLowerCase()));
      if (onlyFlags) return;
      parseSectionMods(sec, item.mods);
    });
  }
  // Если пригодился внешний знаток модов, он решает, что считать описанием
  if (opts.isMod) item.mods = item.mods.filter((m) => opts.isMod(m));
  return item;
}

// Магическая вещь: «Crackling Temple Maul of the Brute» → база «Temple Maul» (самая длинная база из списка, входящая в строку)
function resolveBase(item, baseTypes) {
  if (item.rarity !== 'Magic' && item.rarity !== 'Normal') return item;
  let best = '';
  const line = item.typeLine.toLowerCase(); // в некоторых языках база внутри названия пишется со строчной
  for (const b of baseTypes) if (b.length > best.length && line.includes(b.toLowerCase())) best = b;
  if (best) item.baseType = best;
  return item;
}

function looksLikeItem(text) {
  return detect(text) !== null;
}

module.exports = { parseItem, parseModLine, resolveBase, looksLikeItem, splitSections };
