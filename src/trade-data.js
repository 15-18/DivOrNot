'use strict';
// Справочники официального трейда PoE2: список статов (моды), предметы (базы и уникальные), валюта, категории.
// Загружаются с публичных адресов /api/trade2/data/*, кэшируются на диске (обновляются каждые 6 часов и при незнакомом предмете),
// чтобы после патча новые моды и предметы появлялись сами.

const fs = require('fs');
const path = require('path');

const CLASS_TO_CATEGORY = {
  rings: 'accessory.ring', amulets: 'accessory.amulet', belts: 'accessory.belt',
  helmets: 'armour.helmet', 'body armours': 'armour.chest', gloves: 'armour.gloves', boots: 'armour.boots',
  shields: 'armour.shield', foci: 'armour.focus', bucklers: 'armour.buckler', quivers: 'armour.quiver',
  bows: 'weapon.bow', crossbows: 'weapon.crossbow', wands: 'weapon.wand', staves: 'weapon.staff', quarterstaves: 'weapon.warstaff',
  sceptres: 'weapon.sceptre', claws: 'weapon.claw', daggers: 'weapon.dagger', spears: 'weapon.spear', flails: 'weapon.flail', talismans: 'weapon.talisman',
  'one hand swords': 'weapon.onesword', 'two hand swords': 'weapon.twosword', 'one hand axes': 'weapon.oneaxe', 'two hand axes': 'weapon.twoaxe',
  'one hand maces': 'weapon.onemace', 'two hand maces': 'weapon.twomace',
  'fishing rods': 'weapon.rod', traps: 'weapon.trap', relics: 'sanctum.relic',
  jewels: 'jewel', 'life flasks': 'flask.life', 'mana flasks': 'flask.mana', charms: 'flask.charm', waystones: 'map.waystone', tablets: 'map.tablet',
};
const { LANGS } = require('./lang');
const ICON_HOST = 'https://web.poecdn.com';
const FILES = ['stats', 'items', 'static', 'filters'];
const TTL_MS = 6 * 3600 * 1000;

function normText(s) {
  return String(s).replace(/\[([^\]|]*\|)?([^\]]*)\]/g, '$2').replace(/^\+/, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

// Форма строки мода: каждое число или «#» (вместе со знаком) превращается в «#».
function shapeOf(s) {
  return normText(s).replace(/[+-]?(?:#|\d+(?:\.\d+)?)/g, '#');
}
// Постоянные числа в тексте стата («за каждые 10 Ловкости»): позиция среди всех чисел и «#» → значение, у «#» значение null.
function tokensOf(s) {
  const out = [];
  for (const m of normText(s).matchAll(/[+-]?(#|\d+(?:\.\d+)?)/g)) out.push(m[1] === '#' ? null : Number(m[0].replace(/^\+/, '')));
  return out;
}

class TradeData {
  constructor({ client, dataDir, ttlMs = TTL_MS, now = Date.now, lang = 'en' }) {
    this.client = client;
    this.lang = lang;
    this.host = lang === 'en' ? undefined : LANGS[lang].host; // переводы отдаёт сайт трейда того же языка
    this.file = path.join(dataDir, lang === 'en' ? 'trade-data.json' : `trade-data-${lang}.json`);
    this.ttlMs = ttlMs;
    this.now = now;
    this.raw = null;
    this.fetchedAt = 0;
    this.error = null;
    this.loading = null;
  }

  _blocked() {
    return !!(this.client.blockedFor && this.client.blockedFor() > 0);
  }

  // Берёт кэш с диска, при необходимости обновляет из сети. Ошибка сети не страшна, если есть кэш.
  async ready() {
    if (this.raw && this.now() - this.fetchedAt < this.ttlMs) return this;
    if (this.raw && this._blocked()) return this; // во время паузы годятся прежние справочники
    if (!this.loading) this.loading = this._load().finally(() => { this.loading = null; });
    await this.loading;
    return this;
  }

  // Внеочередное обновление, если справочники старше ms. Возвращает true, если получены новые.
  async refreshIfOlder(ms) {
    if (this.now() - this.fetchedAt < ms || this._blocked()) return false;
    const before = this.fetchedAt;
    if (!this.loading) this.loading = this._load(true).finally(() => { this.loading = null; });
    await this.loading;
    return this.fetchedAt !== before;
  }

  async _load(force = false) {
    if (!this.raw) {
      try {
        const c = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (c && c.raw && c.raw.stats) { this.raw = c.raw; this.fetchedAt = c.fetchedAt || 0; this._index(); }
      } catch { /* кэша нет */ }
    }
    if (!force && this.raw && (this.now() - this.fetchedAt < this.ttlMs || this._blocked())) return;
    try {
      const raw = {};
      for (const f of FILES) raw[f] = (await this.client.get(`data/${f}`, this.host)).result;
      // на сайтах других языков лиги могут называться по-своему
      raw.leagues = (await this.client.get('data/leagues', this.host)).result;
      this.raw = raw;
      this.fetchedAt = this.now();
      this.error = null;
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ fetchedAt: this.fetchedAt, raw }));
      this._index();
    } catch (e) {
      this.error = e.message;
      if (!this.raw) throw e; // без данных работать нечем
    }
  }

  _index() {
    const raw = this.raw;
    // моды: тип группы → нормализованный текст → записи
    this.stats = new Map();
    for (const g of raw.stats || []) {
      const m = new Map();
      for (const e of g.entries) {
        const k = normText(e.text);
        if (!m.has(k)) m.set(k, []);
        m.get(k).push(e);
      }
      this.stats.set(g.id, m);
    }
    // то же по форме строки: нужен, когда в тексте стата есть постоянные числа
    this.shapes = new Map();
    for (const g of raw.stats || []) {
      const m = new Map();
      for (const e of g.entries) {
        const k = shapeOf(e.text);
        if (!m.has(k)) m.set(k, []);
        m.get(k).push({ e, lits: tokensOf(e.text) });
      }
      this.shapes.set(g.id, m);
    }
    this.baseTypes = new Set();
    this.uniques = new Map(); // название → [{type, text}]
    this.classOfBase = new Map(); // база → id группы (accessory, armour, …)
    for (const g of raw.items || []) {
      for (const e of g.entries) {
        if (e.type) { this.baseTypes.add(e.type); if (!e.flags || !e.flags.unique) this.classOfBase.set(e.type, g.id); }
        if (e.flags && e.flags.unique && e.name) {
          if (!this.uniques.has(e.name)) this.uniques.set(e.name, []);
          this.uniques.get(e.name).push(e);
        }
      }
    }
    // валюта: id трейда → название
    this.currencyName = new Map();
    this.currencyId = new Map(); // название → id
    this.currencyImage = new Map(); // id → адрес картинки на CDN игры
    for (const g of raw.static || []) {
      for (const e of g.entries) {
        if (!e.id || !e.text) continue;
        this.currencyName.set(e.id, e.text);
        if (e.image && String(e.image).startsWith('/')) this.currencyImage.set(e.id, ICON_HOST + e.image);
        this.currencyId.set(e.text, e.id);
      }
    }
    // категории предмета для фильтра: «Rings» → accessory.ring
    this.categories = new Map();
    for (const g of raw.filters || []) {
      if (g.id !== 'type_filters') continue;
      const cat = (g.filters || []).find((f) => f.id === 'category');
      for (const o of (cat && cat.option && cat.option.options) || []) {
        if (o.id) this.categories.set(String(o.text).toLowerCase(), o.id);
      }
    }
  }

  // Найти стат трейда для мода из предмета. Возвращает { id, text, type, valueIdx, alts } или null.
  // valueIdx: какие из чисел строки соответствуют «#» (постоянные числа в фильтр не идут),
  // alts: id всех статов с таким же текстом (в трейде бывают двойники: локальный и глобальный).
  matchMod(mod) {
    const tryTypes = ({
      implicit: ['implicit'], rune: ['rune', 'explicit'], enchant: ['enchant'], desecrated: ['desecrated', 'explicit'],
      fractured: ['fractured', 'explicit'], crafted: ['crafted', 'explicit'], explicit: ['explicit', 'implicit'],
    }[mod.tag] || ['explicit']).concat(['skill', 'sanctum']);
    const key = shapeOf(mod.template);
    const variants = [key];
    if (/reduced/.test(key)) variants.push(key.replace(/reduced/g, 'increased'));
    else if (/increased/.test(key)) variants.push(key.replace(/increased/g, 'reduced'));
    if (/\bless\b/.test(key)) variants.push(key.replace(/\bless\b/g, 'more'));
    else if (/\bmore\b/.test(key)) variants.push(key.replace(/\bmore\b/g, 'less'));
    const values = Array.isArray(mod.values) ? mod.values : null;
    for (const type of tryTypes) {
      const m = this.shapes.get(type);
      if (!m) continue;
      for (let i = 0; i < variants.length; i++) {
        let cands = m.get(variants[i]) || [];
        if (values) cands = cands.filter((c) => c.lits.length === values.length && c.lits.every((v, j) => v == null || v === values[j]));
        if (!cands.length) continue;
        const fixed = (c) => c.lits.filter((v) => v != null).length;
        const top = Math.max(...cands.map(fixed));
        const best = cands.filter((c) => fixed(c) === top); // самые «конкретные» (с совпавшими постоянными числами)
        const first = best[0];
        return {
          id: first.e.id, text: first.e.text, type, flipped: i > 0, ambiguous: best.length > 1,
          alts: best.map((c) => c.e.id),
          valueIdx: first.lits.map((v, j) => (v == null ? j : -1)).filter((j) => j >= 0),
        };
      }
    }
    return null;
  }

  isKnownMod(mod) {
    return !!this.matchMod(mod);
  }

  // Класс предмета из текста («Two Hand Maces») → категория фильтра трейда (weapon.twomace). Берём только те id, что есть в данных трейда.
  categoryFor(itemClass) {
    const key = String(itemClass || '').toLowerCase();
    const id = CLASS_TO_CATEGORY[key] || (this.lang !== 'en' && this.categories.get(key)); // на других языках: только точное совпадение
    if (!id) return null;
    return this.categories.size && ![...this.categories.values()].includes(id) ? null : id;
  }

  // Как называется на этом сайте лига с английским названием: если так же, оно и есть, иначе по месту в списке
  leagueId(english, en) {
    const own = (this.raw && this.raw.leagues) || [];
    if (!own.length || own.some((l) => l.id === english)) return english;
    const i = ((en && en.raw && en.raw.leagues) || []).findIndex((l) => l.id === english);
    return i >= 0 && own[i] ? own[i].id : english;
  }

  isUnique(name) {
    return this.uniques.has(name);
  }
}

module.exports = { TradeData, normText, ICON_HOST, CLASS_TO_CATEGORY };
